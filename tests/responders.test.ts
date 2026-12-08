import { describe, expect, test } from 'bun:test';
import { createHarness, json, request, signIn } from './helpers';
import { hashPassword } from '../src/server/auth/password';
import { ResponderRepository } from '../src/server/db/responders.repository';

const valid = {
  name: 'Harbour Medical Post',
  organization: 'Port Health Authority',
  category: 'medical' as const,
  region: 'Harbour District',
  locality: 'Pier 4',
  contactPhone: '+1 555 0100',
  capabilities: ['triage', 'first aid'],
  verificationStatus: 'unverified',
};

describe('responder directory', () => {
  test('is closed to anonymous callers and to operators for writes', async () => {
    const harness = await createHarness();
    expect((await request(harness.context, '/api/responders')).status).toBe(401);

    const nowIso = new Date().toISOString();
    await harness.context.db
      .query(
        `INSERT INTO users (id, email, display_name, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, 'operator', ?)`,
      )
      .run('op-1', 'operator@example.org', 'Operator', await hashPassword('correct-horse-battery-staple'), nowIso);
    const login = await request(harness.context, '/api/auth/login', {
      method: 'POST',
      body: { email: 'operator@example.org', password: 'correct-horse-battery-staple' },
    });
    const session = await json<{ csrfToken: string }>(login);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const denied = await request(harness.context, '/api/responders', {
      method: 'POST',
      cookie,
      csrf: session.csrfToken,
      body: valid,
    });
    expect(denied.status).toBe(403);
    harness.close();
  });

  test('creates, filters, validates and prevents duplicates', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);

    const created = await request(harness.context, '/api/responders', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: valid,
    });
    expect(created.status).toBe(201);
    const { responder } = await json<{ responder: { id: string; verificationStatus: string; availability: string } }>(
      created,
    );
    expect(responder.verificationStatus).toBe('unverified');
    expect(responder.availability).toBe('unknown');

    const duplicate = await request(harness.context, '/api/responders', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { ...valid, name: '  harbour medical post ' },
    });
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe('duplicate_responder');

    const noSource = await request(harness.context, '/api/responders', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { ...valid, name: 'Verified Without Evidence', verificationStatus: 'verified' },
    });
    expect(noSource.status).toBe(422);

    const invalidCategory = await request(harness.context, '/api/responders', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { ...valid, name: 'Another Post', category: 'space_laser' },
    });
    expect(invalidCategory.status).toBe(422);

    const filtered = await json<{ items: unknown[] }>(
      await request(harness.context, '/api/responders?q=harbour&category=medical&region=HARBOUR%20DISTRICT', {
        cookie: session.cookie,
      }),
    );
    expect(filtered.items).toHaveLength(1);
    const none = await json<{ items: unknown[] }>(
      await request(harness.context, '/api/responders?verification=verified', { cookie: session.cookie }),
    );
    expect(none.items).toHaveLength(0);

    const audit = await harness.context.db
      .query<{ event: string }>("SELECT event FROM audit_log WHERE entity = 'responder'")
      .all();
    expect(audit.map((row) => row.event)).toContain('responder.created');

    harness.close();
  });

  test('requires a source before an entry can be verified, and never promotes sample data', async () => {
    const harness = await createHarness();
    const session = await signIn(harness.context);
    const created = await json<{ responder: { id: string } }>(
      await request(harness.context, '/api/responders', {
        method: 'POST',
        cookie: session.cookie,
        csrf: session.csrfToken,
        body: valid,
      }),
    );

    const verified = await request(harness.context, `/api/responders/${created.responder.id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verificationStatus: 'verified' },
    });
    expect(verified.status).toBe(422);

    const withSource = await request(harness.context, `/api/responders/${created.responder.id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: {
        verificationStatus: 'verified',
        verificationSourceUrl: 'https://example.org/health-directory',
        availability: 'available',
        availabilitySource: 'Duty desk call, 2026-06-01',
      },
    });
    expect(withSource.status).toBe(200);
    const updated = await json<{ responder: { availability: string; verifiedAt: string } }>(withSource);
    expect(updated.responder.availability).toBe('available');
    expect(updated.responder.verifiedAt).toBeString();

    const repo = new ResponderRepository(harness.context.db);
    const sample = await repo.create(
      {
        ...valid,
        name: 'Sample — Training Cell',
        region: 'Demo',
        verificationStatus: 'sample',
        availability: 'unknown',
        notes: 'Training record, not a real service',
      },
      'seed:test',
      new Date().toISOString(),
    );
    const promoted = await request(harness.context, `/api/responders/${sample.id}`, {
      method: 'PATCH',
      cookie: session.cookie,
      csrf: session.csrfToken,
      body: { verificationStatus: 'verified', verificationSourceUrl: 'https://example.org' },
    });
    expect(promoted.status).toBe(422);

    harness.close();
  });
});
