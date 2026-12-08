import type { IncidentStatus } from '../../../shared/constants';
import type {
  ActionRecord,
  AuditEntry,
  IncidentDetail,
  IncidentPage,
  IncidentQuery,
  IncidentSummary,
  MetricsResponse,
} from '../../../shared/schemas';
import { IncidentActions } from './actions';
import { IncidentReader } from './reads';
import type { IncidentServiceDeps } from './types';
import { IncidentVerifier } from './verification';

export type { IncidentServiceDeps } from './types';

/**
 * Operator-facing incident facade.
 *
 * The service is composed from three cohesive collaborators — reads, action
 * lifecycle and verification — so each concern is readable on its own. The
 * public surface is unchanged: routes and tests still construct
 * `new IncidentService(deps)` and call the same methods.
 */
export class IncidentService {
  private readonly reader: IncidentReader;
  private readonly verifier: IncidentVerifier;
  private readonly actions: IncidentActions;

  constructor(deps: IncidentServiceDeps) {
    this.reader = new IncidentReader(deps);
    this.verifier = new IncidentVerifier(deps, this.reader);
    this.actions = new IncidentActions(deps, this.reader);
  }

  listIncidents(query: IncidentQuery): Promise<IncidentPage> {
    return this.reader.listIncidents(query);
  }

  getIncident(id: string): Promise<IncidentDetail> {
    return this.reader.getIncident(id);
  }

  auditTrail(id: string, limit: number): Promise<AuditEntry[]> {
    return this.reader.auditTrail(id, limit);
  }

  photoEvidence(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    return this.reader.photoEvidence(id);
  }

  metrics(): Promise<MetricsResponse> {
    return this.reader.metrics();
  }

  updateStatus(id: string, status: IncidentStatus, actor: string): Promise<IncidentSummary> {
    return this.actions.updateStatus(id, status, actor);
  }

  markVerified(id: string, verified: boolean, note: string, actor: string): Promise<IncidentDetail> {
    return this.verifier.markVerified(id, verified, note, actor);
  }

  reanalyse(id: string, actor: string): Promise<IncidentDetail> {
    return this.verifier.reanalyse(id, actor);
  }

  decideAction(
    incidentId: string,
    actionId: string,
    decision: 'approved' | 'blocked',
    note: string,
    actor: string,
  ): Promise<ActionRecord> {
    return this.actions.decideAction(incidentId, actionId, decision, note, actor);
  }

  completeAction(incidentId: string, actionId: string, actor: string): Promise<ActionRecord> {
    return this.actions.completeAction(incidentId, actionId, actor);
  }
}
