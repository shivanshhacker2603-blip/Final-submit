import { describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  createDispatcher,
  EVENT_HEADER,
  signPayload,
  SIGNATURE_HEADER,
  type DispatchPayload,
} from '../src/server/services/dispatch';

const PAYLOAD: DispatchPayload = {
  event: 'action.approved',
  deliveryId: 'delivery-1',
  sentAt: '2026-06-01T09:00:00.000Z',
  approvedBy: 'coordinator@example.org',
  incident: {
    id: 'incident-1',
    title: 'Flood at Adyar bridge',
    category: 'flood',
    severity: 'critical',
    priorityBand: 'S1',
    priorityScore: 86,
    verificationStatus: 'operator_verified',
    location: 'Adyar, Chennai',
    peopleAffected: 4,
  },
  action: {
    id: 'action-1',
    title: 'Request water rescue',
    detail: 'Rescue swimmers or a boat crew.',
    ownerRole: 'Field operations',
    timeframe: 'Immediately',
  },
};

describe('dispatch webhook', () => {
  test('is disabled when no URL is configured and makes no request', async () => {
    let calls = 0;
    const dispatcher = createDispatcher({
      url: null,
      secret: null,
      fetchImpl: (() => {
        calls += 1;
        return Promise.resolve(new Response('{}'));
      }) as unknown as typeof fetch,
    });

    expect(dispatcher.enabled).toBe(false);
    const result = await dispatcher.send(PAYLOAD);
    expect(result).toEqual({ configured: false, ok: false, status: null, error: null });
    expect(calls).toBe(0);
  });

  test('signs the exact body with HMAC-SHA256 and identifies the event', async () => {
    let captured: { url: string; init?: RequestInit } | null = null;
    const secret = '0123456789abcdef';
    const dispatcher = createDispatcher({
      url: 'https://dispatch.example/hook',
      secret,
      fetchImpl: ((input: string | URL | Request, init?: RequestInit) => {
        captured = {
          url: typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
          init,
        };
        return Promise.resolve(new Response('accepted', { status: 202 }));
      }) as unknown as typeof fetch,
    });

    const result = await dispatcher.send(PAYLOAD);
    expect(result).toEqual({ configured: true, ok: true, status: 202, error: null });

    const body = captured!.init!.body as string;
    const headers = captured!.init!.headers as Record<string, string>;
    expect(captured!.url).toBe('https://dispatch.example/hook');
    expect(headers[EVENT_HEADER]).toBe('action.approved');
    expect(headers[SIGNATURE_HEADER]).toBe(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
    expect(headers['content-type']).toBe('application/json');
    expect(JSON.parse(body)).toEqual(PAYLOAD);
    // The signature must not be the secret itself.
    expect(headers[SIGNATURE_HEADER]).not.toContain(secret);
  });

  test('can operate without a secret, still reporting success', async () => {
    const dispatcher = createDispatcher({
      url: 'http://127.0.0.1:9999/hook',
      secret: null,
      fetchImpl: (() => Promise.resolve(new Response(''))) as unknown as typeof fetch,
    });
    const result = await dispatcher.send(PAYLOAD);
    expect(result.ok).toBe(true);
    expect(result.configured).toBe(true);
  });

  test('a non-2xx response is reported with its status and never throws', async () => {
    const dispatcher = createDispatcher({
      url: 'https://dispatch.example/hook',
      secret: '0123456789abcdef',
      fetchImpl: (() => Promise.resolve(new Response('down', { status: 503 }))) as unknown as typeof fetch,
    });

    const result = await dispatcher.send(PAYLOAD);
    expect(result).toEqual({ configured: true, ok: false, status: 503, error: 'HTTP 503' });
  });

  test('a transport failure is returned as an error, not an exception', async () => {
    const dispatcher = createDispatcher({
      url: 'https://dispatch.example/hook',
      secret: null,
      fetchImpl: (() => Promise.reject(new Error('socket hang up'))) as unknown as typeof fetch,
    });

    const result = await dispatcher.send(PAYLOAD);
    expect(result.ok).toBe(false);
    expect(result.status).toBeNull();
    expect(result.error).toBe('socket hang up');
  });

  test('the signature helper is deterministic for the same body', async () => {
    const first = await signPayload('secret-key-0123456789', '{"a":1}');
    const second = await signPayload('secret-key-0123456789', '{"a":1}');
    expect(first).toBe(second);
    expect(first).not.toBe(await signPayload('secret-key-0123456789', '{"a":2}'));
  });
});
