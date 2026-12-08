import { LIMITS, type IntakeSource } from '../../shared/constants';
import type { IncidentDetail, IntakeInput } from '../../shared/schemas';
import { redactPersonalData, sanitizeText } from '../../shared/sanitize';
import type { Extractor } from '../ai/extractor';
import type { ActionRepository, NewAction } from '../db/actions.repository';
import type { AuditRepository } from '../db/audit.repository';
import type { IncidentRepository } from '../db/incidents.repository';
import type { SignalRepository } from '../db/signals.repository';
import { AppError } from '../errors';
import { toIncidentDetail } from './incident-mapper';
import { buildIntakeTrail } from './intake-audit';
import { buildPlaybook } from './playbook';
import { priorityFor } from './priority';
import { assessReport } from './verification';
import type { WeatherChecker } from './weather';

export interface IntakeDeps {
  incidents: IncidentRepository;
  actions: ActionRepository;
  signals: SignalRepository;
  audit: AuditRepository;
  extractor: Extractor;
  weather: WeatherChecker;
  weatherEnabled: boolean;
  now: () => Date;
  idFactory?: () => string;
}

interface ValidatedPhoto {
  mimeType: (typeof LIMITS.allowedPhotoTypes)[number];
  dataBase64: string;
}

const MAGIC_NUMBERS: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'image/webp': [0x52, 0x49, 0x46, 0x46], // "RIFF"; "WEBP" is verified at offset 8
};

/** The declared MIME type is never trusted; the magic bytes must agree with it. */
function matchesDeclaredType(bytes: Uint8Array, mimeType: string): boolean {
  const signature = MAGIC_NUMBERS[mimeType];
  const matches = signature ? signature.every((byte, index) => bytes[index] === byte) : false;
  const isWebp = mimeType === 'image/webp' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP';
  return matches && (mimeType !== 'image/webp' || isWebp);
}

/**
 * Decodes and sniffs an uploaded image. The declared MIME type alone is never
 * trusted, and the decoded size is bounded independently of the base64 length.
 */
export function validatePhoto(payload: { mimeType: string; dataBase64: string }): ValidatedPhoto {
  if (!LIMITS.allowedPhotoTypes.includes(payload.mimeType as ValidatedPhoto['mimeType'])) {
    throw new AppError(422, 'invalid_photo', 'Only JPEG, PNG or WebP images are accepted');
  }

  const normalized = payload.dataBase64.replace(/\s+/g, '');
  // The schema constrains the alphabet, not the structure: `=` in the wrong
  // position (or a truncated quantum) still makes `atob` throw. An untrusted
  // upload must become a 422, never an unhandled 500.
  let binary: string;
  try {
    binary = atob(normalized);
  } catch {
    throw new AppError(422, 'invalid_photo', 'The image could not be decoded');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.byteLength === 0) {
    throw new AppError(422, 'invalid_photo', 'The image could not be decoded');
  }
  if (bytes.byteLength > LIMITS.maxPhotoBytes) {
    throw new AppError(413, 'photo_too_large', 'Images must be 4 MB or smaller');
  }

  if (!matchesDeclaredType(bytes, payload.mimeType)) {
    throw new AppError(422, 'invalid_photo', 'The image content does not match the declared file type');
  }

  return { mimeType: payload.mimeType as ValidatedPhoto['mimeType'], dataBase64: normalized };
}

/**
 * The retained preview is a bounded image in its own right: same content
 * sniffing, its own smaller size ceiling, decoded rather than trusting length.
 */
export function validateThumbnail(payload: { mimeType: string; dataBase64: string }): ValidatedPhoto {
  if (!LIMITS.allowedPhotoTypes.includes(payload.mimeType as ValidatedPhoto['mimeType'])) {
    throw new AppError(422, 'invalid_photo', 'Only JPEG, PNG or WebP images are accepted');
  }

  const normalized = payload.dataBase64.replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(normalized);
  } catch {
    throw new AppError(422, 'invalid_photo', 'The retained preview could not be decoded');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.byteLength === 0) {
    throw new AppError(422, 'invalid_photo', 'The retained preview could not be decoded');
  }
  if (bytes.byteLength > LIMITS.maxPhotoThumbnailBytes) {
    throw new AppError(413, 'photo_too_large', 'The retained preview is too large');
  }
  if (!matchesDeclaredType(bytes, payload.mimeType)) {
    throw new AppError(422, 'invalid_photo', 'The preview content does not match the declared file type');
  }

  return { mimeType: payload.mimeType as ValidatedPhoto['mimeType'], dataBase64: normalized };
}

