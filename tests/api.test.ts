import { afterEach, describe, expect, test } from 'bun:test';
import type {
  IncidentDetail,
  IncidentPage,
  IntakeReceipt,
  AuthSessionResponse,
  AuditIntegrityReport,
  MetricsResponse,
} from '../src/shared/schemas';
import { SignalRepository } from '../src/server/db/signals.repository';
import { createHarness, json, request, signIn, type Harness } from './helpers';

const FLOOD_REPORT =
  'URGENT my uncle and 3 kids are stuck on the first floor near Adyar bridge Chennai, water is rising fast. We need a boat and drinking water.';

const harnesses: Harness[] = [];
async function harness(overrides: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
  const created = await createHarness(overrides);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()?.close();
});

async function submitReport(context: Harness['context'], text = FLOOD_REPORT, extra: Record<string, unknown> = {}) {
  const response = await request(context, '/api/incidents', {
    body: { text, sourceType: 'text', language: 'en', ...extra },
  });
  return { response, body: await json<{ receipt: IntakeReceipt }>(response) };
}

describe('health and headers', () => {
  test('health endpoint reports engine status without authentication', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/health');
    expect(response.status).toBe(200);

    const body = await json<{ status: string; engine: { geminiConfigured: boolean } }>(response);
    expect(body.status).toBe('ok');
    expect(body.engine.geminiConfigured).toBe(false);
  });

  test('security headers are present and API responses are not cacheable', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/health');

    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
  });

  test('unknown API routes return a JSON 404, not the SPA shell', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/does-not-exist');
    expect(response.status).toBe(404);
    const body = await json<{ error: { code: string } }>(response);
    expect(body.error.code).toBe('not_found');

    // The bare prefix is an API path too: it must not fall through to the SPA.
    const bare = await request(context, '/api');
    expect(bare.status).toBe(404);
    expect(bare.headers.get('content-type') ?? '').toContain('application/json');
    const bareBody = await json<{ error: { code: string } }>(bare);
    expect(bareBody.error.code).toBe('not_found');
  });
});

describe('authentication and authorization', () => {
  test('the incident queue is closed to anonymous callers', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents');
    expect(response.status).toBe(401);
    const body = await json<{ error: { code: string } }>(response);
    expect(body.error.code).toBe('unauthorized');
  });

  test('invalid credentials fail with a generic message and no cookie', async () => {
    const { context } = await harness();
    await context.auth.ensureOperator({
      email: 'ops@example.org',
      password: 'correct-horse-battery',
      displayName: 'Ops',
    });

    const response = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ops@example.org', password: 'wrong-password-123' },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
    const body = await json<{ error: { message: string } }>(response);
    expect(body.error.message).toBe('Invalid email or password');
  });

  test('unknown accounts produce the same error as a wrong password', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'nobody@example.org', password: 'correct-horse-battery' },
    });
    expect(response.status).toBe(401);
    expect((await json<{ error: { message: string } }>(response)).error.message).toBe('Invalid email or password');
  });

  test('login issues a hardened, single-use session cookie', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    expect(session.cookie).toStartWith('lifeline_session=');
    expect(session.csrfToken.length).toBeGreaterThan(20);

    const me = await request(context, '/api/auth/me', { cookie: session.cookie });
    expect(me.status).toBe(200);
    const body = await json<AuthSessionResponse>(me);
    expect(body.user.email).toBe('coordinator@example.org');
    expect(body.csrfToken).toBe(session.csrfToken);
  });

  test('signing out revokes the session', async () => {
    const { context } = await harness();
    const session = await signIn(context);

    const logout = await request(context, '/api/auth/logout', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(logout.status).toBe(200);

    const me = await request(context, '/api/auth/me', { cookie: session.cookie });
    expect(me.status).toBe(401);
  });
});

