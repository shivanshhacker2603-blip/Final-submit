import type { Db, SqlStatement } from './client';
import type { Category, Severity, SignalKind, SignalOrigin, SignalRelation } from '../../shared/constants';
import type { SignalLink, SignalRecord } from '../../shared/schemas';

interface SignalRow {
  id: string;
  kind: SignalKind;
  headline: string;
  body: string;
  area: string;
  category: Category | null;
  severity: Severity;
  observed_at: string;
  source_name: string;
  source_url: string | null;
  origin: SignalOrigin;
  created_at: string;
}

interface SignalLinkRow {
  signal_id: string;
  relation: SignalRelation;
  note: string;
  headline: string;
  kind: SignalKind;
  observed_at: string;
  source_name: string;
}

export interface NewSignal {
  id: string;
  kind: SignalKind;
  headline: string;
  body: string;
  area: string;
  category: Category | null;
  severity: Severity;
  observedAt: string;
  sourceName: string;
  sourceUrl: string | null;
  /** Defaults to `operator`: only the connector synchroniser marks a row independent. */
  origin?: SignalOrigin;
}

const COLUMNS = `
  id, kind, headline, body, area, category, severity, observed_at, source_name, source_url, origin, created_at
`;

function toRecord(row: SignalRow): SignalRecord {
  return {
    id: row.id,
    kind: row.kind,
    headline: row.headline,
    body: row.body,
    area: row.area,
    category: row.category,
    severity: row.severity,
    observedAt: row.observed_at,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    origin: row.origin,
    createdAt: row.created_at,
  };
}

export class SignalRepository {
  constructor(private readonly db: Db) {}

  async create(signal: NewSignal, createdAt: string): Promise<SignalRecord> {
    await this.db
      .query(
        `INSERT INTO signals (id, kind, headline, body, area, category, severity, observed_at, source_name, source_url, origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        signal.id,
        signal.kind,
        signal.headline,
        signal.body,
        signal.area,
        signal.category,
        signal.severity,
        signal.observedAt,
        signal.sourceName,
        signal.sourceUrl,
        signal.origin ?? 'operator',
        createdAt,
      );
    return { ...signal, origin: signal.origin ?? 'operator', createdAt };
  }

  async findById(id: string): Promise<SignalRecord | null> {
    const row = await this.db.query<SignalRow>(`SELECT ${COLUMNS} FROM signals WHERE id = ?`).get(id);
    return row ? toRecord(row) : null;
  }

  async listRecent(sinceIso: string, limit = 100): Promise<SignalRecord[]> {
    const rows = await this.db
      .query<SignalRow>(`SELECT ${COLUMNS} FROM signals WHERE observed_at >= ? ORDER BY observed_at DESC LIMIT ?`)
      .all(sinceIso, limit);
    return rows.map(toRecord);
  }

  async list(limit: number): Promise<SignalRecord[]> {
    const rows = await this.db
      .query<SignalRow>(`SELECT ${COLUMNS} FROM signals ORDER BY observed_at DESC LIMIT ?`)
      .all(limit);
    return rows.map(toRecord);
  }

  /** URLs already ingested, so a repeated feed poll is idempotent. */
  async existingSourceUrls(urls: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (urls.length === 0) return found;

    // Keep each statement well under D1's bound-parameter ceiling.
    for (let start = 0; start < urls.length; start += 80) {
      const chunk = urls.slice(start, start + 80);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = await this.db
        .query<{ source_url: string }>(`SELECT source_url FROM signals WHERE source_url IN (${placeholders})`)
        .all(...chunk);
      for (const row of rows) found.add(row.source_url);
    }
    return found;
  }

  async count(sinceIso: string): Promise<number> {
    return (
      (
        await this.db
          .query<{ count: number }>('SELECT COUNT(*) AS count FROM signals WHERE observed_at >= ?')
          .get(sinceIso)
      )?.count ?? 0
    );
  }

  linkStatement(
    incidentId: string,
    signalId: string,
    relation: SignalRelation,
    note: string,
    at: string,
  ): SqlStatement {
    return {
      sql: `INSERT OR REPLACE INTO incident_signals (incident_id, signal_id, relation, note, created_at)
            VALUES (?, ?, ?, ?, ?)`,
      params: [incidentId, signalId, relation, note, at],
    };
  }

  async link(incidentId: string, signalId: string, relation: SignalRelation, note: string, at: string): Promise<void> {
    await this.db.batch([this.linkStatement(incidentId, signalId, relation, note, at)]);
  }

  async linksForIncident(incidentId: string): Promise<SignalLink[]> {
    const rows = await this.db
      .query<SignalLinkRow>(
        `SELECT l.signal_id, l.relation, l.note, s.headline, s.kind, s.observed_at, s.source_name
           FROM incident_signals l
           JOIN signals s ON s.id = l.signal_id
          WHERE l.incident_id = ?
          ORDER BY s.observed_at DESC`,
      )
      .all(incidentId);
    return rows.map((row) => ({
      signalId: row.signal_id,
      relation: row.relation,
      note: row.note,
      headline: row.headline,
      kind: row.kind,
      observedAt: row.observed_at,
      sourceName: row.source_name,
    }));
  }

  async clearLinks(incidentId: string): Promise<void> {
    await this.db.query('DELETE FROM incident_signals WHERE incident_id = ?').run(incidentId);
  }
}
