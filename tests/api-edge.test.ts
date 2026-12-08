import { afterEach, describe, expect, test } from 'bun:test';
import type { IncidentDetail, IncidentPage, IntakeReceipt, MetricsResponse, SignalRecord } from '../src/shared/schemas';
import { IncidentRepository } from '../src/server/db/incidents.repository';
import { SignalRepository } from '../src/server/db/signals.repository';
import { SIGNATURE_HEADER, signPayload } from '../src/server/services/dispatch';
import { createHarness, json, request, signIn, type Harness, type HarnessOptions } from './helpers';

/**
 * Route-level coverage that the happy-path API suite does not reach:
 * re-analysis, action completion, blocking, photo intake, provider outages,
 * corrupt stored data, query boundary values and rate limits.
 */

const FLOOD_REPORT =
  'URGENT my uncle and 3 kids are stuck on the first floor near Adyar bridge Chennai, water is rising fast. We need a boat and drinking water.';

const harnesses: Harness[] = [];
async function harness(
  overrides: Parameters<typeof createHarness>[0] = {},
  options: HarnessOptions = {},
): Promise<Harness> {
  const created = await createHarness(overrides, options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) harnesses.pop()?.close();
});

async function submit(context: Harness['context'], text = FLOOD_REPORT, extra: Record<string, unknown> = {}) {
  const response = await request(context, '/api/incidents', {
    body: { text, sourceType: 'text', language: 'en', ...extra },
  });
  return { response, body: await json<{ receipt: IntakeReceipt }>(response) };
}

async function createSignal(
  context: Harness['context'],
  session: Awaited<ReturnType<typeof signIn>>,
  overrides: Record<string, unknown> = {},
) {
  return await request(context, '/api/signals', {
    method: 'POST',
    cookie: session.cookie,
    csrf: session.csrfToken,
    body: {
      kind: 'weather',
      headline: 'Heavy rain continues over Chennai',
      body: 'Extremely heavy rainfall across the district.',
      area: 'Chennai Tamil Nadu',
      category: 'flood',
      severity: 'critical',
      observedAt: '2026-06-01T08:30:00.000Z',
      sourceName: 'Regional Meteorological Centre',
      ...overrides,
    },
  });
}

const VALID_EXTRACTION = {
  title: '<b>Flood</b> near Adyar bridge',
  summary: 'A family is trapped on the first floor with water rising quickly.',
  category: 'flood',
  severity: 'critical',
  location: {
    text: 'Adyar, Chennai',
    region: 'Tamil Nadu',
    latitude: 13.0067,
    longitude: 80.257,
  },
  peopleAffected: null,
  vulnerableGroups: ['children'],
  needs: ['rescue boat'],
  hazards: ['rising water'],
  lifeThreat: true,
  missingInfo: [],
};

type FetchLike = typeof fetch;

/**
 * Routes outbound calls by host. `undefined` for a provider means "transport
 * failure", which is how the app experiences an outage.
 */
function providerFetch(handlers: { gemini?: unknown; weather?: unknown }): FetchLike {
  return ((input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('generativelanguage.googleapis.com')) {
      if (handlers.gemini === undefined) return new Response('upstream down', { status: 503 });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(handlers.gemini) }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.includes('api.open-meteo.com')) {
      if (handlers.weather === undefined) return new Response('upstream down', { status: 503 });
      return new Response(JSON.stringify({ current: handlers.weather }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as FetchLike;
}

function pngBase64(): string {
  const bytes = Buffer.alloc(96);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes.toString('base64');
}

function webpBase64(): string {
  const bytes = Buffer.alloc(96);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(88, 4);
  bytes.write('WEBP', 8, 'ascii');
  return bytes.toString('base64');
}

describe('request body handling', () => {
  test('malformed JSON becomes a validation error, never a 500', async () => {
    const { context } = await harness();
    for (const rawBody of ['{not-json', 'null', '[]', '"just a string"']) {
      const response = await request(context, '/api/auth/login', { method: 'POST', rawBody });
      expect(response.status).toBe(422);
      expect(response.headers.get('content-type') ?? '').toContain('application/json');
    }
  });

  test('a JSON body of the wrong shape reports field-level errors', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: { text: 42, sourceType: 'text', language: 'en' },
    });
    expect(response.status).toBe(422);
    const body = await json<{ error: { fields: Record<string, string> } }>(response);
    expect(body.error.fields.text).toBeTruthy();
  });
});

