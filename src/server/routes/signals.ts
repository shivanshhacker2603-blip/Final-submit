import { Hono } from 'hono';
import type { AppConfig } from '../config';
import type { SignalRepository } from '../db/signals.repository';
import type { AuditRepository } from '../db/audit.repository';
import { operatorMutation, requireAuth } from '../http/security';
import type { SharedRateLimiter } from '../http/rate-limiter';
import { parseWith, queryObject, readJson } from '../http/validate';
import { AUDIT_EVENTS } from '../../shared/audit-events';
import { signalInputSchema, signalQuerySchema } from '../../shared/schemas';
import { syncLiveSignals } from '../services/live-signals';
import type { AppEnv } from '../http/security';

/**
 * Signal intake. Live rows arrive through the GDACS/TfL connectors, and the
 * console also accepts manual entry so a radio advisory can be recorded while a
 * response is running.
 */
export function createSignalRoutes(deps: {
  signals: SignalRepository;
  audit: AuditRepository;
  now: () => Date;
  config: AppConfig;
  limiter: SharedRateLimiter;
  fetchImpl?: typeof fetch;
}): Hono<AppEnv> {
  const router = new Hono<AppEnv>();
  const fetchImpl = deps.fetchImpl ?? fetch;

  router.get('/', requireAuth(), async (c) => {
    const { limit } = parseWith(signalQuerySchema, queryObject(new URL(c.req.url)));
    return c.json({ items: await deps.signals.list(limit) });
  });

  // Pulls the configured public feeds on demand. Kept out of `GET /signals` so
  // a read never depends on (or waits for) an external provider.
  router.post('/sync', ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter), async (c) => {
    const report = await syncLiveSignals({
      signals: deps.signals,
      audit: deps.audit,
      now: deps.now,
      fetchImpl,
      timeoutMs: deps.config.liveFeedTimeoutMs,
      enabled: deps.config.liveSignalsEnabled,
      actor: c.get('user').email,
    });
    return c.json(report);
  });

  router.post('/', ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter), async (c) => {
    const input = parseWith(signalInputSchema, await readJson(c));
    const now = deps.now();
    const signal = await deps.signals.create(
      {
        id: crypto.randomUUID(),
        kind: input.kind,
        headline: input.headline,
        body: input.body,
        area: input.area,
        category: input.category,
        severity: input.severity,
        observedAt: new Date(input.observedAt).toISOString(),
        sourceName: input.sourceName,
        sourceUrl: input.sourceUrl ?? null,
      },
      now.toISOString(),
    );

    await deps.audit.append({
      entity: 'signal',
      entityId: signal.id,
      event: AUDIT_EVENTS.signalRecorded,
      actor: c.get('user').email,
      at: now.toISOString(),
      detail: { kind: signal.kind, area: signal.area, severity: signal.severity },
    });

    return c.json({ signal }, 201);
  });

  return router;
}
