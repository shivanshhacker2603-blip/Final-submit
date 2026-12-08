import type {
  ACTION_STATUSES,
  ResponderAvailability,
  ResponderCategory,
  ResponderVerificationStatus,
  CATEGORIES,
  CHECK_OUTCOMES,
  EXTRACTION_ENGINES,
  INTAKE_SOURCES,
  INCIDENT_STATUSES,
  SEVERITIES,
  SIGNAL_KINDS,
  SIGNAL_ORIGINS,
  SignalRelation,
  VERIFICATION_STATUSES,
} from '../constants';
import type { PriorityFactor } from '../priority';

/**
 * Serialised API contracts.
 *
 * These interfaces describe what the server returns and the client consumes.
 * They are types only (no runtime validation), kept apart from the request
 * schemas so response shaping cannot accidentally become trusted input.
 */

/** Public-facing result of a report submission (no raw PII echoed back). */
export interface IntakeReceipt {
  id: string;
  title: string;
  summary: string;
  category: (typeof CATEGORIES)[number];
  severity: (typeof SEVERITIES)[number];
  priorityBand: 'S1' | 'S2' | 'S3' | 'S4';
  priorityScore: number;
  verificationStatus: (typeof VERIFICATION_STATUSES)[number];
  confidence: number;
  engine: (typeof EXTRACTION_ENGINES)[number];
  engineNote: string | null;
  checks: AssessmentCheck[];
  peopleAffected: number | null;
  locationText: string;
  actions: { title: string; ownerRole: string; timeframe: string }[];
  duplicateSuspected: boolean;
  /** True when a bounded thumbnail was retained for operator verification. */
  photoRetained: boolean;
}

export interface PhotoEvidence {
  mimeType: string;
}

export interface AssessmentCheck {
  id: string;
  label: string;
  outcome: (typeof CHECK_OUTCOMES)[number];
  detail: string;
}

export interface IncidentSummary {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: (typeof INCIDENT_STATUSES)[number];
  category: (typeof CATEGORIES)[number];
  severity: (typeof SEVERITIES)[number];
  title: string;
  summary: string;
  locationText: string;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  peopleAffected: number | null;
  vulnerableGroups: string[];
  needs: string[];
  hazards: string[];
  missingInfo: string[];
  priorityScore: number;
  priorityBand: 'S1' | 'S2' | 'S3' | 'S4';
  priorityFactors: PriorityFactor[];
  verificationStatus: (typeof VERIFICATION_STATUSES)[number];
  confidence: number;
  checks: AssessmentCheck[];
  engine: (typeof EXTRACTION_ENGINES)[number];
  engineNote: string | null;
  sourceType: (typeof INTAKE_SOURCES)[number];
  /** Cumulative: dictation contributed text, even if the report was edited later. */
  voiceUsed: boolean;
  language: string;
  redactedText: string;
  /** Metadata only; the bytes are served from an authenticated endpoint. */
  photoEvidence: PhotoEvidence | null;
  actions: ActionRecord[];
  signalLinks: SignalLink[];
}

export interface SignalLink {
  signalId: string;
  relation: SignalRelation;
  note: string;
  headline: string;
  kind: (typeof SIGNAL_KINDS)[number];
  observedAt: string;
  sourceName: string;
}

export interface ActionRecord {
  id: string;
  incidentId: string;
  title: string;
  detail: string;
  ownerRole: string;
  timeframe: string;
  priorityBand: 'S1' | 'S2' | 'S3' | 'S4';
  status: (typeof ACTION_STATUSES)[number];
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  completedAt: string | null;
}

export interface SignalRecord {
  id: string;
  kind: (typeof SIGNAL_KINDS)[number];
  /** `connector` signals are machine-ingested and count as independent evidence. */
  origin: (typeof SIGNAL_ORIGINS)[number];
  headline: string;
  body: string;
  area: string;
  category: (typeof CATEGORIES)[number] | null;
  severity: (typeof SEVERITIES)[number];
  observedAt: string;
  sourceName: string;
  sourceUrl: string | null;
  createdAt: string;
}

export interface AuditEntry {
  id: string;
  entity: string;
  entityId: string;
  event: string;
  actor: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: 'operator' | 'coordinator';
}

export interface AuthSessionResponse {
  user: SessionUser;
  csrfToken: string;
}

/** A password was correct but a second factor is still required. */
export interface MfaChallengeResponse {
  mfaRequired: true;
  challengeToken: string;
  expiresInSeconds: number;
}

export type LoginResponse = AuthSessionResponse | MfaChallengeResponse;

export interface MfaStatus {
  /** False when no encryption key is configured, so enrolment cannot be safe. */
  available: boolean;
  enabled: boolean;
  /** A secret exists but has not been confirmed with a code yet. */
  pending: boolean;
  recoveryCodesRemaining: number;
}

/** A directory entry. `availability` is only meaningful with a source. */
export interface ResponderRecord {
  id: string;
  name: string;
  organization: string;
  category: ResponderCategory;
  region: string;
  locality: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  capabilities: string[];
  verificationStatus: ResponderVerificationStatus;
  verificationSourceUrl: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  availability: ResponderAvailability;
  availabilitySource: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentDetail extends IncidentSummary {
  rawText: string;
}

export interface IncidentPage {
  items: IncidentSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface LiveFeedResult {
  id: string;
  label: string;
  fetched: number;
  inserted: number;
  skipped: number;
  error: string | null;
}

export interface LiveSyncReport {
  enabled: boolean;
  at: string;
  inserted: number;
  sources: LiveFeedResult[];
}

export interface MetricsResponse {
  openIncidents: number;
  byBand: Record<'S1' | 'S2' | 'S3' | 'S4', number>;
  pendingActions: number;
  verifiedShare: number;
  activeSignals: number;
  engine: { geminiConfigured: boolean; weatherEnabled: boolean };
}

/** The one error envelope both the server and the client rely on. */
export interface AuditIntegrityReport {
  ok: boolean;
  /** Chained entries whose hash was recomputed. */
  checked: number;
  /** Entries written before hash chaining existed; they cannot be verified. */
  legacy: number;
  /** First entry whose recomputed hash does not match, when `ok` is false. */
  brokenAt: string | null;
}

/** The one error envelope both the server and the client rely on. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId?: string;
    fields?: Record<string, string>;
  };
}
