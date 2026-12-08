import type { MfaChallengeRow, MfaRepository } from '../db/mfa.repository';
import type { UserRepository, UserRow } from '../db/users.repository';
import type { FieldEncryption } from '../security/encryption';
import { generateToken, hashToken } from './session';
import { verifyPassword } from './password';
import { generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, totpProvisioningUri, verifyTotp } from './totp';
import type { AuthService, CreatedSession } from './service';

const MAX_CHALLENGE_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;

export interface MfaDeps {
  auth: AuthService;
  users: UserRepository;
  mfa: MfaRepository;
  encryption: FieldEncryption | null;
  now: () => Date;
  issuer: string;
  challengeTtlSeconds: number;
}

export interface MfaEnrollment {
  secret: string;
  otpauthUri: string;
}

/**
 * Two-factor authentication for operator accounts.
 *
 * TOTP (RFC 6238) is used because it needs no SMS provider and works in every
 * runtime this app deploys to. The shared secret is encrypted with the
 * application field key; the API returns it exactly once, during enrolment.
 */
export class MfaService {
  constructor(private readonly deps: MfaDeps) {}

  get available(): boolean {
    return this.deps.encryption !== null;
  }

  async status(userId: string): Promise<{
    available: boolean;
    enabled: boolean;
    pending: boolean;
    recoveryCodesRemaining: number;
  }> {
    const user = await this.deps.users.findById(userId);
    return {
      available: this.available,
      enabled: Boolean(user?.mfa_enabled_at && user.mfa_secret_enc),
      pending: Boolean(user?.mfa_secret_enc && !user.mfa_enabled_at),
      recoveryCodesRemaining: await this.deps.mfa.countUnusedRecoveryCodes(userId),
    };
  }

  /** Password check for a second factor is the same PBKDF2 verification as login. */
  private async passwordMatches(user: UserRow, password: string): Promise<boolean> {
    return verifyPassword(password, user.password_hash);
  }

  private requireEncryption(): FieldEncryption {
    if (!this.deps.encryption) {
      throw new MfaUnavailableError();
    }
    return this.deps.encryption;
  }

  /** Step 1: verify the current password and return a one-time provisioning secret. */
  async startEnrollment(userId: string, password: string): Promise<MfaEnrollment> {
    const encryption = this.requireEncryption();
    const user = await this.deps.users.findById(userId);
    if (!user || !(await this.passwordMatches(user, password))) throw new MfaReauthError();

    const secret = generateTotpSecret();
    await this.deps.users.setMfaPending(user.id, await encryption.encrypt(secret));
    await this.deps.mfa.deleteRecoveryCodes(user.id);
    return {
      secret,
      otpauthUri: totpProvisioningUri({ secret, issuer: this.deps.issuer, account: user.email }),
    };
  }

  /** Step 2: prove possession of the secret; enables MFA and returns recovery codes once. */
  async confirmEnrollment(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const encryption = this.requireEncryption();
    const user = await this.deps.users.findById(userId);
    if (!user?.mfa_secret_enc) throw new MfaNotPendingError();

    const secret = await encryption.decrypt(user.mfa_secret_enc);
    const step = await verifyTotp(secret, code, this.deps.now().getTime());
    if (step === null) throw new MfaCodeError();
    if (!(await this.deps.users.advanceMfaStep(user.id, step))) throw new MfaCodeError();

    const at = this.deps.now().toISOString();
    await this.deps.users.enableMfa(user.id, at);
    const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    await this.deps.mfa.replaceRecoveryCodes(
      user.id,
      await Promise.all(codes.map(async (value) => ({ id: crypto.randomUUID(), hash: await hashRecoveryCode(value) }))),
      at,
    );
    return { recoveryCodes: codes };
  }

  /** Creates a single-use, short-lived challenge for a password-valid login. */
  async beginChallenge(userId: string): Promise<{ token: string; expiresAt: Date; expiresInSeconds: number }> {
    const user = await this.deps.users.findById(userId);
    if (!user?.mfa_secret_enc || !user.mfa_enabled_at) throw new MfaNotPendingError();

    const token = generateToken();
    const now = this.deps.now();
    const expiresAt = new Date(now.getTime() + this.deps.challengeTtlSeconds * 1000);
    await this.deps.mfa.deleteExpired(now.toISOString());
    await this.deps.mfa.createChallenge({
      id: await hashToken(token),
      userId: user.id,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    });
    return { token, expiresAt, expiresInSeconds: this.deps.challengeTtlSeconds };
  }

  /**
   * Verifies a TOTP or recovery code and issues a session. Returns null for
   * every failure so the route cannot become an account/attempt oracle.
   */
  async verifyChallenge(challengeToken: string, code: string): Promise<CreatedSession | null> {
    if (!this.available) throw new MfaUnavailableError();
    const now = this.deps.now();
    const nowIso = now.toISOString();

    const challengeId = await hashToken(challengeToken);
    const challenge = await this.deps.mfa.findChallenge(challengeId);
    if (!challenge || this.isDead(challenge, nowIso)) return null;

    const user = await this.deps.users.findById(challenge.user_id);
    if (!user?.mfa_secret_enc || !user.mfa_enabled_at) return null;

    const secret = await this.requireEncryption().decrypt(user.mfa_secret_enc);
    const step = await verifyTotp(secret, code, now.getTime());

    let accepted: boolean;
    if (step !== null) {
      // Atomic step advance: the same code cannot open two concurrent sessions.
      accepted = await this.deps.users.advanceMfaStep(user.id, step);
    } else {
      accepted = await this.deps.mfa.consumeRecoveryCode(user.id, await hashRecoveryCode(code), nowIso);
    }

    if (!accepted) {
      await this.deps.mfa.incrementAttempts(challengeId);
      return null;
    }
    // Consume is the race guard: exactly one verification of a challenge wins.
    if (!(await this.deps.mfa.consume(challengeId, nowIso))) return null;

    await this.deps.mfa.deleteExpired(nowIso);
    return this.deps.auth.issueSession(user);
  }

  /** Disables MFA after re-authentication with both password and a current code. */
  async disable(userId: string, password: string, code: string): Promise<void> {
    const encryption = this.requireEncryption();
    const user = await this.deps.users.findById(userId);
    if (!user || !(await this.passwordMatches(user, password))) throw new MfaReauthError();
    if (!user.mfa_secret_enc || !user.mfa_enabled_at) throw new MfaNotPendingError();

    const secret = await encryption.decrypt(user.mfa_secret_enc);
    const step = await verifyTotp(secret, code, this.deps.now().getTime());
    const recoveryAccepted =
      step === null
        ? await this.deps.mfa.consumeRecoveryCode(user.id, await hashRecoveryCode(code), this.deps.now().toISOString())
        : false;
    if (step === null && !recoveryAccepted) throw new MfaCodeError();

    await this.deps.users.disableMfa(user.id);
    await this.deps.mfa.deleteRecoveryCodes(user.id);
  }

  private isDead(challenge: MfaChallengeRow, nowIso: string): boolean {
    return (
      challenge.consumed_at !== null || challenge.expires_at <= nowIso || challenge.attempts >= MAX_CHALLENGE_ATTEMPTS
    );
  }
}

export class MfaReauthError extends Error {}
export class MfaCodeError extends Error {}
export class MfaNotPendingError extends Error {}
export class MfaUnavailableError extends Error {}