describe('login validation and throttling', () => {
  test('short passwords and malformed emails are rejected before hashing', async () => {
    const { context } = await harness();
    const short = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ops@example.org', password: 'short' },
    });
    expect(short.status).toBe(422);

    const malformed = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'not-an-email', password: 'correct-horse-battery' },
    });
    expect(malformed.status).toBe(422);
  });

  test('login attempts are rate limited per client address', async () => {
    const { context } = await harness({
      rateLimits: {
        ingest: { windowMs: 60_000, max: 100 },
        login: { windowMs: 60_000, max: 2 },
        loginAccount: { windowMs: 60_000, max: 100 },
        mutation: { windowMs: 60_000, max: 100 },
      },
    });
    await context.auth.ensureOperator({
      email: 'ops@example.org',
      password: 'correct-horse-battery',
      displayName: 'Ops',
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await request(context, '/api/auth/login', {
        method: 'POST',
        body: { email: 'ops@example.org', password: 'wrong-password-000' },
        ip: '198.51.100.7',
      });
      expect(response.status).toBe(401);
    }

    const limited = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ops@example.org', password: 'wrong-password-000' },
      ip: '198.51.100.7',
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    const otherClient = await request(context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ops@example.org', password: 'correct-horse-battery' },
      ip: '198.51.100.8',
    });
    expect(otherClient.status).toBe(200);
  });
});