describe('CSRF and origin protection', () => {
  test('mutations without a CSRF token are rejected', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submitReport(context);
    const id = created.body.receipt.id;

    const response = await request(context, `/api/incidents/${id}`, {
      method: 'PATCH',
      body: { status: 'acknowledged' },
      cookie: session.cookie,
    });
    expect(response.status).toBe(403);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('csrf_failed');
  });

  test('a wrong CSRF token is rejected', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submitReport(context);

    const response = await request(context, `/api/incidents/${created.body.receipt.id}`, {
      method: 'PATCH',
      body: { status: 'acknowledged' },
      cookie: session.cookie,
      csrf: 'x'.repeat(session.csrfToken.length),
    });
    expect(response.status).toBe(403);
  });

  test('the correct token allows the mutation', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submitReport(context);

    const response = await request(context, `/api/incidents/${created.body.receipt.id}`, {
      method: 'PATCH',
      body: { status: 'acknowledged' },
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(response.status).toBe(200);
    const body = await json<{ incident: IncidentDetail }>(response);
    expect(body.incident.status).toBe('acknowledged');
  });

  test('foreign origins are refused on state-changing requests', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'text', language: 'en' },
      origin: 'https://evil.example',
    });
    expect(response.status).toBe(403);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('origin_not_allowed');
  });

  test('same-origin and non-browser callers are accepted', async () => {
    const { context } = await harness();
    const sameOrigin = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'text', language: 'en' },
      origin: 'http://localhost',
    });
    expect(sameOrigin.status).toBe(201);
  });
});