/**
 * The end-to-end bridge: messy input → structured extraction → independent
 * verification → ranked, human-approvable actions, with an audit trail.
 */
export async function intakeReport(
  input: IntakeInput,
  deps: IntakeDeps,
  actor = 'system:intake',
): Promise<IncidentDetail> {
  const receivedAt = deps.now();
  const receivedAtIso = receivedAt.toISOString();
  const idFactory = deps.idFactory ?? (() => crypto.randomUUID());

  const photo = input.photo ? validatePhoto(input.photo) : undefined;
  const thumbnail = input.photoThumbnail ? validateThumbnail(input.photoThumbnail) : undefined;
  const cleanText = sanitizeText(input.text, LIMITS.maxReportTextLength);
  const sourceType: IntakeSource = input.sourceType;

  const outcome = await deps.extractor.run({
    text: cleanText,
    language: input.language,
    ...(photo ? { photo } : {}),
  });
  const extraction = outcome.extraction;

  const { redacted } = redactPersonalData(cleanText);
  // The intake deps already carry every collaborator the assessment needs.
  const assessment = await assessReport({ extraction, receivedAt }, deps);

  const priority = priorityFor(extraction, assessment.verificationStatus);
  const incidentId = idFactory();

  await deps.incidents.create({
    id: incidentId,
    createdAt: receivedAtIso,
    status: 'new',
    category: extraction.category,
    severity: extraction.severity,
    title: extraction.title,
    summary: extraction.summary,
    locationText: extraction.location.text,
    region: extraction.location.region ?? null,
    latitude: extraction.location.latitude ?? null,
    longitude: extraction.location.longitude ?? null,
    peopleAffected: extraction.peopleAffected,
    lifeThreat: extraction.lifeThreat,
    vulnerableGroups: extraction.vulnerableGroups,
    needs: extraction.needs,
    hazards: extraction.hazards,
    missingInfo: extraction.missingInfo,
    priorityScore: priority.score,
    priorityBand: priority.band,
    priorityFactors: priority.factors,
    verificationStatus: assessment.verificationStatus,
    confidence: assessment.confidence,
    checks: assessment.checks,
    engine: outcome.engine,
    engineNote: outcome.note,
    sourceType,
    language: input.language,
    rawText: cleanText,
    redactedText: redacted,
    // Bounded preview only; the full-resolution upload is not retained.
    photoThumb: thumbnail?.dataBase64 ?? null,
    photoThumbMime: thumbnail?.mimeType ?? null,
    photoRetainedAt: thumbnail ? receivedAtIso : null,
  });

  for (const link of assessment.signalLinks) {
    await deps.signals.link(incidentId, link.signalId, link.relation, link.note, receivedAtIso);
  }

  const playbook = buildPlaybook({ category: extraction.category, band: priority.band, extraction });
  const plannedActions: NewAction[] = playbook.map((action) => ({
    ...action,
    id: idFactory(),
    incidentId,
    createdAt: receivedAtIso,
  }));
  await deps.actions.createMany(plannedActions);

  // One insert for the whole intake trail rather than four sequential writes.
  await deps.audit.appendMany(
    buildIntakeTrail({
      incidentId,
      actor,
      receivedAtIso,
      sourceType,
      language: input.language,
      hasPhoto: Boolean(photo),
      textLength: cleanText.length,
      engine: outcome.engine,
      engineNote: outcome.note,
      extraction,
      assessment,
      priority,
      actionCount: plannedActions.length,
    }),
  );

  const created = await deps.incidents.findById(incidentId);
  if (!created) {
    // The insert above succeeded or threw; reaching here means the database is
    // inconsistent, which must surface as an error rather than a fake success.
    throw new Error('Incident was not persisted');
  }
  return toIncidentDetail(
    created,
    (await deps.actions.listByIncidentIds([incidentId])).get(incidentId) ?? [],
    await deps.signals.linksForIncident(incidentId),
  );
}