describe('incident status updates', () => {
  test('rejects the same status, unknown incidents and invalid enums', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    const same = await request(context, `/api/incidents/${id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { status: 'new' },
    });
    expect(same.status).toBe(409);
    expect((await json<{ error: { code: string } }>(same)).error.code).toBe('conflict');

    const invalid = await request(context, `/api/incidents/${id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { status: 'closed' },
    });
    expect(invalid.status).toBe(422);

    const unknown = await request(context, '/api/incidents/00000000-0000-4000-8000-000000000000', {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { status: 'resolved' },
    });
    expect(unknown.status).toBe(404);
  });

  test('a resolved incident stops counting as open but remains in the queue', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    const resolve = await request(context, `/api/incidents/${id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { status: 'resolved' },
    });
    expect(resolve.status).toBe(200);

    const page = await json<IncidentPage>(
      await request(context, '/api/incidents?status=resolved', { cookie: session.cookie }),
    );
    expect(page.total).toBe(1);

    const metrics = await json<MetricsResponse>(await request(context, '/api/metrics', { cookie: session.cookie }));
    expect(metrics.openIncidents).toBe(0);
    expect(metrics.byBand.S2).toBe(0);
  });
});

describe('verification and re-analysis', () => {
  test('reopening a verification records the decision', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    const verify = await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: 'Confirmed by phone.' },
    });
    expect(verify.status).toBe(200);

    const reopen = await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: false, note: 'Could not reach the reporter again.' },
    });
    expect(reopen.status).toBe(200);
    const reopened = (await json<{ incident: IncidentDetail }>(reopen)).incident;
    expect(reopened.verificationStatus).toBe('unverified');

    const audit = await json<{ items: { event: string }[] }>(
      await request(context, `/api/incidents/${id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items[0]?.event).toBe('verification.reopened');
    expect(audit.items.map((entry) => entry.event)).toContain('verification.confirmed');

    const invalidNote = await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: 'x'.repeat(501) },
    });
    expect(invalidNote.status).toBe(422);

    const missing = await request(context, '/api/incidents/00000000-0000-4000-8000-000000000000/verify', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: '' },
    });
    expect(missing.status).toBe(404);
  });

  test('re-analysis picks up a signal recorded after intake', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;
    expect(created.body.receipt.verificationStatus).toBe('unverified');

    // Re-analysis picks up external evidence; an operator entry is context only.
    await new SignalRepository(context.db).create(
      {
        id: crypto.randomUUID(),
        kind: 'weather',
        headline: 'Heavy rain continues over Chennai',
        body: 'Extremely heavy rainfall across the district.',
        area: 'Chennai Tamil Nadu',
        category: 'flood',
        severity: 'critical',
        observedAt: '2026-06-01T08:30:00.000Z',
        sourceName: 'Regional Meteorological Centre',
        sourceUrl: null,
        origin: 'connector',
      },
      '2026-06-01T08:30:00.000Z',
    );

    const response = await request(context, `/api/incidents/${id}/reanalyse`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(response.status).toBe(200);
    const incident = (await json<{ incident: IncidentDetail }>(response)).incident;
    expect(incident.verificationStatus).toBe('corroborated');
    expect(incident.signalLinks).toHaveLength(1);
    expect(incident.signalLinks[0]?.relation).toBe('corroborates');

    const audit = await json<{ items: { event: string }[] }>(
      await request(context, `/api/incidents/${id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items[0]?.event).toBe('verification.rerun');
  });

  test('re-analysis never downgrades an operator-verified incident', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: 'Seen by the ward officer.' },
    });

    const response = await request(context, `/api/incidents/${id}/reanalyse`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(response.status).toBe(200);
    const incident = (await json<{ incident: IncidentDetail }>(response)).incident;
    expect(incident.verificationStatus).toBe('operator_verified');
  });

  test('re-analysis of an unknown incident is a 404', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const response = await request(context, '/api/incidents/00000000-0000-4000-8000-000000000000/reanalyse', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(response.status).toBe(404);
  });
});

describe('action lifecycle', () => {
  test('an approved action can be completed exactly once', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;
    const incident = (
      await json<{ incident: IncidentDetail }>(
        await request(context, `/api/incidents/${id}`, { cookie: session.cookie }),
      )
    ).incident;
    const action = incident.actions[0]!;

    const completeTooEarly = await request(context, `/api/incidents/${id}/actions/${action.id}/complete`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(completeTooEarly.status).toBe(409);

    await request(context, `/api/incidents/${id}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'approved', note: 'Boat dispatched.' },
    });

    const complete = await request(context, `/api/incidents/${id}/actions/${action.id}/complete`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(complete.status).toBe(200);
    const completed = (await json<{ action: { status: string; completedAt: string | null } }>(complete)).action;
    expect(completed.status).toBe('completed');
    expect(completed.completedAt).toBeString();

    const again = await request(context, `/api/incidents/${id}/actions/${action.id}/complete`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
    });
    expect(again.status).toBe(409);

    const audit = await json<{ items: { event: string }[] }>(
      await request(context, `/api/incidents/${id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items.map((entry) => entry.event)).toContain('action.completed');
  });

  test('a blocked action does not dispatch the incident', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;
    const incident = (
      await json<{ incident: IncidentDetail }>(
        await request(context, `/api/incidents/${id}`, { cookie: session.cookie }),
      )
    ).incident;
    const action = incident.actions[0]!;

    const block = await request(context, `/api/incidents/${id}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'blocked', note: 'Duplicate of an earlier call.' },
    });
    expect(block.status).toBe(200);

    const after = (
      await json<{ incident: IncidentDetail }>(
        await request(context, `/api/incidents/${id}`, { cookie: session.cookie }),
      )
    ).incident;
    expect(after.status).toBe('new');
    expect(after.actions.find((entry) => entry.id === action.id)?.status).toBe('blocked');

    const audit = await json<{ items: { event: string }[] }>(
      await request(context, `/api/incidents/${id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items.map((entry) => entry.event)).toContain('action.blocked');
  });

  test('malformed decisions and unknown ids are rejected', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;
    const incident = (
      await json<{ incident: IncidentDetail }>(
        await request(context, `/api/incidents/${id}`, { cookie: session.cookie }),
      )
    ).incident;
    const action = incident.actions[0]!;

    const invalid = await request(context, `/api/incidents/${id}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'maybe', note: '' },
    });
    expect(invalid.status).toBe(422);

    const oversizedNote = await request(context, `/api/incidents/${id}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'approved', note: 'x'.repeat(501) },
    });
    expect(oversizedNote.status).toBe(422);

    const unknownAction = await request(
      context,
      `/api/incidents/${id}/actions/00000000-0000-4000-8000-000000000000/decision`,
      {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { decision: 'approved', note: '' },
      },
    );
    expect(unknownAction.status).toBe(404);

    const unknownIncident = await request(
      context,
      `/api/incidents/00000000-0000-4000-8000-000000000000/actions/${action.id}/decision`,
      {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: { decision: 'approved', note: '' },
      },
    );
    expect(unknownIncident.status).toBe(404);
  });
});

describe('audit trail boundaries', () => {
  test('rejects out-of-range limits and unknown incidents', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    for (const limit of ['0', '201', 'ten']) {
      const response = await request(context, `/api/incidents/${id}/audit?limit=${limit}`, {
        cookie: session.cookie,
      });
      expect(response.status).toBe(422);
    }

    const limited = await json<{ items: unknown[] }>(
      await request(context, `/api/incidents/${id}/audit?limit=1`, { cookie: session.cookie }),
    );
    expect(limited.items).toHaveLength(1);

    const missing = await request(context, '/api/incidents/00000000-0000-4000-8000-000000000000/audit', {
      cookie: session.cookie,
    });
    expect(missing.status).toBe(404);
  });
});

describe('signal intake boundaries', () => {
  test('rejects malformed dates, missing sources and out-of-range limits', async () => {
    const { context } = await harness();
    const session = await signIn(context);

    const badDate = await createSignal(context, session, { observedAt: 'yesterday' });
    expect(badDate.status).toBe(422);

    const missingSource = await createSignal(context, session, { sourceName: '' });
    expect(missingSource.status).toBe(422);

    for (const limit of ['0', '101']) {
      const response = await request(context, `/api/signals?limit=${limit}`, { cookie: session.cookie });
      expect(response.status).toBe(422);
    }
  });

  test('lists the newest observation first and respects the limit', async () => {
    const { context } = await harness();
    const session = await signIn(context);

    await createSignal(context, session, {
      headline: 'Older advisory',
      observedAt: '2026-06-01T06:00:00.000Z',
    });
    await createSignal(context, session, {
      headline: 'Newer advisory',
      observedAt: '2026-06-01T08:45:00.000Z',
    });

    const body = await json<{ items: SignalRecord[] }>(
      await request(context, '/api/signals?limit=1', { cookie: session.cookie }),
    );
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.headline).toBe('Newer advisory');
  });

  test('a UTC offset timestamp is normalised to UTC on storage', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const response = await createSignal(context, session, { observedAt: '2026-06-01T14:00:00+05:30' });
    expect(response.status).toBe(201);
    const signal = (await json<{ signal: SignalRecord }>(response)).signal;
    expect(signal.observedAt).toBe('2026-06-01T08:30:00.000Z');
  });
});

describe('queue pagination boundaries', () => {
  test('out-of-range pages return an empty page with the true total', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submit(context);

    const beyond = await json<IncidentPage>(
      await request(context, '/api/incidents?page=1000&pageSize=50', { cookie: session.cookie }),
    );
    expect(beyond.items).toHaveLength(0);
    expect(beyond.total).toBe(1);
    expect(beyond.totalPages).toBe(1);

    const oversizedPage = await request(context, '/api/incidents?pageSize=51', { cookie: session.cookie });
    expect(oversizedPage.status).toBe(422);
  });

  test('LIKE wildcards in a search term are matched literally', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    await submit(context);

    for (const term of ['%', '_', '%%']) {
      const body = await json<IncidentPage>(
        await request(context, `/api/incidents?search=${encodeURIComponent(term)}`, { cookie: session.cookie }),
      );
      expect(body.total).toBe(0);
    }
  });
});

describe('duplicate detection', () => {
  test('a second report of the same hazard nearby is flagged as a possible duplicate', async () => {
    const { context } = await harness();
    await submit(context);
    const second = await submit(
      context,
      'Water is still rising near Adyar bridge in Chennai. Another family needs a boat and clean water.',
    );

    expect(second.response.status).toBe(201);
    expect(second.body.receipt.duplicateSuspected).toBe(true);
    expect(second.body.receipt.checks.find((check) => check.id === 'duplicate_scan')?.outcome).toBe('warn');
  });
});

describe('dispatch receipts', () => {
  const SECRET = 'dispatch-secret-0123456789';
  const DISPATCH_CONFIG = {
    dispatchWebhookUrl: 'https://responder.example.org/dispatch',
    dispatchWebhookSecret: SECRET,
  };

  async function firstActionId(context: Harness['context'], incidentId: string): Promise<string> {
    const action = await context.db
      .query<{ id: string }>('SELECT id FROM actions WHERE incident_id = ? LIMIT 1')
      .get(incidentId);
    if (!action) throw new Error('No proposed action to acknowledge');
    return action.id;
  }

  test('a signed acknowledgement is recorded against the action', async () => {
    const { context } = await harness(DISPATCH_CONFIG);
    const session = await signIn(context);
    const created = await submit(context);
    const incidentId = created.body.receipt.id;
    const body = JSON.stringify({
      deliveryId: 'delivery-0001',
      incidentId,
      actionId: await firstActionId(context, incidentId),
      status: 'received',
      note: 'Crew acknowledged.',
    });

    const accepted = await request(context, '/api/dispatch/ack', {
      method: 'POST',
      rawBody: body,
      headers: { [SIGNATURE_HEADER]: await signPayload(SECRET, body) },
    });
    expect(accepted.status).toBe(200);

    const audit = await json<{ items: { event: string; detail: Record<string, unknown> }[] }>(
      await request(context, `/api/incidents/${incidentId}/audit`, { cookie: session.cookie }),
    );
    const acknowledgement = audit.items.find((entry) => entry.event === 'dispatch.acknowledged');
    expect(acknowledgement?.detail.deliveryId).toBe('delivery-0001');
  });

  test('a replayed receipt is refused and never double-audited, even concurrently', async () => {
    const { context } = await harness(DISPATCH_CONFIG);
    const session = await signIn(context);
    const created = await submit(context);
    const incidentId = created.body.receipt.id;
    const body = JSON.stringify({
      deliveryId: 'delivery-replay-01',
      incidentId,
      actionId: await firstActionId(context, incidentId),
      status: 'received',
    });
    const headers = { [SIGNATURE_HEADER]: await signPayload(SECRET, body) };
    const send = () => request(context, '/api/dispatch/ack', { method: 'POST', rawBody: body, headers });

    const [first, second] = await Promise.all([send(), send()]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);

    const replay = await send();
    expect(replay.status).toBe(409);
    expect(((await replay.json()) as { error: { code: string } }).error.code).toBe('receipt_replayed');

    const audit = await json<{ items: { event: string }[] }>(
      await request(context, `/api/incidents/${incidentId}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items.filter((entry) => entry.event === 'dispatch.acknowledged')).toHaveLength(1);
  });

  test('unsigned, mis-signed and unknown-action receipts are refused', async () => {
    const { context } = await harness(DISPATCH_CONFIG);
    const created = await submit(context);
    const incidentId = created.body.receipt.id;
    const actionId = await firstActionId(context, incidentId);
    const body = JSON.stringify({ deliveryId: 'delivery-0002', incidentId, actionId, status: 'received' });

    const unsigned = await request(context, '/api/dispatch/ack', { method: 'POST', rawBody: body });
    expect(unsigned.status).toBe(403);

    const misSigned = await request(context, '/api/dispatch/ack', {
      method: 'POST',
      rawBody: body,
      headers: { [SIGNATURE_HEADER]: await signPayload('another-secret-987654321', body) },
    });
    expect(misSigned.status).toBe(403);

    const foreignBody = JSON.stringify({
      deliveryId: 'delivery-0003',
      incidentId,
      actionId: 'not-an-action',
      status: 'received',
    });
    const foreign = await request(context, '/api/dispatch/ack', {
      method: 'POST',
      rawBody: foreignBody,
      headers: { [SIGNATURE_HEADER]: await signPayload(SECRET, foreignBody) },
    });
    expect(foreign.status).toBe(404);
  });

  test('is unavailable when dispatch is not configured', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/dispatch/ack', { method: 'POST', rawBody: '{}' });
    expect(response.status).toBe(404);
  });
});

