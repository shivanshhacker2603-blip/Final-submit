import { AUDIT_EVENTS } from '../../../shared/audit-events';
import type { IncidentStatus } from '../../../shared/constants';
import type { IncidentRow } from '../../db/incidents.repository';
import type { IncidentServiceDeps } from './types';

/** Persists one status transition and its audit entry together. */
export async function recordStatusChange(
  deps: Pick<IncidentServiceDeps, 'incidents' | 'audit'>,
  row: IncidentRow,
  status: IncidentStatus,
  actor: string,
  at: string,
  reason?: string,
): Promise<void> {
  await deps.incidents.updateStatus(row.id, status, at);
  await deps.audit.append({
    entity: 'incident',
    entityId: row.id,
    event: AUDIT_EVENTS.statusChanged,
    actor,
    at,
    detail: { from: row.status, to: status, ...(reason ? { reason } : {}) },
  });
}
