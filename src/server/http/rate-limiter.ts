import type { Db } from '../db/client';
import type { RateLimitRule } from '../config';
import { logger } from '../logger';

/**
 * Fixed-window rate limiting with a shared database backend.
 *
 * Bounded in-memory fallback: if the shared store is unavailable the limiter
 * keeps enforcing the same rule locally instead of silently disabling
 * protection. That is a deliberate degraded mode, not a bypass: a distributed
 * attack can exceed the budget while the backend is down, so `mode()` is exposed
 * for health/operations to alert on it.
 */

const MAX_TRACKED_KEYS = 5000;
/** Bounded cache: a hot address or account hashes once, not once per request. */
const MAX_HASH_CACHE = 2048;
/** Expired counters are swept at most this often per instance, not per request. */
const CLEANUP_INTERVAL_MS = 60_000;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  source: 'shared' | 'local' | 'degraded-local';
}

export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly rule: RateLimitRule,
    private readonly now: () => Date = () => new Date(),
    private readonly maxKeys: number = MAX_TRACKED_KEYS,
  ) {}

  check(key: string): RateLimitResult {
    const current = this.now().getTime();
    const bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= current) {
      this.buckets.delete(key);
      this.makeRoom(current);
      this.buckets.set(key, { count: 1, resetAt: current + this.rule.windowMs });
      return { allowed: true, retryAfterSeconds: 0, source: 'local' };
    }

    if (bucket.count >= this.rule.max) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - current) / 1000)),
        source: 'local',
      };
    }

    bucket.count += 1;
    return { allowed: true, retryAfterSeconds: 0, source: 'local' };
  }

  size(): number {
    return this.buckets.size;
  }

  private makeRoom(current: number): void {
    if (this.buckets.size < this.maxKeys) return;
    for (const [key, value] of this.buckets) {
      if (value.resetAt <= current) this.buckets.delete(key);
    }
    while (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) break;
      this.buckets.delete(oldest.value);
    }
  }
}

/** Keys are hashed before storage so an email never sits in the counters table. */
export async function hashRateLimitKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export class SharedRateLimiter {
  private readonly localByRule = new Map<string, RateLimiter>();
  /** Raw key -> stored hash. In memory only; the database never sees the key. */
  private readonly hashCache = new Map<string, string>();
  private lastCleanupAt = 0;
  private degraded = false;
  private failures = 0;

  constructor(
    private readonly db: Db | null,
    private readonly now: () => Date = () => new Date(),
    private readonly cleanupIntervalMs: number = CLEANUP_INTERVAL_MS,
  ) {}

  /** `shared` when the database answered the last check, otherwise the fallback. */
  mode(): 'shared' | 'degraded-local' | 'local' {
    if (!this.db) return 'local';
    return this.degraded ? 'degraded-local' : 'shared';
  }

  failureCount(): number {
    return this.failures;
  }

  /** Entries in the key-hash cache; exposed so the bound is testable. */
  cacheSize(): number {
    return this.hashCache.size;
  }

  async check(rule: RateLimitRule, key: string): Promise<RateLimitResult> {
    if (!this.db) return this.local(rule).check(key);

    try {
      const decision = await this.consumeShared(rule, key);
      this.degraded = false;
      return decision;
    } catch (error) {
      this.failures += 1;
      this.degraded = true;
      // The key is intentionally not logged: it can contain an account identifier.
      logger.warn('rate_limit_backend_failed', {
        reason: error instanceof Error ? error.message : 'unknown',
        mode: 'degraded-local',
      });
      return { ...this.local(rule).check(key), source: 'degraded-local' };
    }
  }

  private local(rule: RateLimitRule): RateLimiter {
    const signature = `${rule.windowMs}:${rule.max}`;
    let limiter = this.localByRule.get(signature);
    if (!limiter) {
      limiter = new RateLimiter(rule, this.now);
      this.localByRule.set(signature, limiter);
    }
    return limiter;
  }

  /**
   * One SHA-256 per distinct key, not per request. The cache is bounded and
   * evicts the least recently used entry, so a spray of unique addresses cannot
   * grow it without limit; enforcement still reads the shared counter on every
   * request, so a cached hash never becomes a cached decision.
   */
  private async hashKey(key: string): Promise<string> {
    const cached = this.hashCache.get(key);
    if (cached !== undefined) {
      this.hashCache.delete(key);
      this.hashCache.set(key, cached);
      return cached;
    }
    const hash = await hashRateLimitKey(key);
    if (this.hashCache.size >= MAX_HASH_CACHE) {
      const oldest = this.hashCache.keys().next();
      if (!oldest.done) this.hashCache.delete(oldest.value);
    }
    this.hashCache.set(key, hash);
    return hash;
  }

  private async consumeShared(rule: RateLimitRule, key: string): Promise<RateLimitResult> {
    const db = this.db!;
    const nowMs = this.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const resetAt = new Date(nowMs + rule.windowMs).toISOString();
    const keyHash = await this.hashKey(key);

    // One statement, so the increment is atomic across every application
    // instance; a read-then-write would lose concurrent increments. RETURNING
    // also makes the decision one round trip rather than an upsert plus a read.
    const row = await db
      .query<{ count: number; reset_at: string }>(
        `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
           reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END
         RETURNING count, reset_at`,
      )
      .get(keyHash, resetAt, nowIso, nowIso, resetAt);
    // A missing row after an upsert means the backend did not persist; let the
    // caller's fallback handle it rather than allowing the request.
    if (!row) throw new Error('rate limit counter missing after upsert');

    // Sweeping on a timer instead of a random slice of requests removes a write
    // from the common path while still bounding the table to ~one window.
    if (nowMs - this.lastCleanupAt >= this.cleanupIntervalMs) {
      this.lastCleanupAt = nowMs;
      await db.query('DELETE FROM rate_limits WHERE reset_at <= ?').run(nowIso);
    }

    if (row.count > rule.max) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - nowMs) / 1000)),
        source: 'shared',
      };
    }
    return { allowed: true, retryAfterSeconds: 0, source: 'shared' };
  }
}