describe('voice provenance', () => {
  test('cumulative dictation survives a text-first report and the detail contract', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: {
        text: 'Water is rising near Adyar bridge in Chennai and one person needs a boat.',
        sourceType: 'text',
        voiceUsed: true,
        language: 'en',
      },
    });
    expect(response.status).toBe(201);
    const created = await json<{ receipt: { id: string } }>(response);

    const session = await signIn(context);
    const detail = await request(context, `/api/incidents/${created.receipt.id}`, { cookie: session.cookie });
    const body = await json<{ incident: { sourceType: string; voiceUsed: boolean } }>(detail);
    expect(body.incident.sourceType).toBe('text');
    expect(body.incident.voiceUsed).toBe(true);
  });

  test('defaults to false when no dictation was used', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: { text: 'Flood water is rising near Adyar bridge in Chennai, need a boat.', sourceType: 'text' },
    });
    expect(response.status).toBe(201);
    const created = await json<{ receipt: { id: string } }>(response);

    const session = await signIn(context);
    const detail = await request(context, `/api/incidents/${created.receipt.id}`, { cookie: session.cookie });
    const body = await json<{ incident: { voiceUsed: boolean } }>(detail);
    expect(body.incident.voiceUsed).toBe(false);
  });
});

describe('photo intake', () => {
  test('accepts a genuine PNG and produces an honest placeholder report', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: pngBase64() },
      },
    });
    expect(response.status).toBe(201);

    const receipt = (await json<{ receipt: IntakeReceipt }>(response)).receipt;
    expect(receipt.category).toBe('other');
    expect(receipt.locationText).toBe('Location not specified');
    expect(receipt.summary.toLowerCase()).toContain('photo');
    expect(receipt.actions.length).toBeGreaterThan(0);
  });

  test('retains a bounded preview and serves it only to signed-in operators', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: pngBase64() },
        photoThumbnail: { mimeType: 'image/png', dataBase64: pngBase64() },
      },
    });
    expect(created.status).toBe(201);
    const receipt = (await json<{ receipt: IntakeReceipt }>(created)).receipt;
    expect(receipt.photoRetained).toBe(true);

    const anonymous = await request(context, `/api/incidents/${receipt.id}/evidence/photo`);
    expect(anonymous.status).toBe(401);

    const served = await request(context, `/api/incidents/${receipt.id}/evidence/photo`, { cookie: session.cookie });
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('cache-control')).toContain('no-store');
    expect((await served.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const detail = await request(context, `/api/incidents/${receipt.id}`, { cookie: session.cookie });
    const incident = (await json<{ incident: IncidentDetail }>(detail)).incident;
    expect(incident.photoEvidence).toEqual({ mimeType: 'image/png' });
  });

  test('a retained preview must be a real image of the declared type', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: pngBase64() },
        photoThumbnail: { mimeType: 'image/jpeg', dataBase64: pngBase64() },
      },
    });
    expect(response.status).toBe(422);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('invalid_photo');
  });

  test('a preview without a photo is rejected, and the retention purge removes stored evidence', async () => {
    const { context } = await harness();
    const session = await signIn(context);

    const invalid = await request(context, '/api/incidents', {
      body: {
        text: 'Water is rising near the bridge in Chennai.',
        sourceType: 'text',
        language: 'en',
        photoThumbnail: { mimeType: 'image/png', dataBase64: pngBase64() },
      },
    });
    expect(invalid.status).toBe(422);

    const created = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: pngBase64() },
        photoThumbnail: { mimeType: 'image/png', dataBase64: pngBase64() },
      },
    });
    const receipt = (await json<{ receipt: IntakeReceipt }>(created)).receipt;

    const purged = await new IncidentRepository(context.db).purgePhotoEvidenceBefore('2999-01-01T00:00:00.000Z');
    expect(purged).toBeGreaterThanOrEqual(1);

    const after = await request(context, `/api/incidents/${receipt.id}/evidence/photo`, { cookie: session.cookie });
    expect(after.status).toBe(404);
  });

  test('accepts a genuine WebP only when the WEBP marker is present', async () => {
    const { context } = await harness();
    const accepted = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/webp', dataBase64: webpBase64() },
      },
    });
    expect(accepted.status).toBe(201);

    const bogus = Buffer.alloc(96);
    bogus.write('RIFF', 0, 'ascii');
    bogus.write('NOPE', 8, 'ascii');
    const rejected = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/webp', dataBase64: bogus.toString('base64') },
      },
    });
    expect(rejected.status).toBe(422);
    expect((await json<{ error: { code: string } }>(rejected)).error.code).toBe('invalid_photo');
  });

  test('rejects content that does not match its declared type', async () => {
    const { context } = await harness();
    const response = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/jpeg', dataBase64: pngBase64() },
      },
    });
    expect(response.status).toBe(422);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('invalid_photo');
  });

  test('a structurally invalid base64 payload is a validation error, not a crash', async () => {
    const { context } = await harness();
    // Passes the schema's alphabet and length rules but cannot decode: padding
    // is not where base64 allows it, which makes `atob` throw.
    const response = await request(context, '/api/incidents', {
      body: {
        text: '',
        sourceType: 'photo',
        language: 'en',
        photo: { mimeType: 'image/png', dataBase64: '='.repeat(64) },
      },
    });
    expect(response.status).toBe(422);
    expect((await json<{ error: { code: string } }>(response)).error.code).toBe('invalid_photo');
  });
});