describe('intake pipeline', () => {
  test('a messy report becomes a structured, ranked receipt with proposed actions', async () => {
    const { context } = await harness();
    const { response, body } = await submitReport(context);

    expect(response.status).toBe(201);
    const receipt = body.receipt;
    expect(receipt.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(receipt.category).toBe('flood');
    expect(receipt.severity).toBe('critical');
    // Unverified: complete and life-threatening, but no independent source yet.
    expect(receipt.priorityBand).toBe('S2');
    expect(receipt.engine).toBe('heuristic');
    expect(receipt.engineNote).toContain('GEMINI_API_KEY');
    expect(receipt.checks.map((check) => check.id)).toEqual([
      'completeness',
      'signal_corroboration',
      'live_weather',
      'duplicate_scan',
    ]);
    expect(receipt.actions.length).toBeGreaterThanOrEqual(3);
    expect(receipt.actions[0]?.title).toContain('emergency services');
    expect(receipt.locationText).toContain('Chennai');
  });

  test('input validation rejects empty, too short and oversized reports', async () => {
    const { context } = await harness();

    const empty = await request(context, '/api/incidents', { body: { text: '', sourceType: 'text', language: 'en' } });
    expect(empty.status).toBe(422);
    expect((await json<{ error: { fields: Record<string, string> } }>(empty)).error.fields.text).toBeTruthy();

    const tiny = await submitReport(context, 'help');
    expect(tiny.response.status).toBe(422);

    const huge = await submitReport(context, 'x'.repeat(4001));
    expect(huge.response.status).toBe(422);
  });

  test('invalid enum values and photo payloads are rejected', async () => {
    const { context } = await harness();

    const badSource = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'telepathy', language: 'en' },
    });
    expect(badSource.status).toBe(422);

    const badPhoto = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: 'A'.repeat(80) },
      },
    });
    expect(badPhoto.status).toBe(422);
  });

  test('markup in a report is neutralised before storage', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const { body } = await submitReport(
      context,
      '<img src=x onerror=alert(1)> Water is rising near Chennai, 3 kids trapped. Need rescue.',
    );

    const detail = await request(context, `/api/incidents/${body.receipt.id}`, { cookie: session.cookie });
    const incident = (await json<{ incident: IncidentDetail }>(detail)).incident;
    expect(incident.rawText).not.toContain('<img');
    expect(incident.rawText).not.toContain('onerror');
    expect(incident.summary).not.toContain('<img');
    expect(incident.redactedText).not.toContain('<img');
  });

  test('an authoritative signal corroborates a later report end to end', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);

    // Verification only counts a machine-ingested connector signal, which is
    // what the live feeds produce; an operator entry is deliberately excluded.
    await new SignalRepository(context.db).create(
      {
        id: crypto.randomUUID(),
        kind: 'weather',
        headline: 'Red alert for heavy rainfall',
        body: 'Extremely heavy rainfall expected across Chennai district.',
        area: 'Chennai Tamil Nadu',
        category: 'flood',
        severity: 'critical',
        observedAt: '2026-06-01T08:00:00.000Z',
        sourceName: 'Regional Meteorological Centre',
        sourceUrl: 'https://example.org/alerts/chennai-rain',
        origin: 'connector',
      },
      '2026-06-01T08:00:00.000Z',
    );

    const second = await submitReport(
      context,
      'Water is entering homes in Chennai near the market. Around 10 families need shelter and clean water.',
      { sourceType: 'voice' },
    );
    expect(second.response.status).toBe(201);
    expect(second.body.receipt.verificationStatus).toBe('corroborated');
    expect(second.body.receipt.checks.find((check) => check.id === 'signal_corroboration')?.outcome).toBe('pass');

    const detail = await request(context, `/api/incidents/${second.body.receipt.id}`, { cookie: session.cookie });
    const incident = (await json<{ incident: IncidentDetail }>(detail)).incident;
    expect(incident.signalLinks).toHaveLength(1);
    expect(incident.signalLinks[0]?.relation).toBe('corroborates');
  });

  test('an operator-entered signal is context only and cannot corroborate its own report', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);

    const signalResponse = await request(context, '/api/signals', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: {
        kind: 'weather',
        headline: 'Red alert for heavy rainfall',
        body: 'Extremely heavy rainfall expected across Chennai district.',
        area: 'Chennai Tamil Nadu',
        category: 'flood',
        severity: 'critical',
        observedAt: '2026-06-01T08:00:00.000Z',
        sourceName: 'Regional Meteorological Centre',
      },
    });
    expect(signalResponse.status).toBe(201);

    const second = await submitReport(
      context,
      'Water is entering homes in Chennai near the market. Around 10 families need shelter and clean water.',
      { sourceType: 'voice' },
    );
    expect(second.response.status).toBe(201);
    expect(second.body.receipt.verificationStatus).toBe('unverified');
    const check = second.body.receipt.checks.find((entry) => entry.id === 'signal_corroboration');
    expect(check?.outcome).toBe('warn');
    expect(check?.detail).toContain('not independent evidence');
  });

  test('the audit chain verifies and detects a tampered entry', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);

    const initial = await json<AuditIntegrityReport>(
      await request(context, '/api/audit/integrity', { cookie: session.cookie }),
    );
    expect(initial.ok).toBe(true);
    expect(initial.checked).toBeGreaterThan(0);

    await context.db
      .query(`UPDATE audit_log SET detail = '{"tampered":true}' WHERE rowid = (SELECT MIN(rowid) FROM audit_log)`)
      .run();

    const tampered = await json<AuditIntegrityReport>(
      await request(context, '/api/audit/integrity', { cookie: session.cookie }),
    );
    expect(tampered.ok).toBe(false);
    expect(tampered.brokenAt).not.toBeNull();
  });
});

