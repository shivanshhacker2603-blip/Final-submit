import { Hono } from 'hono';
import type { AppConfig } from '../config';
import type { IncidentService } from '../services/incidents';
import { intakeReport, type IntakeDeps } from '../services/intake';
import type { IntakeReceipt } from '../../shared/schemas';
import {
  actionDecisionSchema,
  auditQuerySchema,
  incidentQuerySchema,
  intakeSchema,
  statusUpdateSchema,
  verifySchema,
} from '../../shared/schemas';
import { operatorMutation, rateLimitWith, requireAuth, type AppEnv } from '../http/security';
import type { SharedRateLimiter } from '../http/rate-limiter';
import { parseWith, queryObject, readJson } from '../http/validate';

export interface IncidentRouteDeps {
  incidents: IncidentService;
  intake: IntakeDeps;
  config: AppConfig;
  limiter: SharedRateLimiter;
}

function buildReceipt(incident: Awaited<ReturnType<typeof intakeReport>>): IntakeReceipt {
  return {
    id: incident.id,
    title: incident.title,
    summary: incident.summary,
    category: incident.category,
    severity: incident.severity,
    priorityBand: incident.priorityBand,
    priorityScore: incident.priorityScore,
    verificationStatus: incident.verificationStatus,
    confidence: incident.confidence,
    engine: incident.engine,
    engineNote: incident.engineNote,
    checks: incident.checks,
    peopleAffected: incident.peopleAffected,
    locationText: incident.locationText,
    actions: incident.actions.map((action) => ({
      title: action.title,
      ownerRole: action.ownerRole,
      timeframe: action.timeframe,
    })),
    duplicateSuspected: incident.checks.some((check) => check.id === 'duplicate_scan' && check.outcome === 'warn'),
    photoRetained: incident.photoEvidence !== null,
  };
}

export function createIncidentRoutes(deps: IncidentRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  // Every operator mutation answers with the fresh detail and audit trail. The
  // client installs this bundle instead of issuing two follow-up reads, so one
  // decision is one round trip instead of three.
  const bundleFor = async (id: string) => {
    const [incident, audit] = await Promise.all([deps.incidents.getIncident(id), deps.incidents.auditTrail(id, 100)]);
    return { incident, audit };
  };

  // Public intake: the citizen-facing half of the bridge. Rate limited and
  // size limited, but deliberately not behind a login (people in danger do not
  // have an account).
  router.post(
    '/',
    rateLimitWith(deps.limiter, deps.config.rateLimits.ingest, (c) => `ingest:${c.get('clientIp')}`),
    async (c) => {
      const input = parseWith(intakeSchema, await readJson(c));
      const incident = await intakeReport(input, deps.intake);
      return c.json({ receipt: buildReceipt(incident) }, 201);
    },
  );

  router.get('/', requireAuth(), async (c) => {
    const query = parseWith(incidentQuerySchema, queryObject(new URL(c.req.url)));
    return c.json(await deps.incidents.listIncidents(query));
  });

  router.get('/:id', requireAuth(), async (c) => {
    const { id } = c.req.param();
    return c.json({ incident: await deps.incidents.getIncident(id) });
  });

  router.patch('/:id', ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter), async (c) => {
    const { id } = c.req.param();
    const body = parseWith(statusUpdateSchema, await readJson(c));
    await deps.incidents.updateStatus(id, body.status, c.get('user').email);
    return c.json(await bundleFor(id));
  });

  router.post('/:id/verify', ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter), async (c) => {
    const { id } = c.req.param();
    const body = parseWith(verifySchema, await readJson(c));
    await deps.incidents.markVerified(id, body.verified, body.note, c.get('user').email);
    return c.json(await bundleFor(id));
  });

  router.post('/:id/reanalyse', ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter), async (c) => {
    const { id } = c.req.param();
    await deps.incidents.reanalyse(id, c.get('user').email);
    return c.json(await bundleFor(id));
  });

  // Retained evidence is incident-scoped and authenticated: a public receipt
  // never exposes it, and neither does an unauthenticated guess at the id.
  router.get('/:id/evidence/photo', requireAuth(), async (c) => {
    const { id } = c.req.param();
    const evidence = await deps.incidents.photoEvidence(id);
    if (!evidence) {
      return c.json({ error: { code: 'not_found', message: 'No evidence photo was retained' } }, 404);
    }
    return new Response(evidence.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        'content-type': evidence.mimeType,
        'content-disposition': 'inline',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  router.get('/:id/audit', requireAuth(), async (c) => {
    const { id } = c.req.param();
    const { limit } = parseWith(auditQuerySchema, queryObject(new URL(c.req.url)));
    return c.json({ items: await deps.incidents.auditTrail(id, limit) });
  });

  router.post(
    '/:id/actions/:actionId/decision',
    ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter),
    async (c) => {
      const { id, actionId } = c.req.param();
      const body = parseWith(actionDecisionSchema, await readJson(c));
      const action = await deps.incidents.decideAction(id, actionId, body.decision, body.note, c.get('user').email);
      return c.json({ action, ...(await bundleFor(id)) });
    },
  );

  router.post(
    '/:id/actions/:actionId/complete',
    ...operatorMutation(deps.config.rateLimits.mutation, deps.limiter),
    async (c) => {
      const { id, actionId } = c.req.param();
      const action = await deps.incidents.completeAction(id, actionId, c.get('user').email);
      return c.json({ action, ...(await bundleFor(id)) });
    },
  );

  return router;
}
