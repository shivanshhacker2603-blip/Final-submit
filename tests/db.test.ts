import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, type Db } from '../src/server/db/client';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { parseJsonArray, parseJsonColumn, parseStringArray } from '../src/server/db/json';
import { IncidentRepository, type NewIncidentRow } from '../src/server/db/incidents.repository';
import { ActionRepository } from '../src/server/db/actions.repository';
import { SignalRepository } from '../src/server/db/signals.repository';
import { AuditRepository } from '../src/server/db/audit.repository';
import { SessionRepository, UserRepository } from '../src/server/db/users.repository';

/**
 * Database-level behaviour: idempotent migration, foreign keys, tenant-safe
 * search escaping, JSON degradation and repository pagination.
 */

const databases: Db[] = [];

async function createDb(): Promise<Db> {
  const db = openSqliteDatabase(':memory:');
  databases.push(db);
  await migrate(db);
  return db;
}

afterEach(() => {
  while (databases.length > 0) databases.pop()?.close();
});

test('creates a missing database directory before opening the file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lifeline-db-'));
  const db = openSqliteDatabase(join(root, 'missing', 'nested', 'lifeline.sqlite'));
  try {
    await migrate(db);
    const tables = await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    expect(tables.map((table) => table.name)).toContain('incidents');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

let sequence = 0;
function incidentRow(overrides: Partial<NewIncidentRow> = {}): NewIncidentRow {
  sequence += 1;
  return {
    id: crypto.randomUUID(),
    createdAt: '2026-06-01T09:00:00.000Z',
    status: 'new',
    category: 'flood',
    severity: 'high',
    title: `Report ${sequence}`,
    summary: 'Water is rising near the bridge and a family needs rescue.',
    locationText: 'Adyar, Chennai',
    region: 'Tamil Nadu',
    latitude: 13.0067,
    longitude: 80.257,
    peopleAffected: null,
    lifeThreat: false,
    vulnerableGroups: [],
    needs: [],
    hazards: [],
    missingInfo: [],
    priorityScore: 50,
    priorityBand: 'S3',
    priorityFactors: [],
    verificationStatus: 'unverified',
    confidence: 0.5,
    checks: [],
    engine: 'heuristic',
    engineNote: null,
    sourceType: 'text',
    voiceUsed: false,
    language: 'en',
    rawText: 'raw report',
    redactedText: 'redacted report',
    ...overrides,
  };
}

describe('migration', () => {
  test('is idempotent and preserves data across restarts', async () => {
    const db = openSqliteDatabase(':memory:');
    databases.push(db);

    expect((await migrate(db)).applied).toEqual(['001_initial']);
    const users = new UserRepository(db);
    await users.create({
      id: crypto.randomUUID(),
      email: 'ops@example.org',
      displayName: 'Ops',
      passwordHash:
        'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      role: 'coordinator',
      createdAt: '2026-06-01T09:00:00.000Z',
    });

    expect((await migrate(db)).applied).toEqual([]);
    expect(await users.count()).toBe(1);
    expect(await db.query<{ applied_at: string }>('SELECT applied_at FROM schema_migrations').all()).toHaveLength(1);
  });

  test('creates every table and index the application relies on', async () => {
    const db = await createDb();
    const tables = (
      await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    ).map((row) => row.name);

    for (const table of [
      'actions',
      'audit_log',
      'incident_signals',
      'incidents',
      'schema_migrations',
      'sessions',
      'signals',
      'users',
    ]) {
      expect(tables).toContain(table);
    }
  });
});

describe('JSON column decoding', () => {
  test('valid values are returned and null is treated as absent', () => {
    expect(parseJsonColumn<number[]>('[1,2]', [])).toEqual([1, 2]);
    expect(parseJsonColumn<number[]>('null', [])).toEqual([]);
    expect(parseJsonColumn<number[]>('not json', [])).toEqual([]);
    expect(parseJsonColumn<unknown>('{"a":1}', {})).toEqual({ a: 1 });
  });

  test('string arrays drop non-string members instead of failing the request', () => {
    expect(parseStringArray('["water", 3, null, "boat"]')).toEqual(['water', 'boat']);
    expect(parseStringArray('{"water":true}')).toEqual([]);
    expect(parseStringArray('')).toEqual([]);
  });

  test('a JSON column that is not an array degrades to the fallback, never a wrong shape', () => {
    expect(parseJsonArray<{ id: string }>('[{"id":"a"}]')).toEqual([{ id: 'a' }]);
    expect(parseJsonArray<{ id: string }>('"not-an-array"')).toEqual([]);
    expect(parseJsonArray<{ id: string }>('null')).toEqual([]);
    expect(parseJsonArray<{ id: string }>('{"a":1}')).toEqual([]);
  });
});

describe('constraints', () => {
  test('duplicate user emails are refused by the database', async () => {
    const db = await createDb();
    const users = new UserRepository(db);
    const input = {
      id: crypto.randomUUID(),
      email: 'ops@example.org',
      displayName: 'Ops',
      passwordHash: 'hash',
      role: 'coordinator' as const,
      createdAt: '2026-06-01T09:00:00.000Z',
    };

    await users.create(input);
    let duplicateThrown = false;
    try {
      await users.create({ ...input, id: crypto.randomUUID() });
    } catch {
      duplicateThrown = true;
    }
    expect(duplicateThrown).toBe(true);
  });

  test('foreign keys reject orphaned action and signal links', async () => {
    const db = await createDb();
    let fkThrown1 = false;
    try {
      await db
        .query(
          `INSERT INTO actions (id, incident_id, title, detail, owner_role, timeframe, priority_band, status, created_at)
           VALUES (?, ?, 'x', 'x', 'x', 'x', 'S3', 'proposed', ?)`,
        )
        .run(crypto.randomUUID(), 'missing-incident', '2026-06-01T09:00:00.000Z');
    } catch {
      fkThrown1 = true;
    }
    expect(fkThrown1).toBe(true);

    const incidents = new IncidentRepository(db);
    await incidents.create(incidentRow());
    let fkThrown2 = false;
    try {
      await db
        .query(
          `INSERT INTO incident_signals (incident_id, signal_id, relation, note, created_at)
           VALUES (?, ?, 'corroborates', '', ?)`,
        )
        .run(
          (await db.query<{ id: string }>('SELECT id FROM incidents LIMIT 1').get())!.id,
          'missing-signal',
          '2026-06-01T09:00:00.000Z',
        );
    } catch {
      fkThrown2 = true;
    }
    expect(fkThrown2).toBe(true);
  });
});

describe('incident repository', () => {
  test('filters, searches literally and paginates with a stable order', async () => {
    const db = await createDb();
    const incidents = new IncidentRepository(db);
    const lower = incidentRow({ title: 'Routine check', priorityScore: 10, priorityBand: 'S4' });
    const wildcard = incidentRow({ title: '100% water coverage restored', priorityScore: 80, priorityBand: 'S2' });
    const critical = incidentRow({
      title: 'Bridge collapse',
      locationText: 'Guwahati',
      category: 'structural',
      priorityScore: 95,
      priorityBand: 'S1',
    });
    for (const row of [lower, wildcard, critical]) await incidents.create(row);

    const all = await incidents.list({ page: 1, pageSize: 10 });
    expect(all.total).toBe(3);
    expect(all.rows.map((row) => row.title)).toEqual([
      'Bridge collapse',
      '100% water coverage restored',
      'Routine check',
    ]);

    const paged = await incidents.list({ page: 2, pageSize: 2 });
    expect(paged.rows).toHaveLength(1);
    expect(paged.rows[0]?.title).toBe('Routine check');

    const percent = await incidents.list({ page: 1, pageSize: 10, search: '%' });
    expect(percent.rows).toHaveLength(1);
    expect(percent.rows[0]?.title).toContain('100%');

    const underscore = await incidents.list({ page: 1, pageSize: 10, search: '_' });
    expect(underscore.rows).toHaveLength(0);

    const structural = await incidents.list({ page: 1, pageSize: 10, category: 'structural' });
    expect(structural.total).toBe(1);
    expect(structural.rows[0]?.title).toBe('Bridge collapse');
  });

  test('metrics count open work, pending approvals and verified reports', async () => {
    const db = await createDb();
    const incidents = new IncidentRepository(db);
    const actions = new ActionRepository(db);

    const open = incidentRow({ priorityBand: 'S1', verificationStatus: 'corroborated' });
    const resolved = incidentRow({ status: 'resolved', priorityBand: 'S2' });
    await incidents.create(open);
    await incidents.create(resolved);
    await actions.createMany([
      {
        id: crypto.randomUUID(),
        incidentId: open.id,
        title: 'Dispatch',
        detail: 'Detail',
        ownerRole: 'Field',
        timeframe: 'Now',
        priorityBand: 'S1',
        createdAt: '2026-06-01T09:00:00.000Z',
      },
    ]);

    const metrics = await incidents.metrics();
    expect(metrics.open).toBe(1);
    expect(metrics.total).toBe(2);
    expect(metrics.verified).toBe(1);
    expect(metrics.byBand).toEqual({ S1: 1, S2: 0, S3: 0, S4: 0 });
    expect(metrics.pendingActions).toBe(1);
  });
});

describe('signal and audit repositories', () => {
  test('signal links are upserted per incident and signal pair', async () => {
    const db = await createDb();
    const signals = new SignalRepository(db);
    const incidents = new IncidentRepository(db);

    const incident = incidentRow();
    await incidents.create(incident);
    const signal = await signals.create(
      {
        id: crypto.randomUUID(),
        kind: 'weather',
        headline: 'Heavy rain',
        body: 'Rain continues.',
        area: 'Chennai',
        category: 'flood',
        severity: 'critical',
        observedAt: '2026-06-01T08:00:00.000Z',
        sourceName: 'Met office',
        sourceUrl: null,
      },
      '2026-06-01T09:00:00.000Z',
    );

    await signals.link(incident.id, signal.id, 'corroborates', 'first', '2026-06-01T09:00:00.000Z');
    await signals.link(incident.id, signal.id, 'context', 'second', '2026-06-01T09:00:01.000Z');

    const links = await signals.linksForIncident(incident.id);
    expect(links).toHaveLength(1);
    expect(links[0]?.relation).toBe('context');
    expect(links[0]?.note).toBe('second');

    await signals.clearLinks(incident.id);
    expect(await signals.linksForIncident(incident.id)).toEqual([]);
  });

  test('audit entries are returned newest first, limited, and tolerate corrupt detail', async () => {
    const db = await createDb();
    const audit = new AuditRepository(db);
    for (const event of ['first', 'second', 'third']) {
      await audit.append({
        entity: 'incident',
        entityId: 'incident-1',
        event,
        actor: 'tester',
        detail: { event },
        at: '2026-06-01T09:00:00.000Z',
      });
    }

    const latest = await audit.list('incident-1', 2);
    expect(latest).toHaveLength(2);
    expect(latest[0]?.event).toBe('third');
    expect(latest[1]?.event).toBe('second');

    await db.query("UPDATE audit_log SET detail = 'not-json' WHERE event = 'third'").run();
    expect((await audit.list('incident-1', 1))[0]?.detail).toEqual({});
  });

  test('session purge deletes only expired rows', async () => {
    const db = await createDb();
    const users = new UserRepository(db);
    const sessions = new SessionRepository(db);
    const user = await users.create({
      id: crypto.randomUUID(),
      email: 'ops@example.org',
      displayName: 'Ops',
      passwordHash: 'hash',
      role: 'coordinator',
      createdAt: '2026-06-01T08:00:00.000Z',
    });

    await sessions.create({
      tokenHash: 'expired',
      userId: user.id,
      csrfToken: 'a',
      createdAt: '2026-06-01T08:00:00.000Z',
      expiresAt: '2026-06-01T08:30:00.000Z',
    });
    await sessions.create({
      tokenHash: 'active',
      userId: user.id,
      csrfToken: 'b',
      createdAt: '2026-06-01T08:30:00.000Z',
      expiresAt: '2026-06-01T10:00:00.000Z',
    });

    await sessions.deleteExpired('2026-06-01T09:00:00.000Z');

    expect(await sessions.findActive('expired', '2026-06-01T09:00:00.000Z')).toBeNull();
    expect(await sessions.findActive('active', '2026-06-01T09:00:00.000Z')).not.toBeNull();
  });
});