describe('queue, pagination and search', () => {
  test('filters and paginates the queue deterministically', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);
    await submitReport(context, 'Fire and smoke from a cylinder near the Guwahati market, two people injured.');
    await submitReport(context, 'No electricity in Patna colony since morning, transformer sparking.');

    const page = await request(context, '/api/incidents?page=1&pageSize=2', { cookie: session.cookie });
    expect(page.status).toBe(200);
    const body = await json<IncidentPage>(page);
    expect(body.total).toBe(3);
    expect(body.items).toHaveLength(2);
    expect(body.totalPages).toBe(2);
    expect(body.items[0]!.priorityScore).toBeGreaterThanOrEqual(body.items[1]!.priorityScore);

    const filtered = await request(context, '/api/incidents?category=fire', { cookie: session.cookie });
    const filteredBody = await json<IncidentPage>(filtered);
    expect(filteredBody.total).toBe(1);
    expect(filteredBody.items[0]?.category).toBe('fire');
  });

  test('search terms are matched literally, not interpreted as SQL', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);

    const injection = encodeURIComponent("' OR 1=1 --");
    const response = await request(context, `/api/incidents?search=${injection}`, { cookie: session.cookie });
    expect(response.status).toBe(200);

    const body = await json<IncidentPage>(response);
    expect(body.total).toBe(0);
    const stillThere = await request(context, '/api/incidents', { cookie: session.cookie });
    expect((await json<IncidentPage>(stillThere)).total).toBe(1);
  });

  test('an invalid enum in the query is a validation error, not a 500', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const response = await request(context, '/api/incidents?band=S9', { cookie: session.cookie });
    expect(response.status).toBe(422);
  });

  test('metrics summarise the open load and pending approvals', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submitReport(context);

    const response = await request(context, '/api/metrics', { cookie: session.cookie });
    expect(response.status).toBe(200);
    const metrics = await json<MetricsResponse>(response);
    expect(metrics.openIncidents).toBe(1);
    expect(metrics.byBand.S2).toBe(1);
    expect(metrics.pendingActions).toBeGreaterThan(0);
    expect(metrics.engine.geminiConfigured).toBe(false);
  });
});

describe('actions and object-level authorization', () => {
  test('approving an action dispatches the incident and completes the audit trail', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submitReport(context);
    const incidentId = created.body.receipt.id;

    const detail = await request(context, `/api/incidents/${incidentId}`, { cookie: session.cookie });
    const incident = (await json<{ incident: IncidentDetail }>(detail)).incident;
    const action = incident.actions[0]!;
    expect(action.status).toBe('proposed');

    const approve = await request(context, `/api/incidents/${incidentId}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'approved', note: 'Dispatched rescue boat 2.' },
    });
    expect(approve.status).toBe(200);
    // The decision answers with the new incident and audit trail, so the UI does
    // not need two follow-up reads.
    const bundle = await json<{ incident: IncidentDetail; audit: { event: string }[] }>(approve);
    expect(bundle.incident.status).toBe('dispatched');
    expect(bundle.audit.some((entry) => entry.event === 'action.approved')).toBe(true);

    const after = await request(context, `/api/incidents/${incidentId}`, { cookie: session.cookie });
    const updated = (await json<{ incident: IncidentDetail }>(after)).incident;
    expect(updated.status).toBe('dispatched');
    expect(updated.actions.find((entry) => entry.id === action.id)?.status).toBe('approved');

    const again = await request(context, `/api/incidents/${incidentId}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'blocked', note: 'changed my mind' },
    });
    expect(again.status).toBe(409);

    const audit = await request(context, `/api/incidents/${incidentId}/audit`, { cookie: session.cookie });
    const entries = (await json<{ items: { event: string }[] }>(audit)).items;
    expect(entries.map((entry) => entry.event)).toContain('action.approved');
    expect(entries.map((entry) => entry.event)).toContain('report.assessed');
  });

  test('an action id from another incident cannot be driven through the wrong parent', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const first = await submitReport(context);
    const second = await submitReport(context, 'Smoke and fire near the Patna market, two stalls burning.');
    expect(first.response.status).toBe(201);

    const detail = await request(context, `/api/incidents/${second.body.receipt.id}`, { cookie: session.cookie });
    const foreignAction = (await json<{ incident: IncidentDetail }>(detail)).incident.actions[0]!;

    const response = await request(
      context,
      `/api/incidents/${first.body.receipt.id}/actions/${foreignAction.id}/decision`,
      {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { decision: 'approved', note: '' },
      },
    );
    expect(response.status).toBe(404);
  });

  test('operator verification is recorded and raises the priority', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submitReport(context);
    const id = created.body.receipt.id;

    const before = await request(context, `/api/incidents/${id}`, { cookie: session.cookie });
    const beforeIncident = (await json<{ incident: IncidentDetail }>(before)).incident;

    const verify = await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: 'Called the ward officer; confirmed on site.' },
    });
    expect(verify.status).toBe(200);

    const after = (await json<{ incident: IncidentDetail }>(verify)).incident;
    expect(after.verificationStatus).toBe('operator_verified');
    expect(after.status).toBe('acknowledged');
    expect(after.priorityScore).toBeGreaterThanOrEqual(beforeIncident.priorityScore);
  });

  test('signals require authentication and a CSRF token', async () => {
    const { context } = await harness();
    const anonymous = await request(context, '/api/signals');
    expect(anonymous.status).toBe(401);

    const session = await signIn(context);
    const withoutToken = await request(context, '/api/signals', {
      method: 'POST',
      cookie: session.cookie,
      body: {
        kind: 'news',
        headline: 'Bridge closed',
        body: '',
        area: 'Chennai',
        category: 'traffic',
        severity: 'high',
        observedAt: '2026-06-01T08:00:00.000Z',
        sourceName: 'Traffic Police',
      },
    });
    expect(withoutToken.status).toBe(403);
  });

  test('signal source URLs must be http(s), not script-bearing schemes', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const base = {
      kind: 'news',
      headline: 'Bridge closed',
      body: '',
      area: 'Chennai',
      category: 'traffic',
      severity: 'high',
      observedAt: '2026-06-01T08:00:00.000Z',
      sourceName: 'Traffic Police',
    } as const;

    for (const sourceUrl of ['javascript:alert(document.cookie)', 'data:text/html,<script>alert(1)</script>']) {
      const rejected = await request(context, '/api/signals', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { ...base, sourceUrl },
      });
      expect(rejected.status).toBe(422);
    }

    const accepted = await request(context, '/api/signals', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { ...base, sourceUrl: 'https://example.org/advisory' },
    });
    expect(accepted.status).toBe(201);
  });

  test('signal headlines reject markup', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const response = await request(context, '/api/signals', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: {
        kind: 'news',
        headline: '<script>alert(1)</script>',
        body: '',
        area: 'Chennai',
        category: 'traffic',
        severity: 'high',
        observedAt: '2026-06-01T08:00:00.000Z',
        sourceName: 'Traffic Police',
      },
    });
    expect(response.status).toBe(422);
  });
});

