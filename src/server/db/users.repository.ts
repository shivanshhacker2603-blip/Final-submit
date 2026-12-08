import type { Db } from './client';
import type { SessionUser } from '../../shared/schemas';

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: 'operator' | 'coordinator';
  created_at: string;
  /** AES-GCM envelope; null when two-factor authentication is not enrolled. */
  mfa_secret_enc: string | null;
  mfa_enabled_at: string | null;
  /** Highest accepted TOTP step, the replay guard for a valid code. */
  mfa_last_step: number | null;
}

export interface SessionRow {
  token_hash: string;
  user_id: string;
  csrf_token: string;
  created_at: string;
  expires_at: string;
}

type SessionUserSource = Pick<UserRow, 'id' | 'email' | 'display_name' | 'role'>;

function toSessionUser(row: SessionUserSource): SessionUser {
  return { id: row.id, email: row.email, displayName: row.display_name, role: row.role };
}

export class UserRepository {
  constructor(private readonly db: Db) {}

  async findByEmail(email: string): Promise<UserRow | null> {
    return (
      (await this.db.query<UserRow>('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase())) ?? null
    );
  }

  async findById(id: string): Promise<UserRow | null> {
    return (await this.db.query<UserRow>('SELECT * FROM users WHERE id = ?').get(id)) ?? null;
  }

  async create(input: {
    id: string;
    email: string;
    displayName: string;
    passwordHash: string;
    role: 'operator' | 'coordinator';
    createdAt: string;
  }): Promise<SessionUser> {
    await this.db
      .query(
        `INSERT INTO users (id, email, display_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.email.trim().toLowerCase(),
        input.displayName,
        input.passwordHash,
        input.role,
        input.createdAt,
      );
    return { id: input.id, email: input.email.trim().toLowerCase(), displayName: input.displayName, role: input.role };
  }

  async count(): Promise<number> {
    return (await this.db.query<{ count: number }>('SELECT COUNT(*) AS count FROM users').get())?.count ?? 0;
  }

  /** Stores an unconfirmed secret and clears any previous enrolment state. */
  async setMfaPending(userId: string, secretEnc: string): Promise<void> {
    await this.db
      .query('UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = NULL, mfa_last_step = NULL WHERE id = ?')
      .run(secretEnc, userId);
  }

  async enableMfa(userId: string, at: string): Promise<void> {
    await this.db
      .query('UPDATE users SET mfa_enabled_at = ? WHERE id = ? AND mfa_secret_enc IS NOT NULL')
      .run(at, userId);
  }

  async disableMfa(userId: string): Promise<void> {
    await this.db
      .query('UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL WHERE id = ?')
      .run(userId);
  }

  /**
   * Compare-and-swap the accepted step. Returns false when the step was already
   * accepted, which is what stops the same TOTP code being replayed through two
   * concurrent login challenges.
   */
  async advanceMfaStep(userId: string, step: number): Promise<boolean> {
    const result = await this.db
      .query('UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)')
      .run(step, userId, step);
    return result.changes > 0;
  }
}

export class SessionRepository {
  constructor(private readonly db: Db) {}

  async create(input: {
    tokenHash: string;
    userId: string;
    csrfToken: string;
    createdAt: string;
    expiresAt: string;
  }): Promise<void> {
    await this.db
      .query('INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.tokenHash, input.userId, input.csrfToken, input.createdAt, input.expiresAt);
  }

  async findActive(tokenHash: string, nowIso: string): Promise<{ csrfToken: string; user: SessionUser } | null> {
    const row = await this.db
      .query<{
        csrf_token: string;
        id: string;
        email: string;
        display_name: string;
        role: 'operator' | 'coordinator';
        created_at: string;
      }>(
        `SELECT s.csrf_token, u.id, u.email, u.display_name, u.role, u.created_at
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, nowIso);
    if (!row) return null;
    return { csrfToken: row.csrf_token, user: toSessionUser(row) };
  }

  async delete(tokenHash: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  async deleteExpired(nowIso: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  }
}
