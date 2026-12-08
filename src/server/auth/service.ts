import type { SessionUser } from '../../shared/schemas';
import type { SessionRepository, UserRepository, UserRow } from '../db/users.repository';
import { hashPassword, verifyAgainstDummy, verifyPassword } from './password';
import { generateToken, hashToken } from './session';

export interface AuthServiceDeps {
  users: UserRepository;
  sessions: SessionRepository;
  sessionTtlHours: number;
  now: () => Date;
}

export interface CreatedSession {
  token: string;
  csrfToken: string;
  expiresAt: Date;
  user: SessionUser;
}

export interface AuthenticatedSession {
  user: SessionUser;
  csrfToken: string;
}

export type LoginOutcome =
  { status: 'invalid' } | { status: 'mfa'; user: UserRow } | { status: 'session'; session: CreatedSession };

export class AuthService {
  constructor(private readonly deps: AuthServiceDeps) {}

  /**
   * Password step of a login. The HTTP route uses this so an MFA-enabled
   * account can never receive a session from the password alone.
   */
  async beginLogin(email: string, password: string): Promise<LoginOutcome> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.deps.users.findByEmail(normalizedEmail);

    const valid = user ? await verifyPassword(password, user.password_hash) : await verifyAgainstDummy(password);
    if (!user || !valid) return { status: 'invalid' };
    if (user.mfa_enabled_at && user.mfa_secret_enc) return { status: 'mfa', user };
    return { status: 'session', session: await this.issueSession(user) };
  }

  /** Used by password-only service tests and by a completed second factor. */
  async login(email: string, password: string): Promise<CreatedSession | null> {
    const outcome = await this.beginLogin(email, password);
    return outcome.status === 'session' ? outcome.session : null;
  }

  async issueSession(user: Pick<UserRow, 'id' | 'email' | 'display_name' | 'role'>): Promise<CreatedSession> {
    const token = generateToken();
    const csrfToken = generateToken();
    const now = this.deps.now();
    const expiresAt = new Date(now.getTime() + this.deps.sessionTtlHours * 60 * 60 * 1000);

    const tokenHash = await hashToken(token);
    await this.deps.sessions.create({
      tokenHash,
      userId: user.id,
      csrfToken,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });

    return {
      token,
      csrfToken,
      expiresAt,
      user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role },
    };
  }

  async authenticate(token: string | undefined): Promise<AuthenticatedSession | null> {
    if (!token) return null;
    const tokenHash = await hashToken(token);
    return await this.deps.sessions.findActive(tokenHash, this.deps.now().toISOString());
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const tokenHash = await hashToken(token);
    await this.deps.sessions.delete(tokenHash);
  }

  /** Idempotently creates the bootstrap operator from configuration. */
  async ensureOperator(seed: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<'created' | 'existing'> {
    if (await this.deps.users.findByEmail(seed.email)) return 'existing';

    const passwordHash = await hashPassword(seed.password);
    await this.deps.users.create({
      id: crypto.randomUUID(),
      email: seed.email,
      displayName: seed.displayName,
      passwordHash,
      role: 'coordinator',
      createdAt: this.deps.now().toISOString(),
    });
    return 'created';
  }

  async purgeExpiredSessions(): Promise<void> {
    await this.deps.sessions.deleteExpired(this.deps.now().toISOString());
  }
}
