import { AUDIT_EVENTS } from '../../../shared/audit-events';
import type { IncidentStatus } from '../../../shared/constants';
import type { ActionRecord, IncidentSummary } from '../../../shared/schemas';
import { conflict, notFound } from '../../errors';
import { toIncidentSummary } from '../incident-mapper';
import { buildDispatchPayload } from '../dispatch';
import type { IncidentReader } from './reads';
import { recordStatusChange } from './status';
import type { IncidentServiceDeps } from './types';

/** Action lifecycle: the human decision, completion, and the outbound hand-off. */
export class IncidentActions {
  constructor(
    private readonly deps: IncidentServiceDeps,
    private readonly reader: IncidentReader,
  ) {}

  async updateStatus(id: string, status: IncidentStatus, actor: string): Promise<IncidentSummary> {
    const row = await this.reader.requireIncident(id);
    if (row.status === status) throw conflict(`Incident is already ${status}`);

    const at = this.deps.now().toISOString();
    await recordStatusChange(this.deps, row, status, actor, at);

    const actions = await this.deps.actions.listByIncidentIds([id]);
    return toIncidentSummary({ ...row, status, updated_at: at }, actions.get(id) ?? []);
  }

  async decideAction(
    incidentId: string,
    actionId: string,
    decision: 'approved' | 'blocked',
    note: string,
    actor: string,
  ): Promise<ActionRecord> {
    const incident = await this.reader.requireIncident(incidentId);
    const action = await this.requireAction(incidentId, actionId);

    const at = this.deps.now().toISOString();
    const changed = await this.deps.actions.decide(actionId, decision, actor, note, at);
    if (!changed) throw conflict('This action has already been decided');

    if (decision === 'approved' && (incident.status === 'new' || incident.status === 'acknowledged')) {
      await recordStatusChange(this.deps, incident, 'dispatched', actor, at, 'first action approved');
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
        incident: await this.reader.hydrate(incident),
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
        detail: { actionId, deliveryId: payload.deliveryId, status: delivery.status, error: delivery.error },
      });
    }

    const decided = await this.deps.actions.findById(actionId);
    if (!decided) throw new Error('Action disappeared after its decision was recorded');
    return decided;
  }

  async completeAction(incidentId: string, actionId: string, actor: string): Promise<ActionRecord> {
    await this.reader.requireIncident(incidentId);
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

  /**
   * Resolves an action only within the requested incident: an action id from
   * another incident is indistinguishable from a missing one.
   */
  private async requireAction(incidentId: string, actionId: string): Promise<ActionRecord> {
    const action = await this.deps.actions.findById(actionId);
    if (!action || action.incidentId !== incidentId) throw notFound('Action');
    return action;
  }
}
