import type { Db } from './client';

export interface MfaChallengeRow {
  id: string;
  user_id: string;
  attempts: number;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
}

/**
 * Challenges and recovery codes.
 *
 * Every "consume" is a conditional UPDATE, so the check and the write are one
 * statement: two concurrent verifications of the same challenge or recovery
 * code cannot both succeed.
 */
export class MfaRepository {
  constructor(private readonly db: Db) {}

  async createChallenge(input: { id: string; userId: string; createdAt: string; expiresAt: string }): Promise<void> {
    await this.db
      .query('INSERT INTO mfa_challenges (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(input.id, input.userId, input.createdAt, input.expiresAt);
  }

  async findChallenge(id: string): Promise<MfaChallengeRow | null> {
    return (await this.db.query<MfaChallengeRow>('SELECT * FROM mfa_challenges WHERE id = ?').get(id)) ?? null;
  }

  async incrementAttempts(id: string): Promise<void> {
    await this.db.query('UPDATE mfa_challenges SET attempts = attempts + 1 WHERE id = ?').run(id);
  }

  async consume(id: string, at: string): Promise<boolean> {
    const result = await this.db
      .query('UPDATE mfa_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
      .run(at, id);
    return result.changes > 0;
  }

  async deleteExpired(nowIso: string): Promise<void> {
    await this.db.query('DELETE FROM mfa_challenges WHERE expires_at <= ?').run(nowIso);
  }

  async replaceRecoveryCodes(userId: string, codes: { id: string; hash: string }[], at: string): Promise<void> {
    await this.db.query('DELETE FROM mfa_recovery_codes WHERE user_id = ?').run(userId);
    if (codes.length === 0) return;
    await this.db.batch(
      codes.map((code) => ({
        sql: 'INSERT INTO mfa_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
        params: [code.id, userId, code.hash, at],
      })),
    );
  }

  async countUnusedRecoveryCodes(userId: string): Promise<number> {
    return (
      (
        await this.db
          .query<{ count: number }>(
            'SELECT COUNT(*) AS count FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL',
          )
          .get(userId)
      )?.count ?? 0
    );
  }

  async consumeRecoveryCode(userId: string, hash: string, at: string): Promise<boolean> {
    const result = await this.db
      .query('UPDATE mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL')
      .run(at, userId, hash);
    return result.changes > 0;
  }

  async deleteRecoveryCodes(userId: string): Promise<void> {
    await this.db.query('DELETE FROM mfa_recovery_codes WHERE user_id = ?').run(userId);
  }
}
