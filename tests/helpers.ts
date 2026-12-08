import { expect } from 'bun:test';
import type { AppConfig } from '../src/server/config';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { createServerContext, type ServerContext } from '../src/server/app';

/**
 * Test harness: the exact production application graph, backed by an in-memory
 * SQLite database and a clock that never moves, so assertions are deterministic.
 */

export const FIXED_NOW = new Date('2026-06-01T09:00:00.000Z');
export const now = (): Date => FIXED_NOW;

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    env: 'test',
    port: 0,
    databasePath: ':memory:',
    sessionTtlHours: 12,
    cookieSecure: false,
    allowedOrigins: [],
    geminiApiKey: null,
    geminiModel: 'gemini-3.5-flash-lite',
    geminiTimeoutMs: 1_000,
    dispatchWebhookUrl: null,
    dispatchWebhookSecret: null,
    weatherEnabled: false,
    weatherTimeoutMs: 500,
    liveSignalsEnabled: true,
    liveFeedTimeoutMs: 500,
    evidenceRetentionDays: 30,
    // Fixed test key: 32 bytes, base64url. Never used outside tests.
    dataEncryptionKey: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY',
    previousEncryptionKeys: [],
    mfaIssuer: 'Lifeline Bridge Test',
    mfaChallengeTtlSeconds: 300,
    seedOperator: null,
    rateLimits: {
      ingest: { windowMs: 60_000, max: 1_000 },
      login: { windowMs: 60_000, max: 1_000 },
      loginAccount: { windowMs: 60_000, max: 1_000 },
      mutation: { windowMs: 60_000, max: 1_000 },
    },
    logLevel: 'error',
    ...overrides,
  };
}

export interface Harness {
  context: ServerContext;
  close: () => void;
}

export interface HarnessOptions {
  /** Stub outbound HTTP (Gemini, Open-Meteo). Defaults to a failing transport. */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export async function createHarness(
  overrides: Partial<AppConfig> = {},
  options: HarnessOptions = {},
): Promise<Harness> {
  const db = openSqliteDatabase(':memory:');
  const context = await createServerContext({
    config: testConfig(overrides),
    db,
    now: options.now ?? now,
    // Outbound network is never available in tests; providers must degrade.
    fetchImpl:
      options.fetchImpl ??
      ((() =>
        Promise.resolve(
          new Response('{"error":"network disabled in tests"}', { status: 503 }),
        )) as unknown as typeof fetch),
  });
  return { context, close: () => db.close() };
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  cookie?: string;
  csrf?: string;
  origin?: string;
  ip?: string;
  rawBody?: string;
  headers?: Record<string, string>;
}

export async function request(context: ServerContext, path: string, options: RequestOptions = {}): Promise<Response> {
  const headers = new Headers({ 'x-client-ip': options.ip ?? '127.0.0.1' });
  if (options.cookie) headers.set('cookie', options.cookie);
  if (options.csrf) headers.set('x-csrf-token', options.csrf);
  if (options.origin) headers.set('origin', options.origin);
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);

  const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (body !== undefined) headers.set('content-type', 'application/json');

  return await context.app.fetch(
    new Request(`http://localhost${path}`, {
      method: options.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      ...(body === undefined ? {} : { body }),
    }),
  );
}

export interface OperatorSession {
  cookie: string;
  csrfToken: string;
  user: { id: string; email: string; displayName: string; role: string };
}

export async function signIn(
  context: ServerContext,
  email = 'coordinator@example.org',
  password = 'correct-horse-battery-staple',
): Promise<OperatorSession> {
  await context.auth.ensureOperator({ email, password, displayName: 'Test Coordinator' });
  const response = await request(context, '/api/auth/login', { method: 'POST', body: { email, password } });
  if (!response.ok) throw new Error(`Login failed in test setup: ${response.status}`);

  const setCookie = response.headers.get('set-cookie') ?? '';
  const body = (await response.json()) as { csrfToken: string; user: OperatorSession['user'] };
  return { cookie: setCookie.split(';')[0] ?? '', csrfToken: body.csrfToken, user: body.user };
}

export async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Asserts a promise rejects with a matching message, without relying on a
 * matcher whose return type is not awaited. */
export async function expectRejects(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error instanceof Error ? error.message : String(error)).toMatch(pattern);
    return;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}
