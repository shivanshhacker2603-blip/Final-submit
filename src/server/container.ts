import { createExtractor } from './ai/extractor';
import { createGeminiClient } from './ai/gemini';
import { AuthService } from './auth/service';
import { MfaService } from './auth/mfa';
import type { AppConfig } from './config';
import { MfaRepository } from './db/mfa.repository';
import { ResponderRepository } from './db/responders.repository';
import { SharedRateLimiter } from './http/rate-limiter';
import { createFieldEncryption, type FieldEncryption } from './security/encryption';
import { ActionRepository } from './db/actions.repository';
import { AuditRepository } from './db/audit.repository';
import type { Db } from './db/client';
import { DispatchReceiptRepository } from './db/dispatch-receipts.repository';
import { IncidentRepository } from './db/incidents.repository';
import { SignalRepository } from './db/signals.repository';
import { SessionRepository, UserRepository } from './db/users.repository';
import { createDispatcher } from './services/dispatch';
import type { IntakeDeps } from './services/intake';
import { IncidentService } from './services/incidents';
import { createWeatherChecker } from './services/weather';

export interface ServiceContainer {
  auth: AuthService;
  mfa: MfaService;
  encryption: FieldEncryption | null;
  rateLimits: SharedRateLimiter;
  responders: ResponderRepository;
  encryptLegacyRawText: () => Promise<number>;
  incidents: IncidentService;
  intake: IntakeDeps;
  signals: SignalRepository;
  actions: ActionRepository;
  audit: AuditRepository;
  dispatchReceipts: DispatchReceiptRepository;
  geminiConfigured: boolean;
  now: () => Date;
  fetchImpl?: typeof fetch;
}

export interface ContainerOptions {
  config: AppConfig;
  db: Db;
  now: () => Date;
  fetchImpl?: typeof fetch;
}

/**
 * Builds every repository and service once. Kept separate from the HTTP app so
 * routing concerns and wiring concerns can be read (and tested) independently.
 */
export function createContainer(options: ContainerOptions): ServiceContainer {
  const { config, db, now, fetchImpl } = options;

  const encryption = createFieldEncryption(
    config.dataEncryptionKey ? { current: config.dataEncryptionKey, previous: config.previousEncryptionKeys } : null,
  );
  const rateLimits = new SharedRateLimiter(db, now);
  const incidentsRepo = new IncidentRepository(db, encryption);
  const actionsRepo = new ActionRepository(db);
  const signalsRepo = new SignalRepository(db);
  const usersRepo = new UserRepository(db);
  const sessionsRepo = new SessionRepository(db);
  const auditRepo = new AuditRepository(db);
  const dispatchReceiptsRepo = new DispatchReceiptRepository(db);
  const mfaRepo = new MfaRepository(db);
  const respondersRepo = new ResponderRepository(db);

  const gemini = createGeminiClient(config, fetchImpl ?? fetch);
  const extractor = createExtractor({ gemini });
  const weather = createWeatherChecker({
    enabled: config.weatherEnabled,
    timeoutMs: config.weatherTimeoutMs,
    ...(fetchImpl ? { fetchImpl } : {}),
    now,
  });
  const dispatcher = createDispatcher({
    url: config.dispatchWebhookUrl,
    secret: config.dispatchWebhookSecret,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const auth = new AuthService({
    users: usersRepo,
    sessions: sessionsRepo,
    sessionTtlHours: config.sessionTtlHours,
    now,
  });

  const mfa = new MfaService({
    auth,
    users: usersRepo,
    mfa: mfaRepo,
    encryption,
    now,
    issuer: config.mfaIssuer,
    challengeTtlSeconds: config.mfaChallengeTtlSeconds,
  });

  const intake: IntakeDeps = {
    db,
    incidents: incidentsRepo,
    actions: actionsRepo,
    signals: signalsRepo,
    audit: auditRepo,
    extractor,
    weather,
    weatherEnabled: config.weatherEnabled,
    now,
  };

  const incidents = new IncidentService({
    incidents: incidentsRepo,
    actions: actionsRepo,
    signals: signalsRepo,
    audit: auditRepo,
    weather,
    weatherEnabled: config.weatherEnabled,
    geminiConfigured: gemini !== null,
    dispatcher,
    now,
  });

  return {
    auth,
    mfa,
    encryption,
    rateLimits,
    responders: respondersRepo,
    encryptLegacyRawText: () => incidentsRepo.encryptLegacyRawText(),
    incidents,
    intake,
    signals: signalsRepo,
    actions: actionsRepo,
    audit: auditRepo,
    dispatchReceipts: dispatchReceiptsRepo,
    geminiConfigured: gemini !== null,
    now,
    ...(fetchImpl ? { fetchImpl } : {}),
  };
}
