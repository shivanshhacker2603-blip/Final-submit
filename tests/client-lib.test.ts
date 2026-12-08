import { afterEach, describe, expect, test } from 'bun:test';
import { ApiError, api, apiRequest, onUnauthorized, setCsrfToken } from '../client/lib/api';
import { installFetchStub } from './support';
import { bandTone, outcomeTone, OUTCOME_LABELS, severityTone, verificationTone } from '../client/lib/badges';
import {
  bandLabel,
  categoryLabel,
  confidencePercent,
  formatDateTime,
  formatRelative,
  pageTitle,
  severityLabel,
  titleCase,
  verificationLabel,
} from '../client/lib/format';

/**
 * The console's client layer: label/tone mapping (so colours cannot drift from
 * the server vocabulary) and the CSRF-aware fetch wrapper.
 */

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  setCsrfToken(null);
  onUnauthorized(null);
});

describe('formatting helpers', () => {
  test('relative timestamps cover the boundary values', () => {
    const now = Date.parse('2026-06-01T09:00:00.000Z');
    expect(formatRelative('2026-06-01T08:59:40.000Z', now)).toBe('just now');
    expect(formatRelative('2026-06-01T08:55:00.000Z', now)).toBe('5 min ago');
    expect(formatRelative('2026-06-01T07:30:00.000Z', now)).toBe('2 h ago');
    expect(formatRelative('2026-05-29T09:00:00.000Z', now)).toBe('3 d ago');
    expect(formatRelative('not-a-date', now)).toBe('not-a-date');
  });

  test('absolute timestamps fall back to the original string when unparseable', () => {
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('2026-06-01T09:00:00.000Z')).toContain('2026');
  });

  test('confidence is clamped and rounded for display', () => {
    expect(confidencePercent(-0.4)).toBe('0%');
    expect(confidencePercent(0.456)).toBe('46%');
    expect(confidencePercent(1)).toBe('100%');
    expect(confidencePercent(2)).toBe('100%');
  });

  test('labels come from the shared vocabulary for every enum value', () => {
    expect(categoryLabel('flood')).toBe('Flood / water');
    expect(severityLabel('critical')).toBe('Critical');
    expect(bandLabel('S1')).toBe('S1 · Immediate');
    expect(verificationLabel('operator_verified')).toBe('Operator verified');
    expect(titleCase('flood_warning-test')).toBe('Flood Warning Test');
  });

  test('every route gets a distinct, announced document title', () => {
    const titles = ['/incidents', '/incidents/abc', '/signals', '/report', '/login', '/nope'].map(pageTitle);
    expect(new Set(titles).size).toBe(titles.length);
    // The root is an alias of the queue, so it deliberately shares its title.
    expect(pageTitle('/')).toBe(pageTitle('/incidents'));
    expect(pageTitle('/signals')).toContain('Live signals');
    expect(pageTitle('/incidents/abc')).toContain('Incident detail');
    expect(pageTitle('/report')).toContain('Report');
  });
});

describe('badge mapping', () => {
  test('priority, severity and verification map to consistent tones', () => {
    expect(bandTone('S1')).toBe('critical');
    expect(bandTone('S2')).toBe('warning');
    expect(bandTone('S3')).toBe('info');
    expect(bandTone('S4')).toBe('neutral');

    expect(severityTone('critical')).toBe('critical');
    expect(severityTone('high')).toBe('warning');
    expect(severityTone('moderate')).toBe('info');
    expect(severityTone('low')).toBe('neutral');

    expect(verificationTone('corroborated')).toBe('success');
    expect(verificationTone('operator_verified')).toBe('success');
    expect(verificationTone('conflicting')).toBe('danger');
    expect(verificationTone('unverified')).toBe('neutral');
  });

  test('check outcomes map to readable labels and tones', () => {
    expect(OUTCOME_LABELS).toEqual({
      pass: 'Supported',
      warn: 'Caution',
      fail: 'Contradicted',
      unavailable: 'Not available',
    });
    expect(outcomeTone('pass')).toBe('success');
    expect(outcomeTone('warn')).toBe('warning');
    expect(outcomeTone('fail')).toBe('danger');
    expect(outcomeTone('unavailable')).toBe('neutral');
  });
});

