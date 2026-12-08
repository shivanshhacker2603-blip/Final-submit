import type { Db } from './client';
import { parseJsonColumn } from './json';
import type { AuditEntry, AuditIntegrityReport } from '../../shared/schemas';

interface AuditRow {
  id: string;
  entity: string;
  entity_id: string;
  event: string;
  actor: string;
  detail: string;
  prev_hash: string | null;
  hash: string | null;
  created_at: string;
}

export interface AuditAppendInput {
  entity: string;
  entityId: string;
  event: string;
  actor: string;
  detail?: Record<string, unknown>;
  at: string;
}

/** Rows per statement, kept well below D1's bound-parameter ceiling (9 columns). */
const AUDIT_ROWS_PER_INSERT = 12;

/**
 * Hash-chained, append-only audit log.
 *
 * Each entry commits to the previous entry's hash, so editing or removing a
 * historical row breaks every later hash and is detected by `verifyChain`. The
 * chain is what turns "append-only by convention" into evidence an auditor can
 * check. Rows written before chaining existed have no hash and are reported as
 * `legacy` rather than being silently treated as verified.
 */
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

interface ChainInput {
  prevHash: string;
  id: string;
  entity: string;
  entityId: string;
  event: string;
  actor: string;
  detailJson: string;
  at: string;
}

/** The exact bytes a hash commits to; the stored JSON string is reused verbatim. */
function canonical(input: ChainInput): string {
  return [
    input.prevHash,
    input.id,
    input.entity,
    input.entityId,
    input.event,
    input.actor,
    input.detailJson,
    input.at,
  ].join('\n');
}

interface ChainedRow {
  id: string;
  entity: string;
  entityId: string;
  event: string;
  actor: string;
  detailJson: string;
  prevHash: string;
  hash: string;
  at: string;
}

export class AuditRepository {
  constructor(private readonly db: Db) {}

  async append(input: AuditAppendInput): Promise<void> {
    await this.appendMany([input]);
  }

  /**
   * Writes a whole intake's audit entries in one (or a few) multi-row insert(s).
   * The chain is computed first, in order, then persisted in batches; rowid order
   * still matches event order, so `list` keeps its newest-first guarantee.
   */
  async appendMany(inputs: AuditAppendInput[]): Promise<void> {
    if (inputs.length === 0) return;

    const last = await this.db
      .query<{ hash: string | null }>('SELECT hash FROM audit_log ORDER BY rowid DESC LIMIT 1')
      .get();
    let prevHash = last?.hash ?? '';

    const rows: ChainedRow[] = [];
    for (const input of inputs) {
      const id = crypto.randomUUID();
      const detailJson = JSON.stringify(input.detail ?? {});
      const hash = await sha256Hex(
        canonical({
          prevHash,
          id,
          entity: input.entity,
          entityId: input.entityId,
          event: input.event,
          actor: input.actor,
          detailJson,
          at: input.at,
        }),
      );
      rows.push({
        id,
        entity: input.entity,
        entityId: input.entityId,
        event: input.event,
        actor: input.actor,
        detailJson,
        prevHash,
        hash,
        at: input.at,
      });
      prevHash = hash;
    }

    for (let start = 0; start < rows.length; start += AUDIT_ROWS_PER_INSERT) {
      const batch = rows.slice(start, start + AUDIT_ROWS_PER_INSERT);
      const values = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
      const params: unknown[] = [];
      for (const row of batch) {
        params.push(
          row.id,
          row.entity,
          row.entityId,
          row.event,
          row.actor,
          row.detailJson,
          row.prevHash,
          row.hash,
          row.at,
        );
      }
      await this.db
        .query(
          `INSERT INTO audit_log (id, entity, entity_id, event, actor, detail, prev_hash, hash, created_at)
           VALUES ${values}`,
        )
        .run(...params);
    }
  }

  async list(entityId: string, limit: number): Promise<AuditEntry[]> {
    const rows = await this.db
      .query<AuditRow>(`SELECT * FROM audit_log WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(entityId, limit);
    return rows.map((row) => ({
      id: row.id,
      entity: row.entity,
      entityId: row.entity_id,
      event: row.event,
      actor: row.actor,
      detail: safeParseObject(row.detail),
      createdAt: row.created_at,
    }));
  }

  /** Recomputes the whole chain in rowid order and reports the first break. */
  async verifyChain(): Promise<AuditIntegrityReport> {
    const rows = await this.db
      .query<AuditRow>(
        `SELECT id, entity, entity_id, event, actor, detail, prev_hash, hash, created_at
           FROM audit_log ORDER BY rowid ASC`,
      )
      .all();

    let legacy = 0;
    let checked = 0;
    let expectedPrev = '';
    for (const row of rows) {
      if (row.hash === null || row.prev_hash === null) {
        // Pre-chaining history: it cannot be verified, and pretending otherwise
        // would make the report meaningless.
        legacy += 1;
        expectedPrev = '';
        continue;
      }
      const recomputed = await sha256Hex(
        canonical({
          prevHash: row.prev_hash,
          id: row.id,
          entity: row.entity,
          entityId: row.entity_id,
          event: row.event,
          actor: row.actor,
          detailJson: row.detail,
          at: row.created_at,
        }),
      );
      if (row.prev_hash !== expectedPrev || recomputed !== row.hash) {
        return { ok: false, checked, legacy, brokenAt: row.id };
      }
      expectedPrev = row.hash;
      checked += 1;
    }
    return { ok: true, checked, legacy, brokenAt: null };
  }
}

function safeParseObject(value: string): Record<string, unknown> {
  const parsed = parseJsonColumn<unknown>(value, {});
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}
