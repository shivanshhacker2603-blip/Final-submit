import { AUDIT_EVENTS } from '../../shared/audit-events';
import type { IntakeSource } from '../../shared/constants';
import type { Extraction } from '../../shared/schemas';
import type { AuditAppendInput } from '../db/audit.repository';
import type { Assessment } from './verification';

export interface IntakeTrailInput {
  incidentId: string;
  actor: string;
  receivedAtIso: string;
  sourceType: IntakeSource;
  language: string;
  hasPhoto: boolean;
  voiceUsed: boolean;
  textLength: number;
  engine: string;
  engineNote: string | null;
  extraction: Extraction;
  assessment: Assessment;
  priority: { score: number; band: string };
  actionCount: number;
}

/**
 * The four facts every report must be able to prove later: it arrived, what the
 * extractor made of it, how it was assessed, and what was proposed. Built as one
 * batch so the caller can write the whole trail in a single insert.
 */
export function buildIntakeTrail(input: IntakeTrailInput): AuditAppendInput[] {
  const {
    incidentId,
    actor,
    receivedAtIso,
    sourceType,
    language,
    hasPhoto,
    voiceUsed,
    textLength,
    engine,
    engineNote,
    extraction,
    assessment,
    priority,
    actionCount,
  } = input;

  return [
    {
      entity: 'incident',
      entityId: incidentId,
      event: AUDIT_EVENTS.reportReceived,
      actor,
      at: receivedAtIso,
      detail: { sourceType, language, hasPhoto, voiceUsed, textLength },
    },
    {
      entity: 'incident',
      entityId: incidentId,
      event: AUDIT_EVENTS.reportExtracted,
      actor: `engine:${engine}`,
      at: receivedAtIso,
      detail: { engine, note: engineNote, category: extraction.category, severity: extraction.severity },
    },
    {
      entity: 'incident',
      entityId: incidentId,
      event: AUDIT_EVENTS.reportAssessed,
      actor: 'system:verification',
      at: receivedAtIso,
      detail: {
        verificationStatus: assessment.verificationStatus,
        confidence: assessment.confidence,
        checks: assessment.checks.map((check) => ({ id: check.id, outcome: check.outcome })),
        priorityScore: priority.score,
        priorityBand: priority.band,
      },
    },
    {
      entity: 'incident',
      entityId: incidentId,
      event: AUDIT_EVENTS.actionsProposed,
      actor: 'system:playbook',
      at: receivedAtIso,
      detail: { count: actionCount },
    },
  ];
}
