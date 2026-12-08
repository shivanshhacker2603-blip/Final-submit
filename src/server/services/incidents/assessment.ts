import type { PriorityResult } from '../../../shared/priority';
import type { VerificationStatus } from '../../../shared/constants';
import type { AssessmentCheck } from '../../../shared/schemas';
import type { IncidentRow } from '../../db/incidents.repository';
import { toExtraction } from '../incident-mapper';
import { priorityFor } from '../priority';
import type { IncidentServiceDeps } from './types';

/**
 * Recomputes the deterministic priority for a new verification state and writes
 * the whole assessment in one update. Every assessment write goes through here,
 * so the stored score can never disagree with the stored status.
 */
export async function saveAssessment(
  deps: Pick<IncidentServiceDeps, 'incidents'>,
  row: IncidentRow,
  changes: { verificationStatus: VerificationStatus; confidence: number; checks: AssessmentCheck[] },
  at: string,
): Promise<PriorityResult> {
  const priority = priorityFor(toExtraction(row), changes.verificationStatus);
  await deps.incidents.updateAssessment(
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
