import { describe, expect, test } from 'bun:test';
import { SharedRateLimiter } from '../src/server/http/rate-limiter';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { migrate } from '../src/server/db/client';

const RULE = { windowMs: 60_000, max: 3 };

describe('shared rate limiter', () => {
  test('enforces one budget across independent instances sharing a database', async () => {
    const db = openSqliteDatabase(':memory:');
    await migrate(db);
    const a = new SharedRateLimiter(db, () => new Date('2026-06-01T09:00:00.000Z'));
    const b = new SharedRateLimiter(db, () => new Date('2026-06-01T09:00:00.000Z'));

    expect((await a.check(RULE, 'login:1.2.3.4')).allowed).toBe(true);
    expect((await b.check(RULE, 'login:1.2.3.4')).allowed).toBe(true);
    expect((await a.check(RULE, 'login:1.2.3.4')).allowed).toBe(true);
    const blocked = await b.check(RULE, 'login:1.2.3.4');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(a.mode()).toBe('shared');

    // A different key has its own budget.
    expect((await a.check(RULE, 'login:5.6.7.8')).allowed).toBe(true);
    db.close();
  });

  test('resets after the window and stores no plaintext identifier', async () => {
    const db = openSqliteDatabase(':memory:');
    await migrate(db);
    let clock = new Date('2026-06-01T09:00:00.000Z');
    const limiter = new SharedRateLimiter(db, () => clock);

    for (let index = 0; index < RULE.max; index += 1) {
      expect((await limiter.check(RULE, 'account:Person@Example.org')).allowed).toBe(true);
    }
    expect((await limiter.check(RULE, 'account:Person@Example.org')).allowed).toBe(false);

    clock = new Date(clock.getTime() + RULE.windowMs + 1);
    expect((await limiter.check(RULE, 'account:Person@Example.org')).allowed).toBe(true);

    const stored = await db.query<{ key: string }>('SELECT key FROM rate_limits').all();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.key).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0]!.key).not.toContain('example');
    db.close();
  });

  test('concurrent increments never exceed the limit', async () => {
    const db = openSqliteDatabase(':memory:');
    await migrate(db);
    const limiter = new SharedRateLimiter(db);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => limiter.check({ windowMs: 60_000, max: 5 }, 'ingest:1.2.3.4')),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(5);

    const row = await db.query<{ count: number }>('SELECT count FROM rate_limits').get();
    expect(row?.count).toBe(20);
    db.close();
  });

  test('falls back to a local limiter when the shared backend fails, without disabling it', async () => {
    const db = openSqliteDatabase(':memory:');
    await migrate(db);
    const limiter = new SharedRateLimiter(db);
    db.close(); // every shared query now throws

    const results = [];
    for (let index = 0; index < 5; index += 1) results.push(await limiter.check(RULE, 'ingest:9.9.9.9'));
    expect(results.filter((result) => result.allowed)).toHaveLength(RULE.max);
    expect(results.at(-1)?.source).toBe('degraded-local');
    expect(limiter.mode()).toBe('degraded-local');
    expect(limiter.failureCount()).toBeGreaterThan(0);
  });
});