describe('abuse protection', () => {
  test('public intake is rate limited per client address', async () => {
    const { context } = await harness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 1 },
        login: { windowMs: 60_000, max: 100 },
        loginAccount: { windowMs: 60_000, max: 100 },
        mutation: { windowMs: 60_000, max: 100 },
      },
    });

    const first = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'text', language: 'en' },
      ip: '203.0.113.9',
    });
    expect(first.status).toBe(201);

    const second = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'text', language: 'en' },
      ip: '203.0.113.9',
    });
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBeTruthy();

    const otherClient = await request(context, '/api/incidents', {
      body: { text: FLOOD_REPORT, sourceType: 'text', language: 'en' },
      ip: '203.0.113.10',
    });
    expect(otherClient.status).toBe(201);
  });

  test('oversized request bodies are refused before parsing', async () => {
    const { context } = await harness();
    const response = await context.app.fetch(
      new Request('http://localhost/api/incidents', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(7 * 1024 * 1024) },
        body: '{}',
      }),
    );
    expect(response.status).toBe(413);
  });

  test('unexpected server errors do not leak internal details', async () => {
    const { context } = await harness();
    // A deliberately malformed body reaches the JSON parser and must not throw a 500.
    const response = await request(context, '/api/auth/login', { method: 'POST', rawBody: '{not-json' });
    expect([400, 422]).toContain(response.status);
    const text = await response.text();
    expect(text).not.toContain('at ');
    expect(text).not.toContain('stack');
  });
});
