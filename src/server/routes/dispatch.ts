import { Hono } from 'hono';
import { AUDIT_EVENTS } from '../../shared/audit-events';
import { dispatchAckSchema } from '../../shared/schemas';
import type { AppConfig } from '../config';
import type { ActionRepository } from '../db/actions.repository';
import type { AuditRepository } from '../db/audit.repository';
import type { DispatchReceiptRepository } from '../db/dispatch-receipts.repository';
import { rateLimitWith, type AppEnv } from '../http/security';
import type { SharedRateLimiter } from '../http/rate-limiter';
import { parseWith } from '../http/validate';
import { SIGNATURE_HEADER, verifySignature } from '../services/dispatch';

/**
 * Delivery receipts.
 *
 * Approval already emits a signed webhook; without a receipt the audit could
 * only record "sent, outcome unknown". A receiver now posts back a signed
 * acknowledgement that is validated against the configured secret, matched to
 * the action it belongs to, and appended to the same audit trail.
 *
 * This route is deliberately unauthenticated as a session (a responder system
 * has no login) and authenticated as a message: without a valid HMAC over the
 * exact body it does nothing.
 */
export function createDispatchRoutes(deps: {
  config: AppConfig;
  actions: ActionRepository;
  audit: AuditRepository;
  receipts: DispatchReceiptRepository;
  limiter: SharedRateLimiter;
  now: () => Date;
}): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.post(
    '/ack',
    rateLimitWith(deps.limiter, deps.config.rateLimits.ingest, (c) => `dispatch-ack:${c.get('clientIp')}`),
    async (c) => {
      const secret = deps.config.dispatchWebhookSecret;
      if (!deps.config.dispatchWebhookUrl || !secret) {
        return c.json({ error: { code: 'not_found', message: 'Dispatch is not configured' } }, 404);
      }

      const raw = await c.req.text();
      const supplied = c.req.header(SIGNATURE_HEADER);
      if (!supplied || !(await verifySignature(secret, raw, supplied))) {
        return c.json({ error: { code: 'invalid_signature', message: 'Signature is missing or invalid' } }, 403);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
      const body = parseWith(dispatchAckSchema, parsed);

      const action = await deps.actions.findById(body.actionId);
      if (!action || action.incidentId !== body.incidentId) {
        return c.json({ error: { code: 'not_found', message: 'Action not found' } }, 404);
      }

      const at = deps.now().toISOString();
      // Consumption is the unique INSERT itself: two concurrent replays cannot
      // both pass a separate check-then-write window.
      const consumed = await deps.receipts.consume(body, at);
      if (!consumed) {
        return c.json({ error: { code: 'receipt_replayed', message: 'This receipt was already accepted' } }, 409);
      }

      await deps.audit.append({
        entity: 'incident',
        entityId: body.incidentId,
        event: AUDIT_EVENTS.dispatchAcknowledged,
        actor: 'system:dispatch-receiver',
        at,
        detail: { actionId: body.actionId, deliveryId: body.deliveryId, status: body.status, note: body.note },
      });

      return c.json({ ok: true, at });
    },
  );

  return router;
}
