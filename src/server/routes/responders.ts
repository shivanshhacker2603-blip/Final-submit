import { Hono } from 'hono';
import type { AppConfig } from '../config';
import type { AuditRepository } from '../db/audit.repository';
import type { ResponderRepository } from '../db/responders.repository';
import type { SharedRateLimiter } from '../http/rate-limiter';
import {
  mutationRateLimitWith,
  rateLimitWith,
  requireAuth,
  requireCsrf,
  requireRole,
  type AppEnv,
} from '../http/security';
import { parseWith, queryObject, readJson } from '../http/validate';
import { isUniqueViolation } from '../db/sql-errors';
import { AppError } from '../errors';
import { AUDIT_EVENTS } from '../../shared/audit-events';
import { responderCreateSchema, responderQuerySchema, responderUpdateSchema } from '../../shared/schemas';

/**
 * Responder directory.
 *
 * Reading is operator-only (contact details are not public); writing is
 * coordinator-only and audited. No endpoint invents availability: a status can
 * only be recorded with a named source, and sample rows are seeded separately.
 */
export function createResponderRoutes(deps: {
  responders: ResponderRepository;
  audit: AuditRepository;
  config: AppConfig;
  limiter: SharedRateLimiter;
  now: () => Date;
}): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const duplicate = (): never => {
    throw new AppError(409, 'duplicate_responder', 'A responder with that name already exists in that region');
  };

  router.get(
    '/',
    requireAuth(),
    rateLimitWith(deps.limiter, { windowMs: 60_000, max: 120 }, (c) => `responders:${c.get('user').id}`),
    async (c) => {
      const query = parseWith(responderQuerySchema, queryObject(new URL(c.req.url)));
      return c.json({ items: await deps.responders.list(query) });
    },
  );

  router.post(
    '/',
    requireAuth(),
    requireRole('coordinator'),
    requireCsrf(),
    mutationRateLimitWith(deps.limiter, deps.config.rateLimits.mutation),
    async (c) => {
      const input = parseWith(responderCreateSchema, await readJson(c));
      const at = deps.now().toISOString();
      const actor = c.get('user').email;
      try {
        const responder = await deps.responders.create(input, actor, at);
        await deps.audit.append({
          entity: 'responder',
          entityId: responder.id,
          event: AUDIT_EVENTS.responderCreated,
          actor,
          at,
          detail: {
            category: responder.category,
            region: responder.region,
            verificationStatus: responder.verificationStatus,
          },
        });
        return c.json({ responder }, 201);
      } catch (error) {
        if (isUniqueViolation(error)) duplicate();
        throw error;
      }
    },
  );

  router.patch(
    '/:id',
    requireAuth(),
    requireRole('coordinator'),
    requireCsrf(),
    mutationRateLimitWith(deps.limiter, deps.config.rateLimits.mutation),
    async (c) => {
      const patch = parseWith(responderUpdateSchema, await readJson(c));
      const at = deps.now().toISOString();
      const actor = c.get('user').email;
      try {
        const responder = await deps.responders.update(c.req.param('id'), patch, actor, at);
        if (!responder) throw new AppError(404, 'not_found', 'Responder not found');
        await deps.audit.append({
          entity: 'responder',
          entityId: responder.id,
          event: AUDIT_EVENTS.responderUpdated,
          actor,
          at,
          detail: {
            verificationStatus: responder.verificationStatus,
            availability: responder.availability,
            fields: Object.keys(patch),
          },
        });
        return c.json({ responder });
      } catch (error) {
        if (isUniqueViolation(error)) duplicate();
        if (error instanceof Error && /source URL|named source|Sample records/.test(error.message)) {
          throw new AppError(422, 'validation_failed', error.message);
        }
        throw error;
      }
    },
  );

  return router;
}
