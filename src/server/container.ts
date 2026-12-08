import { createExtractor } from './ai/extractor';
import { createGeminiClient } from './ai/gemini';
import { AuthService } from './auth/service';
import type { AppConfig } from './config';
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

  const incidentsRepo = new IncidentRepository(db);
  const actionsRepo = new ActionRepository(db);
  const signalsRepo = new SignalRepository(db);
  const usersRepo = new UserRepository(db);
  const sessionsRepo = new SessionRepository(db);
  const auditRepo = new AuditRepository(db);
  const dispatchReceiptsRepo = new DispatchReceiptRepository(db);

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
