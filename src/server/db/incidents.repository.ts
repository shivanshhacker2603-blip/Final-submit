import type { Db, SqlStatement } from './client';
import type { FieldEncryption } from '../security/encryption';
import type {
  Category,
  IncidentStatus,
  PriorityBand,
  Severity,
  VerificationStatus,
  ExtractionEngine,
  IntakeSource,
} from '../../shared/constants';

export interface IncidentRow {
  id: string;
  created_at: string;
  updated_at: string;
  status: IncidentStatus;
  category: Category;
  severity: Severity;
  title: string;
  summary: string;
  location_text: string;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  people_affected: number | null;
  life_threat: number;
  vulnerable_groups: string;
  needs: string;
  hazards: string;
  missing_info: string;
  priority_score: number;
  priority_band: PriorityBand;
  priority_factors: string;
  verification_status: VerificationStatus;
  confidence: number;
  checks: string;
  engine: ExtractionEngine;
  engine_note: string | null;
  source_type: IntakeSource;
  language: string;
  raw_text: string;
  redacted_text: string;
  voice_used: number;
  photo_thumb: string | null;
  photo_thumb_mime: string | null;
  photo_retained_at: string | null;
}

export interface NewIncidentRow {
  id: string;
  createdAt: string;
  status: IncidentStatus;
  category: Category;
  severity: Severity;
  title: string;
  summary: string;
  locationText: string;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  peopleAffected: number | null;
  lifeThreat: boolean;
  vulnerableGroups: string[];
  needs: string[];
  hazards: string[];
  missingInfo: string[];
  priorityScore: number;
  priorityBand: PriorityBand;
  priorityFactors: unknown;
  verificationStatus: VerificationStatus;
  confidence: number;
  checks: unknown;
  engine: ExtractionEngine;
  engineNote: string | null;
  sourceType: IntakeSource;
  language: string;
  rawText: string;
  redactedText: string;
  /** Dictation contributed text at some point, even if it was edited after. */
  voiceUsed: boolean;
  /** Bounded preview retained for verification; the full photo is not stored. */
  photoThumb?: string | null;
  photoThumbMime?: string | null;
  photoRetainedAt?: string | null;
}

export interface IncidentListFilter {
  status?: IncidentStatus;
  band?: PriorityBand;
  category?: Category;
  search?: string;
  page: number;
  pageSize: number;
}

