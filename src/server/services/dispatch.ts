import type { ActionRecord, IncidentDetail } from '../../shared/schemas';

/**
 * Optional hand-off for approved actions.
 *
 * The approval gate stays in this application: the webhook is only called after
 * a human decision, is signed with an HMAC so the receiver can verify it, and a
 * delivery failure is recorded in the audit trail rather than silently losing
 * the plan or blocking the coordinator. It is disabled unless configured.
 */

export interface DispatchPayload {
  event: 'action.approved';
  /** Echoed back by the receiver in its signed acknowledgement. */
  deliveryId: string;
  sentAt: string;
  approvedBy: string;
  incident: {
    id: string;
    title: string;
    category: string;
    severity: string;
    priorityBand: string;
    priorityScore: number;
    verificationStatus: string;
    location: string;
    peopleAffected: number | null;
  };
  action: {
    id: string;
    title: string;
    detail: string;
    ownerRole: string;
    timeframe: string;
  };
}

export interface DispatchResult {
  configured: boolean;
  ok: boolean;
  status: number | null;
  error: string | null;
}

export interface Dispatcher {
  readonly enabled: boolean;
  send(payload: DispatchPayload): Promise<DispatchResult>;
}

export const SIGNATURE_HEADER = 'x-lifeline-signature';
export const EVENT_HEADER = 'x-lifeline-event';

export async function verifySignature(secret: string, body: string, supplied: string): Promise<boolean> {
  const expected = await signPayload(secret, body);
  if (supplied.length !== expected.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  }
  return mismatch === 0;
}

export async function signPayload(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  const hex = Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `sha256=${hex}`;
}

export function createDispatcher(options: {
  url: string | null;
  secret: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Dispatcher {
  const url = options.url;
  const secret = options.secret;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 3_000;

  return {
    enabled: url !== null,
    async send(payload) {
      if (!url) return { configured: false, ok: false, status: null, error: null };

      const body = JSON.stringify(payload);
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'lifeline-bridge/1.0',
        [EVENT_HEADER]: payload.event,
      };
      if (secret) headers[SIGNATURE_HEADER] = await signPayload(secret, body);

      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        // Drain the body so the socket is reusable, but never log its content.
        await response.text().catch(() => '');
        if (!response.ok) {
          return { configured: true, ok: false, status: response.status, error: `HTTP ${response.status}` };
        }
        return { configured: true, ok: true, status: response.status, error: null };
      } catch (error) {
        return {
          configured: true,
          ok: false,
          status: null,
          error: error instanceof Error ? error.message : 'dispatch transport error',
        };
      }
    },
  };
}

export function buildDispatchPayload(input: {
  incident: IncidentDetail;
  action: ActionRecord;
  actor: string;
  at: string;
}): DispatchPayload {
  const { incident, action, actor, at } = input;
  return {
    event: 'action.approved',
    deliveryId: crypto.randomUUID(),
    sentAt: at,
    approvedBy: actor,
    incident: {
      id: incident.id,
      title: incident.title,
      category: incident.category,
      severity: incident.severity,
      priorityBand: incident.priorityBand,
      priorityScore: incident.priorityScore,
      verificationStatus: incident.verificationStatus,
      location: incident.locationText,
      peopleAffected: incident.peopleAffected,
    },
    action: {
      id: action.id,
      title: action.title,
      detail: action.detail,
      ownerRole: action.ownerRole,
      timeframe: action.timeframe,
    },
  };
}