describe('provider integration failures', () => {
  test('a Gemini outage falls back to the rule-based extractor with an operator note', async () => {
    const { context } = await harness({ geminiApiKey: 'test-key' }, { fetchImpl: providerFetch({}) });
    const { response, body } = await submit(context);

    expect(response.status).toBe(201);
    expect(body.receipt.engine).toBe('heuristic');
    expect(body.receipt.engineNote).toContain('Gemini was unavailable');
    expect(body.receipt.engineNote).toContain('503');
    expect(body.receipt.category).toBe('flood');
  });

  test('schema-invalid model output is discarded, not stored', async () => {
    const { context } = await harness(
      { geminiApiKey: 'test-key' },
      { fetchImpl: providerFetch({ gemini: { unexpected: 'shape' } }) },
    );
    const { response, body } = await submit(context);

    expect(response.status).toBe(201);
    expect(body.receipt.engine).toBe('heuristic');
    expect(body.receipt.engineNote).toContain('did not match the extraction schema');
  });

  test('a model extraction is normalised before storage', async () => {
    const { context } = await harness(
      { geminiApiKey: 'test-key' },
      { fetchImpl: providerFetch({ gemini: VALID_EXTRACTION }) },
    );
    const { response, body } = await submit(context);

    expect(response.status).toBe(201);
    expect(body.receipt.engine).toBe('gemini');
    expect(body.receipt.engineNote).toBeNull();
    expect(body.receipt.title).toBe('Flood near Adyar bridge');
    expect(body.receipt.peopleAffected).toBeNull();
    expect(body.receipt.locationText).toBe('Adyar, Chennai');
  });

  test('a weather outage degrades to an unavailable check without blocking intake', async () => {
    const { context } = await harness(
      { geminiApiKey: 'test-key', weatherEnabled: true },
      { fetchImpl: providerFetch({ gemini: VALID_EXTRACTION }) },
    );
    const { response, body } = await submit(context);

    expect(response.status).toBe(201);
    const weather = body.receipt.checks.find((check) => check.id === 'live_weather');
    expect(weather?.outcome).toBe('unavailable');
    expect(weather?.detail).toContain('did not respond');
  });

  test('live rainfall corroborates a flood report end to end', async () => {
    const { context } = await harness(
      { geminiApiKey: 'test-key', weatherEnabled: true },
      {
        fetchImpl: providerFetch({
          gemini: VALID_EXTRACTION,
          weather: { precipitation: 6.4, wind_speed_10m: 18, temperature_2m: 27, weather_code: 63 },
        }),
      },
    );
    const { response, body } = await submit(context);

    expect(response.status).toBe(201);
    const weather = body.receipt.checks.find((check) => check.id === 'live_weather');
    expect(weather?.outcome).toBe('pass');
    expect(weather?.detail).toContain('rainfall');
    expect(body.receipt.verificationStatus).toBe('corroborated');
  });
});

