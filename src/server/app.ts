import { Hono, type Context } from 'hono';
import { LIMITS } from '../shared/constants';
import type { AppConfig } from './config';
import { createContainer } from './container';
import { type Db, migrate } from './db/client';
import type { AuthService } from './auth/service';
import { handleError } from './http/error-handler';
import type { AssetsHandler } from './http/static-assets';
import { serveClient } from './http/serve-client';
import { originGuard, requestContext, requireAuth, securityHeaders, sessionLoader, type AppEnv } from './http/security';
import { configureLogger } from './logger';
import { createAuthRoutes } from './routes/auth';
import { createDispatchRoutes } from './routes/dispatch';
import { createIncidentRoutes } from './routes/incidents';
import { createResponderRoutes } from './routes/responders';
import { createSignalRoutes } from './routes/signals';
import type { IncidentService } from './services/incidents';

/** `/api` itself is an API path too, not just `/api/...`. */
function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function apiNotFound(c: Context<AppEnv>) {
  return c.json({ error: { code: 'not_found', message: 'Endpoint not found' } }, 404);
}

/** Rejects an oversized body before any handler reads it. */
function bodySizeGuard() {
  return async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const declaredLength = Number(c.req.header('content-length') ?? '0');
    if (Number.isFinite(declaredLength) && declaredLength > LIMITS.maxRequestBytes) {
      return c.json({ error: { code: 'payload_too_large', message: 'Request body is too large' } }, 413);
    }
    return next();
  };
}

export interface ServerContext {
  app: Hono<AppEnv>;
  config: AppConfig;
  db: Db;
  auth: AuthService;
  incidents: IncidentService;
}

export interface ServerContextOptions {
  config: AppConfig;
  db: Db;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  /** Serves the built client: Workers `env.ASSETS` or the Bun file adapter. */
  assets?: AssetsHandler;
}

export async function createServerContext(options: ServerContextOptions): Promise<ServerContext> {
  const { config, db } = options;
  const now = options.now ?? (() => new Date());
  configureLogger(config.logLevel);

  await migrate(db);
  const services = createContainer({ config, db, now, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
  // Idempotent: plaintext raw report text written before encryption was
  // configured is encrypted in place, so old and new rows read the same way.
  if (services.encryption) await services.encryptLegacyRawText();
  const assets = options.assets;

  const app = new Hono<AppEnv>();
  app.use('*', requestContext(), securityHeaders(config));
  app.use('/api/*', originGuard(config));
  app.use('/api/*', bodySizeGuard());
  app.use('/api/*', sessionLoader(services.auth));

  app.get('/api/health', (c) =>
    c.json({
      status: 'ok',
      time: now().toISOString(),
      engine: { geminiConfigured: services.geminiConfigured, weatherEnabled: config.weatherEnabled },
      security: {
        encryptionAtRest: services.encryption !== null,
        mfaAvailable: services.mfa.available,
        rateLimits: services.rateLimits.mode(),
      },
    }),
  );

  app.get('/api/metrics', requireAuth(), async (c) => c.json(await services.incidents.metrics()));

  // Tamper-evidence for the whole audit log, available to any signed-in operator.
  app.get('/api/audit/integrity', requireAuth(), async (c) => c.json(await services.audit.verifyChain()));

  app.route(
    '/api/auth',
    createAuthRoutes({
      auth: services.auth,
      mfa: services.mfa,
      audit: services.audit,
      config,
      limiter: services.rateLimits,
      now,
    }),
  );
  app.route(
    '/api/incidents',
    createIncidentRoutes({
      incidents: services.incidents,
      intake: services.intake,
      config,
      limiter: services.rateLimits,
    }),
  );
  app.route(
    '/api/responders',
    createResponderRoutes({
      responders: services.responders,
      audit: services.audit,
      config,
      limiter: services.rateLimits,
      now,
    }),
  );
  app.route(
    '/api/dispatch',
    createDispatchRoutes({
      config,
      actions: services.actions,
      audit: services.audit,
      receipts: services.dispatchReceipts,
      limiter: services.rateLimits,
      now,
    }),
  );

  app.route(
    '/api/signals',
    createSignalRoutes({
      signals: services.signals,
      audit: services.audit,
      now,
      config,
      limiter: services.rateLimits,
      ...(services.fetchImpl ? { fetchImpl: services.fetchImpl } : {}),
    }),
  );

  app.all('/api/*', apiNotFound);

  app.notFound((c) => (isApiPath(c.req.path) ? apiNotFound(c) : serveClient(c.req.raw, assets)));
  app.get('*', (c) => serveClient(c.req.raw, assets));

  app.onError(handleError);

  return { app, config, db, auth: services.auth, incidents: services.incidents };
}