const COLUMNS = `
  id, created_at, updated_at, status, category, severity, title, summary, location_text, region,
  latitude, longitude, people_affected, life_threat, vulnerable_groups, needs, hazards, missing_info,
  priority_score, priority_band, priority_factors, verification_status, confidence, checks,
  engine, engine_note, source_type, language, raw_text, redacted_text, voice_used,
  photo_thumb, photo_thumb_mime, photo_retained_at
`;

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export class IncidentRepository {
  constructor(
    private readonly db: Db,
    private readonly encryption: FieldEncryption | null = null,
  ) {}

  /**
   * The row insert as a statement, so intake can commit it with its audit trail.
   * Raw report text is the sensitive at-rest field: it is encrypted when a key
   * is configured, while every queried/filtered column stays plaintext.
   */
  async insertStatement(input: NewIncidentRow): Promise<SqlStatement> {
    const rawText = this.encryption ? await this.encryption.encrypt(input.rawText) : input.rawText;
    return {
      sql: `INSERT INTO incidents (
           id, created_at, updated_at, status, category, severity, title, summary, location_text, region,
           latitude, longitude, people_affected, life_threat, vulnerable_groups, needs, hazards, missing_info,
           priority_score, priority_band, priority_factors, verification_status, confidence, checks,
           engine, engine_note, source_type, language, raw_text, redacted_text,
           voice_used, photo_thumb, photo_thumb_mime, photo_retained_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         )`,
      params: [
        input.id,
        input.createdAt,
        input.createdAt,
        input.status,
        input.category,
        input.severity,
        input.title,
        input.summary,
        input.locationText,
        input.region,
        input.latitude,
        input.longitude,
        input.peopleAffected,
        input.lifeThreat ? 1 : 0,
        JSON.stringify(input.vulnerableGroups),
        JSON.stringify(input.needs),
        JSON.stringify(input.hazards),
        JSON.stringify(input.missingInfo),
        input.priorityScore,
        input.priorityBand,
        JSON.stringify(input.priorityFactors),
        input.verificationStatus,
        input.confidence,
        JSON.stringify(input.checks),
        input.engine,
        input.engineNote,
        input.sourceType,
        input.language,
        rawText,
        input.redactedText,
        input.voiceUsed ? 1 : 0,
        input.photoThumb ?? null,
        input.photoThumbMime ?? null,
        input.photoRetainedAt ?? null,
      ],
    };
  }

  async create(input: NewIncidentRow): Promise<void> {
    await this.db.batch([await this.insertStatement(input)]);
  }

  async findById(id: string): Promise<IncidentRow | null> {
    const row = (await this.db.query<IncidentRow>(`SELECT ${COLUMNS} FROM incidents WHERE id = ?`).get(id)) ?? null;
    return row ? await this.decryptRow(row) : null;
  }

  /** Plaintext legacy rows are upgraded in place; encrypted values are skipped. */
  async encryptLegacyRawText(): Promise<number> {
    if (!this.encryption) return 0;
    const rows = await this.db.query<{ id: string; raw_text: string }>('SELECT id, raw_text FROM incidents').all();
    let updated = 0;
    for (const row of rows) {
      if (row.raw_text.startsWith('v1.')) continue;
      await this.db
        .query('UPDATE incidents SET raw_text = ? WHERE id = ?')
        .run(await this.encryption.encrypt(row.raw_text), row.id);
      updated += 1;
    }
    return updated;
  }

  private async decryptRow(row: IncidentRow): Promise<IncidentRow> {
    if (!this.encryption) return row;
    return { ...row, raw_text: await this.encryption.decrypt(row.raw_text) };
  }

  private buildWhere(filter: Omit<IncidentListFilter, 'page' | 'pageSize'>): {
    clause: string;
    params: (string | number)[];
  } {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (filter.status) {
      conditions.push('status = ?');
      params.push(filter.status);
    }
    if (filter.band) {
      conditions.push('priority_band = ?');
      params.push(filter.band);
    }
    if (filter.category) {
      conditions.push('category = ?');
      params.push(filter.category);
    }
    if (filter.search) {
      conditions.push("(title LIKE ? ESCAPE '\\' OR location_text LIKE ? ESCAPE '\\')");
      const pattern = `%${escapeLike(filter.search)}%`;
      params.push(pattern, pattern);
    }

    return {
      clause: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
      params,
    };
  }

  async list(filter: IncidentListFilter): Promise<{ rows: IncidentRow[]; total: number }> {
    const { clause, params } = this.buildWhere(filter);
    const total =
      (await this.db.query<{ total: number }>(`SELECT COUNT(*) AS total FROM incidents ${clause}`).get(...params))
        ?.total ?? 0;

    const rows = await this.db
      .query<IncidentRow>(
        `SELECT ${COLUMNS} FROM incidents ${clause}
         ORDER BY priority_score DESC, created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, filter.pageSize, (filter.page - 1) * filter.pageSize);

    return { rows, total };
  }

  async updateStatus(id: string, status: IncidentStatus, updatedAt: string): Promise<boolean> {
    const result = await this.db
      .query('UPDATE incidents SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, updatedAt, id);
    return result.changes > 0;
  }

  async updateAssessment(
    id: string,
    assessment: {
      verificationStatus: VerificationStatus;
      confidence: number;
      checks: unknown;
      priorityScore: number;
      priorityBand: PriorityBand;
      priorityFactors: unknown;
    },
    updatedAt: string,
  ): Promise<void> {
    await this.db
      .query(
        `UPDATE incidents
            SET verification_status = ?, confidence = ?, checks = ?,
                priority_score = ?, priority_band = ?, priority_factors = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        assessment.verificationStatus,
        assessment.confidence,
        JSON.stringify(assessment.checks),
        assessment.priorityScore,
        assessment.priorityBand,
        JSON.stringify(assessment.priorityFactors),
        updatedAt,
        id,
      );
  }

  /**
   * Retention enforcement: removes retained evidence older than the cutoff while
   * leaving the incident and its audit trail intact.
   */
  async purgePhotoEvidenceBefore(cutoffIso: string): Promise<number> {
    const result = await this.db
      .query(
        `UPDATE incidents
            SET photo_thumb = NULL, photo_thumb_mime = NULL, photo_retained_at = NULL
          WHERE photo_thumb IS NOT NULL AND photo_retained_at < ?`,
      )
      .run(cutoffIso);
    return result.changes;
  }

  async findRecentByCategory(category: Category, sinceIso: string): Promise<IncidentRow[]> {
    const rows = await this.db
      .query<IncidentRow>(
        `SELECT ${COLUMNS} FROM incidents
          WHERE category = ? AND created_at >= ? AND status != 'duplicate'
          ORDER BY created_at DESC LIMIT 25`,
      )
      .all(category, sinceIso);
    return await Promise.all(rows.map((row) => this.decryptRow(row)));
  }

  async metrics(): Promise<{
    open: number;
    byBand: Record<PriorityBand, number>;
    pendingActions: number;
    verified: number;
    total: number;
  }> {
    const [openRow, bandRows, pendingRow, totals] = await Promise.all([
      this.db
        .query<{ count: number }>(
          "SELECT COUNT(*) AS count FROM incidents WHERE status IN ('new','acknowledged','dispatched')",
        )
        .get(),
      this.db
        .query<{ priority_band: PriorityBand; count: number }>(
          "SELECT priority_band, COUNT(*) AS count FROM incidents WHERE status != 'resolved' GROUP BY priority_band",
        )
        .all(),
      this.db.query<{ count: number }>("SELECT COUNT(*) AS count FROM actions WHERE status = 'proposed'").get(),
      this.db
        .query<{ total: number; verified: number }>(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN verification_status IN ('corroborated','operator_verified') THEN 1 ELSE 0 END) AS verified
             FROM incidents`,
        )
        .get(),
    ]);

    const byBand: Record<PriorityBand, number> = { S1: 0, S2: 0, S3: 0, S4: 0 };
    for (const row of bandRows) byBand[row.priority_band] = row.count;

    return {
      open: openRow?.count ?? 0,
      byBand,
      pendingActions: pendingRow?.count ?? 0,
      verified: totals?.verified ?? 0,
      total: totals?.total ?? 0,
    };
  }
}
