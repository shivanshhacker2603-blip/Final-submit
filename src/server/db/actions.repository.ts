import type { Db, SqlStatement } from './client';
import type { ActionStatus, PriorityBand } from '../../shared/constants';
import type { ActionRecord } from '../../shared/schemas';

interface ActionRow {
  id: string;
  incident_id: string;
  title: string;
  detail: string;
  owner_role: string;
  timeframe: string;
  priority_band: PriorityBand;
  status: ActionStatus;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  completed_at: string | null;
}

export interface NewAction {
  id: string;
  incidentId: string;
  title: string;
  detail: string;
  ownerRole: string;
  timeframe: string;
  priorityBand: PriorityBand;
  createdAt: string;
}

const COLUMNS = `
  id, incident_id, title, detail, owner_role, timeframe, priority_band, status,
  created_at, decided_at, decided_by, decision_note, completed_at
`;

function toRecord(row: ActionRow): ActionRecord {
  return {
    id: row.id,
    incidentId: row.incident_id,
    title: row.title,
    detail: row.detail,
    ownerRole: row.owner_role,
    timeframe: row.timeframe,
    priorityBand: row.priority_band,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
    completedAt: row.completed_at,
  };
}

export class ActionRepository {
  constructor(private readonly db: Db) {}

  /** One multi-row insert per playbook instead of one round trip per action. */
  createManyStatements(actions: NewAction[]): SqlStatement[] {
    const statements: SqlStatement[] = [];
    // 8 bound parameters per row; stay under D1's per-statement ceiling.
    const rowsPerInsert = 11;
    for (let start = 0; start < actions.length; start += rowsPerInsert) {
      const batch = actions.slice(start, start + rowsPerInsert);
      const values = batch.map(() => "(?, ?, ?, ?, ?, ?, ?, 'proposed', ?)").join(', ');
      const params: unknown[] = [];
      for (const action of batch) {
        params.push(
          action.id,
          action.incidentId,
          action.title,
          action.detail,
          action.ownerRole,
          action.timeframe,
          action.priorityBand,
          action.createdAt,
        );
      }
      statements.push({
        sql: `INSERT INTO actions (id, incident_id, title, detail, owner_role, timeframe, priority_band, status, created_at)
              VALUES ${values}`,
        params,
      });
    }
    return statements;
  }

  async createMany(actions: NewAction[]): Promise<void> {
    await this.db.batch(this.createManyStatements(actions));
  }

  async listByIncidentIds(ids: string[]): Promise<Map<string, ActionRecord[]>> {
    const grouped = new Map<string, ActionRecord[]>();
    if (ids.length === 0) return grouped;

    const placeholders = ids.map(() => '?').join(', ');
    const rows = await this.db
      .query<ActionRow>(`SELECT ${COLUMNS} FROM actions WHERE incident_id IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...ids);

    for (const row of rows) {
      const bucket = grouped.get(row.incident_id) ?? [];
      bucket.push(toRecord(row));
      grouped.set(row.incident_id, bucket);
    }
    return grouped;
  }

  async findById(id: string): Promise<ActionRecord | null> {
    const row = await this.db.query<ActionRow>(`SELECT ${COLUMNS} FROM actions WHERE id = ?`).get(id);
    return row ? toRecord(row) : null;
  }

  async decide(
    id: string,
    decision: Extract<ActionStatus, 'approved' | 'blocked'>,
    actor: string,
    note: string,
    at: string,
  ): Promise<boolean> {
    const result = await this.db
      .query(
        `UPDATE actions
            SET status = ?, decided_at = ?, decided_by = ?, decision_note = ?
          WHERE id = ? AND status = 'proposed'`,
      )
      .run(decision, at, actor, note, id);
    return result.changes > 0;
  }

  async complete(id: string, at: string): Promise<boolean> {
    const result = await this.db
      .query(
        `UPDATE actions SET status = 'completed', completed_at = ?
          WHERE id = ? AND status = 'approved'`,
      )
      .run(at, id);
    return result.changes > 0;
  }
}
