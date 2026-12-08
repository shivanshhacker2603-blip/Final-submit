import { afterEach, describe, expect, test } from 'bun:test';
import { createHarness, request, signIn, type Harness } from './helpers';

const harnesses: Harness[] = [];
afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()?.close();
});

const FLOOD = 'Water is rising near Adyar bridge in Chennai and three children are trapped. We need a boat.';

describe('account-scoped login throttling', () => {
  test('blocks repeated attempts on one mailbox even from new addresses', async () => {
    const harness = await createHarness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 1_000 },
        login: { windowMs: 60_000, max: 1_000 },
        loginAccount: { windowMs: 60_000, max: 2 },
        mutation: { windowMs: 60_000, max: 1_000 },
      },
    });
    harnesses.push(harness);

    const attempt = (ip: string) =>
      request(harness.context, '/api/auth/login', {
        method: 'POST',
        ip,
        body: { email: 'target@example.org', password: 'wrong-password-123' },
      });

    expect((await attempt('198.51.100.1')).status).toBe(401);
    expect((await attempt('198.51.100.2')).status).toBe(401);

    const limited = await attempt('198.51.100.3');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });

  test('case variants of one mailbox share the same account budget', async () => {
    const harness = await createHarness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 1_000 },
        login: { windowMs: 60_000, max: 1_000 },
        loginAccount: { windowMs: 60_000, max: 2 },
        mutation: { windowMs: 60_000, max: 1_000 },
      },
    });
    harnesses.push(harness);

    const attempt = (email: string, ip: string) =>
      request(harness.context, '/api/auth/login', {
        method: 'POST',
        ip,
        body: { email, password: 'wrong-password-123' },
      });

    expect((await attempt('target@example.org', '198.51.100.1')).status).toBe(401);
    expect((await attempt('TARGET@Example.ORG', '198.51.100.2')).status).toBe(401);
    const limited = await attempt('Target@Example.org', '198.51.100.3');
    expect(limited.status).toBe(429);
  });

  test('different accounts keep independent budgets', async () => {
    const harness = await createHarness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 1_000 },
        login: { windowMs: 60_000, max: 1_000 },
        loginAccount: { windowMs: 60_000, max: 1 },
        mutation: { windowMs: 60_000, max: 1_000 },
      },
    });
    harnesses.push(harness);

    const first = (email: string) =>
      request(harness.context, '/api/auth/login', {
        method: 'POST',
        body: { email, password: 'wrong-password-123' },
      });

    expect((await first('a@example.org')).status).toBe(401);
    expect((await first('a@example.org')).status).toBe(429);
    expect((await first('b@example.org')).status).toBe(401);
  });
});

describe('authenticated mutation budget', () => {
  test('a signed-in operator cannot exceed the configured write rate', async () => {
    const harness = await createHarness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 1_000 },
        login: { windowMs: 60_000, max: 1_000 },
        loginAccount: { windowMs: 60_000, max: 1_000 },
        mutation: { windowMs: 60_000, max: 1 },
      },
    });
    harnesses.push(harness);
    const session = await signIn(harness.context);

    const incident = await request(harness.context, '/api/incidents', {
      body: { text: FLOOD, sourceType: 'text', language: 'en' },
    });
    const { receipt } = (await incident.json()) as { receipt: { id: string } };

    const update = () =>
      request(harness.context, `/api/incidents/${receipt.id}`, {
        method: 'PATCH',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { status: 'acknowledged' },
      });

    expect((await update()).status).toBe(200);
    const limited = await update();
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { error: { code: string } }).error.code).toBe('rate_limited');
  });
});
