import { AUDIT_EVENTS } from '../../../shared/audit-events';
import type { VerificationStatus } from '../../../shared/constants';
import type { AssessmentCheck, IncidentDetail } from '../../../shared/schemas';
import { parseJsonColumn } from '../../db/json';
import { toExtraction } from '../incident-mapper';
import { assessReport } from '../verification';
import { saveAssessment } from './assessment';
import type { IncidentReader } from './reads';
import { recordStatusChange } from './status';
import type { IncidentServiceDeps } from './types';

/** Verification operations: an operator decision, and a full re-analysis. */
export class IncidentVerifier {
  constructor(
    private readonly deps: IncidentServiceDeps,
    private readonly reader: IncidentReader,
  ) {}

  async markVerified(id: string, verified: boolean, note: string, actor: string): Promise<IncidentDetail> {
    const row = await this.reader.requireIncident(id);

    const at = this.deps.now().toISOString();
    const status: VerificationStatus = verified ? 'operator_verified' : 'unverified';
    const priority = await saveAssessment(
      this.deps,
      row,
      {
        verificationStatus: status,
        confidence: verified ? Math.max(row.confidence, 0.9) : row.confidence,
        checks: parseJsonColumn<AssessmentCheck[]>(row.checks, []),
      },
      at,
    );

    if (verified && row.status === 'new') {
      await recordStatusChange(this.deps, row, 'acknowledged', actor, at, 'verification');
    }

    await this.deps.audit.append({
      entity: 'incident',
      entityId: id,
      event: verified ? AUDIT_EVENTS.verificationConfirmed : AUDIT_EVENTS.verificationReopened,
      actor,
      at,
      detail: { note, previous: row.verification_status, newPriorityBand: priority.band },
    });

    return this.reader.getIncident(id);
  }

  async reanalyse(id: string, actor: string): Promise<IncidentDetail> {
    const row = await this.reader.requireIncident(id);

    const at = this.deps.now();
    const atIso = at.toISOString();
    // The service deps already carry every collaborator the assessment needs.
    const assessment = await assessReport({ extraction: toExtraction(row), receivedAt: at }, this.deps);

    const operatorVerified = row.verification_status === 'operator_verified';
    const status: VerificationStatus = operatorVerified ? 'operator_verified' : assessment.verificationStatus;

    await saveAssessment(
      this.deps,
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

    return this.reader.getIncident(id);
  }
}
