# API reference

Base URL: same origin as the app (`http://127.0.0.1:8787` in production mode, proxied through Vite in development).
All payloads are JSON (`content-type: application/json`). API responses are `Cache-Control: no-store`.

## Authentication

1. `POST /api/auth/login` with `{ "email": "...", "password": "..." }`.
2. The response sets `lifeline_session` (`HttpOnly; SameSite=Strict; Path=/`, `Secure` in production) and returns
   `{ user, csrfToken }`.
3. Send the cookie on every request and `x-csrf-token: <csrfToken>` on every state-changing request.

Sessions are server-side and expire after `SESSION_TTL_HOURS` (default 12). Signing out deletes the session row.

```bash
curl -c cookies.txt -s -X POST http://127.0.0.1:8787/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"coordinator@lifeline.local","password":"…"}'
```

### Two-factor authentication

With MFA enabled, `POST /api/auth/login` returns `200 { "mfaRequired": true, "challengeToken": "…", "expiresInSeconds": 300 }`
and **no** session cookie. Complete it with:

```bash
curl -c cookies.txt -s -X POST http://127.0.0.1:8787/api/auth/mfa/verify \
  -H 'content-type: application/json' \
  -d '{"challengeToken":"…","code":"123456"}'
```

The response is the normal `{ user, csrfToken }` plus the session cookie. A recovery code (`XXXX-XXXX-XXXX-XXXX`) is
accepted in the same field, once. Wrong, expired, replayed or locked challenges return `401 mfa_invalid_code`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/auth/mfa` | session | `{ available, enabled, pending, recoveryCodesRemaining }` |
| `POST` | `/api/auth/mfa/enroll` | session + CSRF | `{ password }` → `{ secret, otpauthUri }` (secret shown once) |
| `POST` | `/api/auth/mfa/confirm` | session + CSRF | `{ code }` → `{ enabled, recoveryCodes }` (codes shown once) |
| `POST` | `/api/auth/mfa/disable` | session + CSRF | `{ password, code }` |

Without `DATA_ENCRYPTION_KEY`, `/api/auth/mfa` reports `available: false` and enrolment returns `503 mfa_unavailable`.

## Responder directory

Operator-readable, coordinator-writable. A verified entry requires `verificationSourceUrl`; availability other than
`unknown` requires `availabilitySource`. Seed rows use `verification_status = 'sample'` and cannot be promoted to
verified. Duplicates (case-insensitive name + region) return `409 duplicate_responder`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/responders?q=&category=&region=&verification=&limit=` | session | Search/filter |
| `POST` | `/api/responders` | coordinator + CSRF | Create; audited as `responder.created` |
| `PATCH` | `/api/responders/:id` | coordinator + CSRF | Update; audited as `responder.updated` |

## Error envelope

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Some fields need attention",
    "fields": { "text": "Describe what is happening" },
    "requestId": "0f1e…"
  }
}
```

| Status | Codes | Meaning |
|---|---|---|
| 400 | `http_error` | Malformed request body |
| 401 | `unauthorized`, `invalid_credentials` | Missing/expired session, or bad login |
| 403 | `forbidden`, `origin_not_allowed`, `csrf_failed` | Authorization/CSRF/origin failure |
| 404 | `not_found` | Unknown incident, action or endpoint |
| 409 | `conflict` | Invalid transition (e.g. action already decided) |
| 413 | `payload_too_large`, `photo_too_large` | Body or image over limit |
| 422 | `validation_failed`, `invalid_photo`, `unprocessable` | Field-level validation |
| 429 | `rate_limited` | Includes `Retry-After` |
| 500 | `internal_error` | Generic message + request id (details only in server logs) |

## Public endpoints

### `GET /api/health`

```json
{ "status": "ok", "time": "2026-06-01T09:00:00.000Z",
  "engine": { "geminiConfigured": false, "weatherEnabled": true } }