describe('corrupt stored data', () => {
  test('a malformed JSON column degrades to empty values instead of a 500', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    const created = await submit(context);
    const id = created.body.receipt.id;

    await context.db
      .query(
        `UPDATE incidents
            SET checks = '{not-json',
                priority_factors = 'null',
                vulnerable_groups = '"not-an-array"',
                needs = '{"a":1}'
          WHERE id = ?`,
      )
      .run(id);

    const response = await request(context, `/api/incidents/${id}`, { cookie: session.cookie });
    expect(response.status).toBe(200);
    const incident = (await json<{ incident: IncidentDetail }>(response)).incident;
    expect(incident.checks).toEqual([]);
    expect(incident.priorityFactors).toEqual([]);
    expect(incident.vulnerableGroups).toEqual([]);
    expect(incident.needs).toEqual([]);

    const queue = await request(context, '/api/incidents', { cookie: session.cookie });
    expect(queue.status).toBe(200);
    expect((await json<IncidentPage>(queue)).items).toHaveLength(1);
  });
});

describe('dispatch webhook', () => {
  const SECRET = '0123456789abcdef';

  function dispatchStub(status: number) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        init,
      });
      return Promise.resolve(new Response('{}', { status }));
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  async function approveFirstAction(context: Harness['context'], session: Awaited<ReturnType<typeof signIn>>) {
    const created = await submit(context);
    const incident = (
      await json<{ incident: IncidentDetail }>(
        await request(context, `/api/incidents/${created.body.receipt.id}`, { cookie: session.cookie }),
      )
    ).incident;
    const action = incident.actions[0]!;
    const response = await request(context, `/api/incidents/${incident.id}/actions/${action.id}/decision`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { decision: 'approved', note: 'Send to the field team.' },
    });
    return { response, incident, action };
  }

  test('an approved action is delivered as a signed payload and audited', async () => {
    const { calls, fetchImpl } = dispatchStub(202);
    const { context } = await harness(
      { dispatchWebhookUrl: 'https://dispatch.example/hook', dispatchWebhookSecret: SECRET },
      { fetchImpl },
    );
    const session = await signIn(context);
    const { response, incident, action } = await approveFirstAction(context, session);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://dispatch.example/hook');

    const body = calls[0]?.init?.body as string;
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers['x-lifeline-event']).toBe('action.approved');
    expect(headers['x-lifeline-signature']).toBe(await signPayload(SECRET, body));

    const payload = JSON.parse(body) as {
      incident: { id: string };
      action: { id: string; title: string };
      approvedBy: string;
      rawText?: string;
    };
    expect(payload.incident.id).toBe(incident.id);
    expect(payload.action.id).toBe(action.id);
    expect(payload.approvedBy).toBe('coordinator@example.org');
    expect(payload.rawText).toBeUndefined();

    const audit = await json<{ items: { event: string; detail: Record<string, unknown> }[] }>(
      await request(context, `/api/incidents/${incident.id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items[0]?.event).toBe('dispatch.sent');
    expect(audit.items[0]?.detail.status).toBe(202);
  });

  test('a failed delivery is audited but never blocks the human approval', async () => {
    const { fetchImpl } = dispatchStub(503);
    const { context } = await harness(
      { dispatchWebhookUrl: 'https://dispatch.example/hook', dispatchWebhookSecret: SECRET },
      { fetchImpl },
    );
    const session = await signIn(context);
    const { response, incident } = await approveFirstAction(context, session);

    expect(response.status).toBe(200);
    const approval = (await json<{ action: { status: string } }>(response)).action;
    expect(approval.status).toBe('approved');

    const audit = await json<{ items: { event: string; detail: Record<string, unknown> }[] }>(
      await request(context, `/api/incidents/${incident.id}/audit`, { cookie: session.cookie }),
    );
    expect(audit.items[0]?.event).toBe('dispatch.failed');
    expect(audit.items[0]?.detail.status).toBe(503);
  });

  test('no request is made when the webhook is not configured', async () => {
    const { calls, fetchImpl } = dispatchStub(200);
    const { context } = await harness({}, { fetchImpl });
    const session = await signIn(context);
    const { response } = await approveFirstAction(context, session);

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(0);
  });
});

describe('metrics detail', () => {
  test('verified share and active signal counts reflect the last 24 hours', async () => {
    const { context } = await harness();
    const session = await signIn(context);

    await createSignal(context, session, {
      headline: 'Stale advisory',
      observedAt: '2026-05-28T08:00:00.000Z',
    });
    const created = await submit(context);
    const id = created.body.receipt.id;

    await request(context, `/api/incidents/${id}/verify`, {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verified: true, note: 'Confirmed on site.' },
    });

    const metrics = await json<MetricsResponse>(await request(context, '/api/metrics', { cookie: session.cookie }));
    expect(metrics.verifiedShare).toBe(1);
    expect(metrics.activeSignals).toBe(0);

    await createSignal(context, session, { headline: 'Fresh advisory', observedAt: '2026-06-01T08:50:00.000Z' });
    const refreshed = await json<MetricsResponse>(await request(context, '/api/metrics', { cookie: session.cookie }));
    expect(refreshed.activeSignals).toBe(1);
  });
});

describe('global error handling', () => {
  test('an unexpected failure becomes a generic 500 that leaks no internals', async () => {
    const { context } = await harness();
    const session = await signIn(context);
    // Simulate a defect below the route: the handler must still answer safely.
    Object.defineProperty(context.incidents, 'listIncidents', {
      value: () => {
        throw new Error('cannot open /srv/secrets/lifeline.sqlite: permission denied');
      },
    });

    const response = await request(context, '/api/incidents', { cookie: session.cookie });
    expect(response.status).toBe(500);

    const body = await json<{ error: { code: string; message: string; requestId?: string } }>(response);
    expect(body.error.code).toBe('internal_error');
    expect(body.error.message).toContain('Something went wrong on our side');
    expect(body.error.requestId).toBeTruthy();

    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain('/srv/secrets');
    expect(serialised).not.toContain('permission denied');
    expect(serialised).not.toContain('stack');
  });
});