describe('API client', () => {
  test('GET requests carry no CSRF token and target the /api prefix', async () => {
    setCsrfToken('csrf-value');
    const calls = installFetchStub(() => Response.json({ user: { id: '1' }, csrfToken: 'x' }));

    await apiRequest('/auth/me');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/auth/me');
    expect(calls[0]?.init?.credentials).toBe('same-origin');
    expect((calls[0]?.init?.headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
    expect((calls[0]?.init?.headers as Record<string, string>).accept).toBe('application/json');
  });

  test('mutations attach the CSRF token and JSON body', async () => {
    setCsrfToken('csrf-value');
    const calls = installFetchStub(() => Response.json({ ok: true }));

    await api.updateStatus('incident-1', 'resolved');

    expect(calls[0]?.init?.method).toBe('PATCH');
    expect((calls[0]?.init?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-value');
    expect((calls[0]?.init?.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ status: 'resolved' }));
  });

  test('path parameters are encoded rather than concatenated raw', async () => {
    const calls = installFetchStub(() => Response.json({ incident: {} }));
    await api.getIncident('a/b?c');
    expect(calls[0]?.url).toBe('/api/incidents/a%2Fb%3Fc');
  });

  test('a structured API error becomes an ApiError with code and field messages', async () => {
    installFetchStub(
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'validation_failed',
              message: 'Some fields need attention',
              fields: { text: 'Describe what is happening' },
            },
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    );

    const error = (await apiRequest('/incidents', { method: 'POST', body: {} }).catch(
      (value: unknown) => value,
    )) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.code).toBe('validation_failed');
    expect(error.message).toBe('Some fields need attention');
    expect(error.fields.text).toBeDefined();
  });

  test('a plain-text or empty error body still produces a useful ApiError', async () => {
    installFetchStub(() => new Response('upstream boom', { status: 502 }));
    const error = (await apiRequest('/health').catch((value: unknown) => value)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(502);
    expect(error.code).toBe('request_failed');
    expect(error.message).toBe('Request failed with status 502');
  });

  test('401 responses trigger the unauthorized handler exactly once', async () => {
    let calls = 0;
    onUnauthorized(() => {
      calls += 1;
    });
    installFetchStub(
      () => new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Sign in' } }), { status: 401 }),
    );

    const rejection = await apiRequest('/incidents').then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejection).toBeInstanceOf(ApiError);
    expect(calls).toBe(1);
  });

  test('network failures propagate and non-JSON success bodies decode to null', async () => {
    globalThis.fetch = (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    const failure = await apiRequest('/health').then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('offline');

    installFetchStub(() => new Response('', { status: 204 }));
    expect(await apiRequest('/health')).toBeNull();

    installFetchStub(() => new Response('not json', { status: 200 }));
    expect(await apiRequest('/health')).toBeNull();
  });

  test('list queries serialise their URLSearchParams', async () => {
    const calls = installFetchStub(() => Response.json({ items: [], total: 0 }));
    await api.listIncidents(new URLSearchParams({ status: 'new', page: '2' }));
    expect(calls[0]?.url).toBe('/api/incidents?status=new&page=2');
  });
});

describe('API surface', () => {
  test('every endpoint wrapper targets its documented route and method', async () => {
    const calls = installFetchStub(() => Response.json({}));

    const cases: { label: string; run: () => Promise<unknown>; url: string; method: string }[] = [
      { label: 'logout', run: () => api.logout(), url: '/api/auth/logout', method: 'POST' },
      { label: 'me', run: () => api.me(), url: '/api/auth/me', method: 'GET' },
      { label: 'metrics', run: () => api.metrics(), url: '/api/metrics', method: 'GET' },
      { label: 'signals', run: () => api.signals(), url: '/api/signals?limit=50', method: 'GET' },
      { label: 'syncSignals', run: () => api.syncSignals(), url: '/api/signals/sync', method: 'POST' },
      {
        label: 'createSignal',
        run: () =>
          api.createSignal({
            kind: 'field',
            headline: 'Road blocked by a fallen tree',
            body: '',
            area: 'Adyar',
            category: null,
            severity: 'moderate',
            observedAt: '2026-06-01T09:00:00.000Z',
            sourceName: 'Ward officer',
          }),
        url: '/api/signals',
        method: 'POST',
      },
      {
        label: 'verify',
        run: () => api.verify('incident 1', true, 'Called the ward officer'),
        url: '/api/incidents/incident%201/verify',
        method: 'POST',
      },
      {
        label: 'reanalyse',
        run: () => api.reanalyse('incident-1'),
        url: '/api/incidents/incident-1/reanalyse',
        method: 'POST',
      },
      {
        label: 'audit',
        run: () => api.audit('incident-1'),
        url: '/api/incidents/incident-1/audit?limit=100',
        method: 'GET',
      },
      {
        label: 'decideAction',
        run: () => api.decideAction('incident-1', 'action-1', 'blocked', 'Crew unavailable'),
        url: '/api/incidents/incident-1/actions/action-1/decision',
        method: 'POST',
      },
      {
        label: 'completeAction',
        run: () => api.completeAction('incident-1', 'action-1'),
        url: '/api/incidents/incident-1/actions/action-1/complete',
        method: 'POST',
      },
      {
        label: 'submitReport',
        run: () => api.submitReport({ text: 'Water is rising', sourceType: 'text', voiceUsed: false, language: 'en' }),
        url: '/api/incidents',
        method: 'POST',
      },
    ];

    for (const testCase of cases) {
      calls.length = 0;
      await testCase.run();
      expect(`${testCase.label} ${calls[0]?.url} ${calls[0]?.init?.method ?? 'GET'}`).toBe(
        `${testCase.label} ${testCase.url} ${testCase.method}`,
      );
    }
  });
});