```

Use `engine.geminiConfigured` to know whether extraction is real Gemini or the labelled fallback.

### `POST /api/incidents` — intake

Rate limited per client address (`RATE_LIMIT_INGEST_MAX`). Request:

```json
{
  "text": "my uncle and 3 kids are stuck near Adyar bridge Chennai, water rising, need a boat",
  "sourceType": "text",            // "text" | "voice" | "photo"
  "language": "en",
  "photo": { "mimeType": "image/jpeg", "dataBase64": "…" }   // optional, ≤ 4 MB, JPEG/PNG/WebP
}
```

Rules: `text` ≤ 4000 chars; at least 8 characters unless a photo is supplied; photo-only reports are allowed.
Response `201`:

```json
{
  "receipt": {
    "id": "0b0a…",
    "title": "URGENT my uncle and 3 kids are stuck near Adyar bridge Chennai…",
    "summary": "…",
    "category": "flood",
    "severity": "critical",
    "priorityBand": "S1",
    "priorityScore": 84,
    "verificationStatus": "corroborated",
    "confidence": 0.78,
    "engine": "heuristic",
    "engineNote": "GEMINI_API_KEY is not configured, so the deterministic rule-based extractor was used.",
    "checks": [
      { "id": "completeness", "label": "Report completeness", "outcome": "pass", "detail": "…" },
      { "id": "signal_corroboration", "label": "Independent corroboration", "outcome": "pass", "detail": "…" },
      { "id": "live_weather", "label": "Live weather corroboration", "outcome": "warn", "detail": "…" },
      { "id": "duplicate_scan", "label": "Duplicate / contradiction scan", "outcome": "pass", "detail": "…" }
    ],
    "peopleAffected": 3,
    "locationText": "Adyar bridge Chennai",
    "actions": [{ "title": "Confirm escalation with emergency services", "ownerRole": "Duty coordinator", "timeframe": "Immediately" }],
    "duplicateSuspected": false
  }
}
```

`verificationStatus` values: `unverified`, `corroborated`, `conflicting`, `operator_verified`.
`conflicting` requires a failed `signal_corroboration` check, i.e. an independent source explicitly contradicting the
report. A failed `completeness` check means facts are missing and leaves the report `unverified`.
`outcome` values: `pass`, `warn`, `fail`, `unavailable`.

## Operator endpoints

### `GET /api/incidents`

Query: `status`, `band` (`S1`…`S4`), `category`, `search` (title/location), `page` (≥1), `pageSize` (1–50, default 20).

```json
{ "items": [ /* IncidentSummary */ ], "total": 42, "page": 1, "pageSize": 20, "totalPages": 3 }
```

Sorted by `priority_score DESC, created_at DESC`.

### `GET /api/incidents/:id`

Returns `{ "incident": IncidentDetail }` — every summary field plus `rawText` (operator-only original) and
`signalLinks[]` with `relation` (`corroborates` / `conflicts` / `context`).

### `PATCH /api/incidents/:id`

```json
{ "status": "acknowledged" }   // new | acknowledged | dispatched | resolved | duplicate
```

Returns the updated summary. Repeating the current status is a `409`.

### `POST /api/incidents/:id/verify`

```json
{ "verified": true, "note": "Called the ward officer; confirmed waist-deep water." }
```

Promotes to `operator_verified` (or reverts to `unverified`), recomputes priority (+15 when verified) and moves a
`new` incident to `acknowledged`.

### `POST /api/incidents/:id/reanalyse`

Re-runs the four checks with fresh signals and live weather. An existing `operator_verified` decision is preserved.
Returns `{ "incident": … }`.

### `GET /api/incidents/:id/audit?limit=100`

```json
{ "items": [
  { "id": "…", "entity": "incident", "entityId": "…", "event": "report.received",
    "actor": "system:intake", "detail": { "sourceType": "text" }, "createdAt": "…" }
] }
```

Events include `report.received`, `report.extracted`, `report.assessed`, `actions.proposed`, `status.changed`,
`verification.confirmed`, `verification.reopened`, `verification.rerun`, `action.approved`, `action.blocked`,
`action.completed`.

### `POST /api/incidents/:id/actions/:actionId/decision`

```json
{ "decision": "approved", "note": "Boat 2 dispatched" }   // or "blocked" (note required by the UI)
```

Only `proposed` actions can be decided (`409` otherwise). The action must belong to `:id` (`404` otherwise).
Approving dispatches the incident when it is still `new`/`acknowledged`. If the server was started with
`DISPATCH_WEBHOOK_URL`, an approval also POSTs a signed `action.approved` payload to that endpoint (see
[DEPLOYMENT.md](DEPLOYMENT.md)); delivery is audited as `dispatch.sent` or `dispatch.failed` and never changes the
decision's HTTP status.

### `POST /api/incidents/:id/actions/:actionId/complete`

Only `approved` actions can be completed. Returns the updated action.

### `GET /api/signals?limit=25`

`{ "items": [ /* SignalRecord */ ] }` newest first.

### `POST /api/signals`

```json
{
  "kind": "weather",              // weather | traffic | news | field
  "headline": "Red alert: heavy rainfall across coastal Tamil Nadu",
  "body": "120 mm expected in 24 hours.",
  "area": "Chennai Tamil Nadu",
  "category": "flood",            // or null
  "severity": "critical",
  "observedAt": "2026-06-01T08:00:00.000Z",
  "sourceName": "Regional Meteorological Centre",
  "sourceUrl": "https://…"        // optional
}
```

Signals are matched to new reports by shared area tokens within a 24-hour window.

### `POST /api/signals/sync`

Pulls the live connectors (GDACS humanitarian alerts and Transport for London road disruptions), sanitises each item and
inserts only URLs not already stored. Requires an operator session + CSRF token. One failing provider is reported in
`sources[].error` without failing the request or the other provider.

```json
{
  "enabled": true,
  "at": "2026-06-01T09:00:00.000Z",
  "inserted": 30,
  "sources": [
    { "id": "gdacs", "label": "GDACS humanitarian alerts", "fetched": 15, "inserted": 15, "skipped": 0, "error": null },
    { "id": "tfl", "label": "Transport for London road disruptions", "fetched": 15, "inserted": 15, "skipped": 0, "error": null }
  ]
}
```

A second call immediately afterwards returns `inserted: 0` (dedupe by `sourceUrl`). Set `LIVE_SIGNALS_ENABLED=false` to
make it a no-op returning `enabled: false`.

### `GET /api/metrics`

```json
{ "openIncidents": 3, "byBand": { "S1": 2, "S2": 1, "S3": 0, "S4": 0 },
  "pendingActions": 11, "verifiedShare": 0.5, "activeSignals": 4,
  "engine": { "geminiConfigured": false, "weatherEnabled": true } }
```

## Limits and headers

- Request body ≤ 6 MB; photo ≤ 4 MB (checked after decoding, not by header).
- Public intake and login are rate limited per address; login also has a per-account budget, and authenticated mutations
  have a per-operator budget. Exceeded limits return `429` with `Retry-After`.
- Security headers on every response: strict CSP (no inline script/style in production), `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`,
  `Permissions-Policy`, HSTS when `COOKIE_SECURE=true`, and `X-Request-Id` for support correlation.
