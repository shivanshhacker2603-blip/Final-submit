import type { IncidentStatus, IntakeSource } from '../../src/shared/constants';
import type {
  ActionRecord,
  ApiErrorBody,
  AuditEntry,
  AuthSessionResponse,
  IncidentDetail,
  IncidentPage,
  IntakeReceipt,
  LiveSyncReport,
  LoginResponse,
  MfaStatus,
  MetricsResponse,
  ResponderRecord,
  SignalInput,
  SignalRecord,
} from '../../src/shared/schemas';

/** What the intake form sends; the server re-validates every field. */
export interface ReportDraft {
  text: string;
  sourceType: IntakeSource;
  /** Cumulative: dictation contributed text, even if the wording was edited. */
  voiceUsed: boolean;
  language: string;
  photo?: { mimeType: string; dataBase64: string };
  /** Bounded preview retained for verifier review; optional. */
  photoThumbnail?: { mimeType: string; dataBase64: string };
}

/** The detail page's state: the incident plus its audit trail, updated by mutations. */
export interface IncidentBundle {
  incident: IncidentDetail;
  audit: AuditEntry[];
}

/** Typed, CSRF-aware client for the console API. */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Reads the server's error envelope without trusting the payload's shape. */
function readErrorBody(payload: unknown): ApiErrorBody['error'] | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const body = (payload as Partial<ApiErrorBody>).error;
  if (typeof body !== 'object' || body === null || typeof body.message !== 'string') return null;
  return body;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;

  const response = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const text = await response.text();
  const payload = text ? parseJson(text) : null;

  if (!response.ok) {
    const error = readErrorBody(payload);
    if (response.status === 401) unauthorizedHandler?.();
    throw new ApiError(
      error?.message ?? `Request failed with status ${response.status}`,
      response.status,
      error?.code ?? 'request_failed',
      error?.fields ?? {},
    );
  }

  return payload as T;
}

export const api = {
  login: (email: string, password: string) =>
    apiRequest<LoginResponse>('/auth/login', { method: 'POST', body: { email, password } }),
  mfaVerify: (challengeToken: string, code: string) =>
    apiRequest<AuthSessionResponse>('/auth/mfa/verify', { method: 'POST', body: { challengeToken, code } }),
  mfaStatus: (signal?: AbortSignal) => apiRequest<MfaStatus>('/auth/mfa', signal ? { signal } : {}),
  mfaEnroll: (password: string) =>
    apiRequest<{ secret: string; otpauthUri: string }>('/auth/mfa/enroll', { method: 'POST', body: { password } }),
  mfaConfirm: (code: string) =>
    apiRequest<{ enabled: true; recoveryCodes: string[] }>('/auth/mfa/confirm', { method: 'POST', body: { code } }),
  mfaDisable: (password: string, code: string) =>
    apiRequest<{ enabled: false }>('/auth/mfa/disable', { method: 'POST', body: { password, code } }),
  listResponders: (params: URLSearchParams, signal?: AbortSignal) =>
    apiRequest<{ items: ResponderRecord[] }>(`/responders?${params.toString()}`, signal ? { signal } : {}),
  createResponder: (body: unknown) =>
    apiRequest<{ responder: ResponderRecord }>('/responders', { method: 'POST', body }),
  logout: () => apiRequest<{ ok: true }>('/auth/logout', { method: 'POST' }),
  me: () => apiRequest<AuthSessionResponse>('/auth/me'),
  metrics: (signal?: AbortSignal) => apiRequest<MetricsResponse>('/metrics', signal ? { signal } : {}),
  listIncidents: (params: URLSearchParams, signal?: AbortSignal) =>
    apiRequest<IncidentPage>(`/incidents?${params.toString()}`, signal ? { signal } : {}),
  getIncident: (id: string, signal?: AbortSignal) =>
    apiRequest<{ incident: IncidentDetail }>(`/incidents/${encodeURIComponent(id)}`, signal ? { signal } : {}),
  // Mutation responses carry the new incident *and* its audit trail, so the
  // page installs them instead of issuing two follow-up reads.
  updateStatus: (id: string, status: IncidentStatus) =>
    apiRequest<IncidentBundle>(`/incidents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { status },
    }),
  verify: (id: string, verified: boolean, note: string) =>
    apiRequest<IncidentBundle>(`/incidents/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      body: { verified, note },
    }),
  reanalyse: (id: string) =>
    apiRequest<IncidentBundle>(`/incidents/${encodeURIComponent(id)}/reanalyse`, { method: 'POST' }),
  audit: (id: string, signal?: AbortSignal) =>
    apiRequest<{ items: AuditEntry[] }>(
      `/incidents/${encodeURIComponent(id)}/audit?limit=100`,
      signal ? { signal } : {},
    ),
  decideAction: (incidentId: string, actionId: string, decision: 'approved' | 'blocked', note: string) =>
    apiRequest<{ action: ActionRecord } & IncidentBundle>(
      `/incidents/${encodeURIComponent(incidentId)}/actions/${encodeURIComponent(actionId)}/decision`,
      { method: 'POST', body: { decision, note } },
    ),
  completeAction: (incidentId: string, actionId: string) =>
    apiRequest<{ action: ActionRecord } & IncidentBundle>(
      `/incidents/${encodeURIComponent(incidentId)}/actions/${encodeURIComponent(actionId)}/complete`,
      { method: 'POST' },
    ),
  signals: (signal?: AbortSignal) =>
    apiRequest<{ items: SignalRecord[] }>('/signals?limit=50', signal ? { signal } : {}),
  syncSignals: () => apiRequest<LiveSyncReport>('/signals/sync', { method: 'POST' }),
  createSignal: (body: SignalInput) => apiRequest<{ signal: SignalRecord }>('/signals', { method: 'POST', body }),
  submitReport: (body: ReportDraft) => apiRequest<{ receipt: IntakeReceipt }>('/incidents', { method: 'POST', body }),
};
