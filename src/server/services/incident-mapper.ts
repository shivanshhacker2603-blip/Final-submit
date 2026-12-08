import type { IncidentRow } from '../db/incidents.repository';
import { parseJsonArray, parseStringArray } from '../db/json';
import type {
  ActionRecord,
  AssessmentCheck,
  Extraction,
  IncidentDetail,
  IncidentSummary,
  PhotoEvidence,
  PriorityFactor,
  SignalLink,
} from '../../shared/schemas';

export function toIncidentSummary(
  row: IncidentRow,
  actions: ActionRecord[] = [],
  signalLinks: SignalLink[] = [],
): IncidentSummary {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    category: row.category,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    locationText: row.location_text,
    region: row.region,
    latitude: row.latitude,
    longitude: row.longitude,
    peopleAffected: row.people_affected,
    vulnerableGroups: parseStringArray(row.vulnerable_groups),
    needs: parseStringArray(row.needs),
    hazards: parseStringArray(row.hazards),
    missingInfo: parseStringArray(row.missing_info),
    priorityScore: row.priority_score,
    priorityBand: row.priority_band,
    priorityFactors: parseJsonArray<PriorityFactor>(row.priority_factors),
    verificationStatus: row.verification_status,
    confidence: row.confidence,
    checks: parseJsonArray<AssessmentCheck>(row.checks),
    engine: row.engine,
    engineNote: row.engine_note,
    sourceType: row.source_type,
    voiceUsed: row.voice_used === 1,
    language: row.language,
    redactedText: row.redacted_text,
    photoEvidence: toPhotoEvidence(row),
    actions,
    signalLinks,
  };
}

function toPhotoEvidence(row: IncidentRow): PhotoEvidence | null {
  return row.photo_thumb && row.photo_thumb_mime ? { mimeType: row.photo_thumb_mime } : null;
}

export function toIncidentDetail(row: IncidentRow, actions: ActionRecord[], signalLinks: SignalLink[]): IncidentDetail {
  return { ...toIncidentSummary(row, actions, signalLinks), rawText: row.raw_text };
}

/**
 * Rebuilds the extraction an incident was stored from.
 *
 * Re-analysis and operator verification must run on exactly the facts intake
 * persisted, so the row → extraction mapping lives beside the other row
 * mappings rather than inside a service.
 */
export function toExtraction(row: IncidentRow): Extraction {
  return {
    title: row.title,
    summary: row.summary,
    category: row.category,
    severity: row.severity,
    location: {
      text: row.location_text,
      ...(row.region ? { region: row.region } : {}),
      ...(typeof row.latitude === 'number' ? { latitude: row.latitude } : {}),
      ...(typeof row.longitude === 'number' ? { longitude: row.longitude } : {}),
    },
    peopleAffected: row.people_affected,
    lifeThreat: row.life_threat === 1,
    vulnerableGroups: parseStringArray(row.vulnerable_groups),
    needs: parseStringArray(row.needs),
    hazards: parseStringArray(row.hazards),
    missingInfo: parseStringArray(row.missing_info),
  };
}
