/**
 * Domain vocabulary shared by the server, the client and the test suite.
 * Keeping the enumerations in one place is what stops the API contract,
 * the UI labels and the database CHECK constraints from drifting apart.
 */

export const CATEGORIES = [
  'flood',
  'fire',
  'medical',
  'structural',
  'utility',
  'traffic',
  'violence',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const INCIDENT_STATUSES = ['new', 'acknowledged', 'dispatched', 'resolved', 'duplicate'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const VERIFICATION_STATUSES = ['unverified', 'corroborated', 'conflicting', 'operator_verified'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const ACTION_STATUSES = ['proposed', 'approved', 'blocked', 'completed'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const ASSESSMENT_CHECKS = ['completeness', 'signal_corroboration', 'live_weather', 'duplicate_scan'] as const;
export type AssessmentCheckId = (typeof ASSESSMENT_CHECKS)[number];

export const CHECK_OUTCOMES = ['pass', 'warn', 'fail', 'unavailable'] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export const SIGNAL_KINDS = ['weather', 'traffic', 'news', 'field'] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/**
 * Where a signal came from. Verification may only treat a machine-ingested
 * connector signal as independent evidence: an operator who types both the
 * report and its "corroboration" would otherwise confirm themselves.
 */
export const SIGNAL_ORIGINS = ['connector', 'operator'] as const;
export type SignalOrigin = (typeof SIGNAL_ORIGINS)[number];

/** How a stored signal relates to an incident. */
export const SIGNAL_RELATIONS = ['corroborates', 'conflicts', 'context'] as const;
export type SignalRelation = (typeof SIGNAL_RELATIONS)[number];

export const INTAKE_SOURCES = ['text', 'voice', 'photo'] as const;
export type IntakeSource = (typeof INTAKE_SOURCES)[number];

export const EXTRACTION_ENGINES = ['gemini', 'heuristic'] as const;
export type ExtractionEngine = (typeof EXTRACTION_ENGINES)[number];

export const PRIORITY_BANDS = ['S1', 'S2', 'S3', 'S4'] as const;
export type PriorityBand = (typeof PRIORITY_BANDS)[number];

/**
 * Responder directory vocabulary. `sample` is deliberately distinct from
 * `unverified`: sample rows are clearly labelled training data, never a claim
 * that a real organisation exists or is available.
 */
export const RESPONDER_CATEGORIES = [
  'fire',
  'medical',
  'police',
  'water_rescue',
  'shelter',
  'logistics',
  'utilities',
  'other',
] as const;
export type ResponderCategory = (typeof RESPONDER_CATEGORIES)[number];
export const RESPONDER_VERIFICATION_STATUSES = ['verified', 'unverified', 'sample'] as const;
export type ResponderVerificationStatus = (typeof RESPONDER_VERIFICATION_STATUSES)[number];
export const RESPONDER_AVAILABILITY = ['unknown', 'available', 'limited', 'unavailable'] as const;
export type ResponderAvailability = (typeof RESPONDER_AVAILABILITY)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  flood: 'Flood / water',
  fire: 'Fire / smoke',
  medical: 'Medical',
  structural: 'Structural collapse',
  utility: 'Power / water outage',
  traffic: 'Road / traffic',
  violence: 'Safety / violence',
  other: 'Other',
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: 'Critical',
  high: 'High',
  moderate: 'Moderate',
  low: 'Low',
};

export const STATUS_LABELS: Record<IncidentStatus, string> = {
  new: 'New',
  acknowledged: 'Acknowledged',
  dispatched: 'Dispatched',
  resolved: 'Resolved',
  duplicate: 'Duplicate',
};

export const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  unverified: 'Unverified',
  corroborated: 'Corroborated',
  conflicting: 'Conflicting evidence',
  operator_verified: 'Operator verified',
};

export const PRIORITY_LABELS: Record<PriorityBand, string> = {
  S1: 'S1 · Immediate',
  S2: 'S2 · Urgent',
  S3: 'S3 · Scheduled',
  S4: 'S4 · Monitor',
};

/** Hard input limits, enforced by both the API schema and the UI counters. */
export const LIMITS = {
  /** Hard cap on any request body, independent of a client's Content-Length. */
  maxRequestBytes: 6 * 1024 * 1024,
  maxReportTextLength: 4000,
  maxPhotoBytes: 4 * 1024 * 1024,
  maxPhotoBase64Length: Math.ceil((4 * 1024 * 1024 * 4) / 3) + 8,
  /**
   * A bounded thumbnail is retained so a human verifier can see the evidence;
   * the full-resolution upload is still never stored.
   */
  maxPhotoThumbnailBytes: 180 * 1024,
  maxPhotoThumbnailBase64Length: Math.ceil((180 * 1024 * 4) / 3) + 8,
  allowedPhotoTypes: ['image/jpeg', 'image/png', 'image/webp'] as const,
  maxPublishedItems: 50,
  maxSummaryLength: 600,
} as const;

/** Corroboration is only meaningful for signals observed inside this window. */
export const SIGNAL_CORROBORATION_WINDOW_HOURS = 24;
/** Reports about the same hazard inside this window may be duplicates. */
export const DUPLICATE_WINDOW_HOURS = 6;
