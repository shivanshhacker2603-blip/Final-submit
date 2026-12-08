import { afterEach, describe, expect, test } from 'bun:test';
import { createServerContext } from '../src/server/app';
import { createContainer } from '../src/server/container';
import { AuditRepository } from '../src/server/db/audit.repository';
import type { Db, SqlStatement } from '../src/server/db/client';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { intakeReport } from '../src/server/services/intake';
import { expectRejects, FIXED_NOW, request, testConfig } from './helpers';

/**
 * Integrity guarantees that need the real persistence layer.
 *
 * These tests do not mock the chain: they run the production repositories and
 * `verifyChain()` against an in-memory database, and they inject a failure only
 * at the `Db.batch` boundary to prove the batch rolls back.
 */

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const offline = (() =>
  Promise.resolve(new Response('{"error":"network disabled in tests"}', { status: 503 }))) as unknown as typeof fetch;

async function openContext(overrides: Partial<ReturnType<typeof testConfig>> = {}) {
  const db = openSqliteDatabase(':memory:');
  cleanups.push(() => db.close());
  const context = await createServerContext({
    config: testConfig(overrides),
    db,
    now: () => FIXED_NOW,
    fetchImpl: offline,
  });
  return { db, context };
}

function flood(index: number): string {
  return `Concurrent flood report ${index}: water is rising near Adyar bridge in Chennai and one person needs a boat.`;
}

describe('audit chain integrity under concurrency', () => {
  test('concurrent intakes commit a single verifiable chain with no lost entries', async () => {
    const { db, context } = await openContext();
    const reports = 12;

    const responses = await Promise.all(
      Array.from({ length: reports }, (_, index) =>
        request(context, '/api/incidents', {
          body: { text: flood(index), sourceType: 'text', language: 'en' },
        }),
      ),
    );

    expect(responses.every((response) => response.status === 201)).toBe(true);

    const chain = await new AuditRepository(db).verifyChain();
    expect(chain.ok).toBe(true);
    expect(chain.legacy).toBe(0);
    // Four trail entries per report: received, extracted, assessed, proposed.
    expect(chain.checked).toBe(reports * 4);
  });

  test('concurrent direct appendMany calls retry instead of forking the chain', async () => {
    const { db } = await openContext();
    const audit = new AuditRepository(db);
    const appends = 16;

    await Promise.all(
      Array.from({ length: appends }, (_, index) =>
        audit.append({
          entity: 'test',
          entityId: 'race',
          event: `race.${index}`,
          actor: 'tester',
          at: FIXED_NOW.toISOString(),
        }),
      ),
    );

    const count = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM audit_log').get())?.count;
    expect(count).toBe(appends);

    const chain = await audit.verifyChain();
    expect(chain.ok).toBe(true);
    expect(chain.checked).toBe(appends);
  });
});

describe('intake transactionality', () => {
  test('a failed audit write rolls the whole report back', async () => {
    const { db } = await openContext();
    const failing: Db = {
      query: (sql) => db.query(sql),
      batch: async (statements: SqlStatement[]) => {
        if (statements.some((statement) => statement.sql.includes('INSERT INTO audit_log'))) {
          throw new Error('simulated audit write failure');
        }
        await db.batch(statements);
      },
      close: () => db.close(),
    };
    const services = createContainer({ config: testConfig(), db: failing, now: () => FIXED_NOW });

    await expectRejects(
      intakeReport({ text: flood(99), sourceType: 'text', voiceUsed: false, language: 'en' }, services.intake),
      /simulated audit write failure/,
    );

    const incidents = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM incidents').get())?.count;
    const actions = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM actions').get())?.count;
    const audit = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM audit_log').get())?.count;
    expect(incidents).toBe(0);
    expect(actions).toBe(0);
    expect(audit).toBe(0);
  });

  test('a successful report and its audit trail commit together', async () => {
    const { db, context } = await openContext();
    const response = await request(context, '/api/incidents', {
      body: { text: flood(1), sourceType: 'text', language: 'en' },
    });
    expect(response.status).toBe(201);

    const incidents = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM incidents').get())?.count;
    const audit = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM audit_log').get())?.count;
    expect(incidents).toBe(1);
    expect(audit).toBe(4);
  });
});
