import { AUDIT_EVENTS } from '../../shared/audit-events';
import type { IncidentStatus, VerificationStatus } from '../../shared/constants';
import type { PriorityResult } from '../../shared/priority';
import type {
  ActionRecord,
  AssessmentCheck,
  AuditEntry,
  IncidentDetail,
  IncidentPage,
  IncidentQuery,
  IncidentSummary,
  MetricsResponse,
} from '../../shared/schemas';
import type { ActionRepository } from '../db/actions.repository';
import type { AuditRepository } from '../db/audit.repository';
import type { IncidentRepository, IncidentRow } from '../db/incidents.repository';
import { parseJsonColumn } from '../db/json';
import type { SignalRepository } from '../db/signals.repository';
import { conflict, notFound } from '../errors';
import { buildDispatchPayload, type Dispatcher } from './dispatch';
import { toExtraction, toIncidentDetail, toIncidentSummary } from './incident-mapper';
import { priorityFor } from './priority';
import { assessReport } from './verification';
import type { WeatherChecker } from './weather';

export interface IncidentServiceDeps {
  incidents: IncidentRepository;
  actions: ActionRepository;
  signals: SignalRepository;
  audit: AuditRepository;
  weather: WeatherChecker;
  weatherEnabled: boolean;
  geminiConfigured: boolean;
  dispatcher: Dispatcher;
  now: () => Date;
}

/**
 * Operator-facing incident operations: reads, verification, action decisions,
 * audit history and metrics.
 *
 * The service is written in terms of three internal primitives — resolve an
 * incident/action, record a status transition, persist a re-assessment — so
 * every operation shares one authorization check, one priority derivation and
 * one audit shape. A caller cannot reach a write path that skips them.
 */
export class IncidentService {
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

  async updateStatus(id: string, status: IncidentStatus, actor: string): Promise<IncidentSummary> {
    const row = await this.requireIncident(id);
    if (row.status === status) throw conflict(`Incident is already ${status}`);

    const at = this.deps.now().toISOString();
    await this.changeStatus(row, status, actor, at);

    const actions = await this.deps.actions.listByIncidentIds([id]);
    return toIncidentSummary({ ...row, status, updated_at: at }, actions.get(id) ?? []);
  }

  async markVerified(id: string, verified: boolean, note: string, actor: string): Promise<IncidentDetail> {
    const row = await this.requireIncident(id);

    const at = this.deps.now().toISOString();
    const status: VerificationStatus = verified ? 'operator_verified' : 'unverified';
    const priority = await this.saveAssessment(
      row,
      {
        verificationStatus: status,
        confidence: verified ? Math.max(row.confidence, 0.9) : row.confidence,
        checks: parseJsonColumn<AssessmentCheck[]>(row.checks, []),
      },
      at,
    );

    if (verified && row.status === 'new') await this.changeStatus(row, 'acknowledged', actor, at, 'verification');

    await this.deps.audit.append({
      entity: 'incident',
      entityId: id,
      event: verified ? AUDIT_EVENTS.verificationConfirmed : AUDIT_EVENTS.verificationReopened,
      actor,
      at,
      detail: { note, previous: row.verification_status, newPriorityBand: priority.band },
    });

    return this.hydrate(await this.requireIncident(id));
  }

  async reanalyse(id: string, actor: string): Promise<IncidentDetail> {
    const row = await this.requireIncident(id);

    const at = this.deps.now();
    const atIso = at.toISOString();
    // The service deps already carry every collaborator the assessment needs.
    const assessment = await assessReport({ extraction: toExtraction(row), receivedAt: at }, this.deps);

    const operatorVerified = row.verification_status === 'operator_verified';
    const status: VerificationStatus = operatorVerified ? 'operator_verified' : assessment.verificationStatus;

    await this.saveAssessment(
      row,
      {
        verificationStatus: status,
        confidence: Math.max(assessment.confidence, operatorVerified ? 0.9 : 0),
        checks: assessment.checks,
      },
      atIso,
    );

    await this.deps.signals.clearLinks(id);
    for (const link of assessment.signalLinks) {
      await this.deps.signals.link(id, link.signalId, link.relation, link.note, atIso);
    }

    await this.deps.audit.append({
      entity: 'incident',
      entityId: id,
      event: AUDIT_EVENTS.verificationRerun,
      actor,
      at: atIso,
      detail: {
        previousStatus: row.verification_status,
        verificationStatus: status,
        confidence: assessment.confidence,
        checks: assessment.checks.map((check) => ({ id: check.id, outcome: check.outcome })),
      },
    });

    return this.hydrate(await this.requireIncident(id));
  }

