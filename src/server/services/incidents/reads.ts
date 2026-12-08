import type { MetricsResponse, IncidentDetail, IncidentPage, IncidentQuery, AuditEntry } from '../../../shared/schemas';
import type { IncidentRow } from '../../db/incidents.repository';
import { notFound } from '../../errors';
import { toIncidentDetail, toIncidentSummary } from '../incident-mapper';
import type { IncidentServiceDeps } from './types';

/**
 * Read side of the incident service: queue, detail, audit history, metrics and
 * the retained preview. It owns the one authorization primitive every other
 * operation uses, so a missing incident is always the same 404.
 */
export class IncidentReader {
  constructor(private readonly deps: IncidentServiceDeps) {}

  async listIncidents(query: IncidentQuery): Promise<IncidentPage> {
    const { rows, total } = await this.deps.incidents.list(query);
    const actionsByIncident = await this.deps.actions.listByIncidentIds(rows.map((row) => row.id));
    const items = rows.map((row) => toIncidentSummary(row, actionsByIncident.get(row.id) ?? []));
    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    };
  }

  async getIncident(id: string): Promise<IncidentDetail> {
    return this.hydrate(await this.requireIncident(id));
  }

  async auditTrail(id: string, limit: number): Promise<AuditEntry[]> {
    await this.requireIncident(id);
    return this.deps.audit.list(id, limit);
  }

  /**
   * The retained preview, decoded on read rather than stored as a blob. It is
   * served only through an authenticated, incident-scoped route.
   */
  async photoEvidence(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    const row = await this.requireIncident(id);
    if (!row.photo_thumb || !row.photo_thumb_mime) return null;
    const binary = atob(row.photo_thumb);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes.byteLength > 0 ? { bytes, mimeType: row.photo_thumb_mime } : null;
  }

  async metrics(): Promise<MetricsResponse> {
    const since = new Date(this.deps.now().getTime() - 24 * 60 * 60 * 1000).toISOString();
    // Independent aggregates; one round trip instead of five sequential ones.
    const [incidentMetrics, activeSignals] = await Promise.all([
      this.deps.incidents.metrics(),
      this.deps.signals.count(since),
    ]);
    return {
      openIncidents: incidentMetrics.open,
      byBand: incidentMetrics.byBand,
      pendingActions: incidentMetrics.pendingActions,
      verifiedShare:
        incidentMetrics.total === 0 ? 0 : Math.round((incidentMetrics.verified / incidentMetrics.total) * 100) / 100,
      activeSignals,
      engine: { geminiConfigured: this.deps.geminiConfigured, weatherEnabled: this.deps.weatherEnabled },
    };
  }

  /** Resolves an incident or fails with the API's 404, so no operation re-implements it. */
  async requireIncident(id: string): Promise<IncidentRow> {
    const row = await this.deps.incidents.findById(id);
    if (!row) throw notFound('Incident');
    return row;
  }

  async hydrate(row: IncidentRow): Promise<IncidentDetail> {
    const id = row.id;
    const [actions, links] = await Promise.all([
      this.deps.actions.listByIncidentIds([id]),
      this.deps.signals.linksForIncident(id),
    ]);
    return toIncidentDetail(row, actions.get(id) ?? [], links);
  }
}