  async decideAction(
    incidentId: string,
    actionId: string,
    decision: 'approved' | 'blocked',
    note: string,
    actor: string,
  ): Promise<ActionRecord> {
    const incident = await this.requireIncident(incidentId);
    const action = await this.requireAction(incidentId, actionId);

    const at = this.deps.now().toISOString();
    const changed = await this.deps.actions.decide(actionId, decision, actor, note, at);
    if (!changed) throw conflict('This action has already been decided');

    if (decision === 'approved' && (incident.status === 'new' || incident.status === 'acknowledged')) {
      await this.changeStatus(incident, 'dispatched', actor, at, 'first action approved');
    }

    await this.deps.audit.append({
      entity: 'incident',
      entityId: incidentId,
      event: decision === 'approved' ? AUDIT_EVENTS.actionApproved : AUDIT_EVENTS.actionBlocked,
      actor,
      at,
      detail: { actionId, title: action.title, note },
    });

    if (decision === 'approved' && this.deps.dispatcher.enabled) {
      const payload = buildDispatchPayload({
        incident: await this.hydrate(incident),
        action,
        actor,
        at,
      });
      const delivery = await this.deps.dispatcher.send(payload);
      await this.deps.audit.append({
        entity: 'incident',
        entityId: incidentId,
        event: delivery.ok ? AUDIT_EVENTS.dispatchSent : AUDIT_EVENTS.dispatchFailed,
        actor: 'system:dispatch',
        at,
        detail: { actionId, status: delivery.status, error: delivery.error },
      });
    }

    const decided = await this.deps.actions.findById(actionId);
    if (!decided) throw new Error('Action disappeared after its decision was recorded');
    return decided;
  }

  async completeAction(incidentId: string, actionId: string, actor: string): Promise<ActionRecord> {
    await this.requireIncident(incidentId);
    const action = await this.requireAction(incidentId, actionId);

    const at = this.deps.now().toISOString();
    const changed = await this.deps.actions.complete(actionId, at);
    if (!changed) throw conflict('Only an approved action can be completed');

    await this.deps.audit.append({
      entity: 'incident',
      entityId: incidentId,
      event: AUDIT_EVENTS.actionCompleted,
      actor,
      at,
      detail: { actionId, title: action.title },
    });

    const completed = await this.deps.actions.findById(actionId);
    if (!completed) throw new Error('Action disappeared after it was completed');
    return completed;
  }

  async auditTrail(id: string, limit: number): Promise<AuditEntry[]> {
    await this.requireIncident(id);
    return this.deps.audit.list(id, limit);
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
  private async requireIncident(id: string): Promise<IncidentRow> {
    const row = await this.deps.incidents.findById(id);
    if (!row) throw notFound('Incident');
    return row;
  }

  /**
   * Resolves an action only within the requested incident: an action id from
   * another incident is indistinguishable from a missing one.
   */
  private async requireAction(incidentId: string, actionId: string): Promise<ActionRecord> {
    const action = await this.deps.actions.findById(actionId);
    if (!action || action.incidentId !== incidentId) throw notFound('Action');
    return action;
  }

  /** Persists one status transition and its audit entry together. */
  private async changeStatus(
    row: IncidentRow,
    status: IncidentStatus,
    actor: string,
    at: string,
    reason?: string,
  ): Promise<void> {
    await this.deps.incidents.updateStatus(row.id, status, at);
    await this.deps.audit.append({
      entity: 'incident',
      entityId: row.id,
      event: AUDIT_EVENTS.statusChanged,
      actor,
      at,
      detail: { from: row.status, to: status, ...(reason ? { reason } : {}) },
    });
  }

  /**
   * Recomputes the deterministic priority for a new verification state and
   * writes the whole assessment in one update. Every assessment write goes
   * through here, so the score can never disagree with the stored status.
   */
  private async saveAssessment(
    row: IncidentRow,
    changes: { verificationStatus: VerificationStatus; confidence: number; checks: AssessmentCheck[] },
    at: string,
  ): Promise<PriorityResult> {
    const priority = priorityFor(toExtraction(row), changes.verificationStatus);
    await this.deps.incidents.updateAssessment(
      row.id,
      {
        verificationStatus: changes.verificationStatus,
        confidence: changes.confidence,
        checks: changes.checks,
        priorityScore: priority.score,
        priorityBand: priority.band,
        priorityFactors: priority.factors,
      },
      at,
    );
    return priority;
  }

  private async hydrate(row: IncidentRow): Promise<IncidentDetail> {
    const id = row.id;
    const [actions, links] = await Promise.all([
      this.deps.actions.listByIncidentIds([id]),
      this.deps.signals.linksForIncident(id),
    ]);
    return toIncidentDetail(row, actions.get(id) ?? [], links);
  }
}
