# Security model

This document describes what is protected, how, and what is knowingly not covered. It is written to be checked
against the code, not taken on trust.

## 1. Assets and trust boundaries

| Asset | Why it matters | Where it lives |
|---|---|---|
| Report content | May contain names, phone numbers, addresses, medical details | `incidents.raw_text`, `incidents.redacted_text` |
| Operator credentials | Account takeover would expose all reports and allow dispatch | `users.password_hash` |
| Sessions | Equivalent to the password while valid | `sessions.token_hash` + HttpOnly cookie |
| Audit trail | Explains and defends every dispatch decision | `audit_log` |
| AI key | Billable provider credential | `GEMINI_API_KEY` (environment only) |

Trust boundaries: **public internet → intake** (untrusted, rate limited), **operator browser → console** (authenticated,
CSRF-checked), **server → Gemini/Open-Meteo/GDACS/TfL** (outbound, treated as untrusted responses), **feed or model
output → domain** (sanitised, schema-validated where structured, never executed).

## 2. Controls

### Authentication

- Passwords are hashed with **PBKDF2-HMAC-SHA256** (100,000 iterations, 16-byte random salt, 64-byte key) through
  WebCrypto, which is available in both Bun and Workers. The stored format is `pbkdf2$iterations$salt$hash`, so the
  work factor can be raised later without invalidating existing passwords.
- The iteration count read from the database is bounded (1,000–1,000,000) before use, so a tampered row cannot demand
  unbounded work.
- Verification compares the derived key in constant time; malformed/truncated hashes fail closed.
- Unknown emails still perform a dummy PBKDF2 comparison, so response timing does not reveal account existence.
- Login errors are identical for unknown user and wrong password (`401 invalid_credentials`).
- Login attempts are rate limited **per client address** (10 per 5 minutes) **and per account** (30 per 5 minutes), so a
  distributed credential-stuffing attempt on one mailbox is throttled even when every request has a new source IP.
- No registration endpoint: operators are provisioned by the seed script or an administrator.

### Sessions and CSRF

- 256-bit random token; only `sha256(token)` is stored (`sessions.token_hash`), so a database leak doesn't yield
  usable sessions.
- Cookie: `HttpOnly; SameSite=Strict; Path=/; Max-Age`, `Secure` in production (or when `COOKIE_SECURE=true`).
- Sessions are server-side and deleted on logout and on expiry; an hourly sweep removes expired rows.
- Mutations require `x-csrf-token` equal to the session's token (constant-time comparison) **and** pass an Origin
  check: same-origin, or a configured allow-list. Requests without an Origin header (CLI clients) still need the token.
- Cookies are never readable by JavaScript, and no token is stored in `localStorage`.

### Two-factor authentication

Operator accounts can enrol TOTP (RFC 6238, SHA-1, 6 digits, 30 s). The password step returns a single-use challenge
instead of a session, so a stolen password alone is not a login. Controls:

- the shared secret is AES-256-GCM encrypted with `DATA_ENCRYPTION_KEY`; without a key, enrolment returns `503` rather
  than storing a plaintext secret, and existing MFA accounts cannot verify (fail closed);
- the secret and recovery codes are returned exactly once, and recovery codes are stored as SHA-256 hashes;
- challenges are stored hashed, expire after `MFA_CHALLENGE_TTL_SECONDS`, lock after five failed attempts, and are
  consumed with a conditional UPDATE — concurrent verifications cannot both win;
- TOTP replay is blocked by a compare-and-swap on the highest accepted time step, so the same code cannot open two
  sessions even through two simultaneous challenges;
- enrolment requires the current password and a confirmed code; removal requires the password **and** a current code; a
  stolen session cannot add or drop a second factor;
- both verification steps are rate limited on the shared backend (20/IP/5 min for verification, the account budget for
  login).

### Shared rate limiting

Every address, account, endpoint and per-operator budget is a row in `rate_limits`, updated with one atomic UPSERT, so
multiple application instances against the same database enforce one budget. Keys are SHA-256 hashed before storage, so
an email never sits in the counters table, and keys are never logged. If the store is unavailable the limiter falls back
to the previous bounded in-process limiter — protection continues (degraded), it is never disabled — and `/api/health`
reports `security.rateLimits: degraded-local` so operations can alert.

### Sensitive data at rest

Report raw text (the field that can contain unredacted PII) is encrypted with AES-256-GCM before insert when
`DATA_ENCRYPTION_KEY` is set. Ciphertext is versioned (`v1.<iv>.<ciphertext>`), authenticated with associated data, and
decrypted on the repository read path; only the detail/re-analysis/dedupe reads need it, so filtering and ordering still
use plaintext columns. Keys live in the environment, never in the database or source. `DATA_ENCRYPTION_KEY_PREVIOUS`
allows a rotation window. Existing plaintext rows are encrypted in place during startup migration (idempotent), and
plaintext passthrough keeps a rollback to an older build readable. Passwords remain PBKDF2 hashes, never reversible
ciphertext.

### Authorization

- Public: `POST /api/incidents`, `GET /api/health`, `POST /api/auth/login`.
- Everything else requires an authenticated session; the whole queue, audit trail and signals are operator-only.
- Object-level checks: `/api/incidents/:id/actions/:actionId/*` loads the action and rejects it (`404`) unless
  `action.incident_id === :id`, so an action id cannot be driven through another incident's URL.
- An action can only be decided while `proposed` and completed while `approved`; re-deciding returns `409`.
- Authenticated mutations carry a per-operator budget (`rateLimits.mutation`, 120/min), so a compromised session cannot
  hammer the write path; the limiter is the same bounded, in-process implementation as public intake.

### Input handling

- Every request body/query is parsed by a Zod schema (`src/shared/schemas/`); failures return field-level `422`.
- Text is stripped of control characters and HTML tags, whitespace-normalised and length-capped before storage.
- Headlines reject `<`, `>` and control characters outright (defence in depth on top of React's escaping).
- Signal source links are restricted to `http(s)`. A `javascript:` or `data:` URL would otherwise become a stored
  script link in the operator console.
- Query strings are typed and enumerated; `pageSize` is capped at 50.
- Images: declared MIME must be in the allow-list **and** the decoded bytes must match JPEG/PNG/WebP magic numbers;
  size is checked after decoding (≤ 4 MB); empty payloads are rejected.
- Request bodies over 6 MB are refused before parsing (`413`), and the runtime enforces the same cap
  (`Bun.serve({ maxRequestBodySize })`) so a chunked request without `Content-Length` cannot bypass it.
- Public intake is rate limited per client address (`RATE_LIMIT_INGEST_MAX`, default 20/min).
- Live connector items are parsed defensively: headlines/bodies pass through the same control-character and markup
  sanitiser, links are restricted to `http(s)`, and each row keeps the issuing authority's name and URL so it cannot be
  mistaken for an anonymous operator claim.

### SQL injection

- All values are bound parameters (`?` or `$name`). Only fixed SQL fragments are concatenated.
- Search uses `LIKE ? ESCAPE '\'` with `%`, `_` and `\` escaped in the term. A test feeds `' OR 1=1 --` and asserts the
  result is an empty match while the data remains intact.
- No dynamic table/column names are derived from input.

### XSS

- React escapes all rendered values; there is no `dangerouslySetInnerHTML` anywhere.
- Stored model/user text is sanitised on write, so even non-React consumers (exports, future clients) cannot receive
  markup from these fields.
- CSP: production disallows inline scripts and styles; development relaxes `script-src`/`style-src` only because Vite's
  HMR injects an inline preamble. `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`.

### Sensitive data exposure

- API errors never include stack traces; unknown failures return a generic message plus a request id that matches the
  server log line.
- Logs contain event codes, ids and counts — never report bodies, passwords, cookies or API keys.
- The Gemini key is sent in `x-goog-api-key`, never in a URL, and is never echoed in errors.
- Derived text (`redacted_text`) removes phone numbers, emails and long identifiers so briefings can be shared.
- `raw_text` is returned only to authenticated operators, never in the public intake receipt.
- API responses are `Cache-Control: no-store`.
- The SQLite database is created owner-only (`0600`) on POSIX, since it holds report text and session hashes.
- Dependencies are pinned in `bun.lock` and audited in CI (`bun audit`); the review that introduced this step removed a
  critical happy-dom advisory and a zod resource-exhaustion advisory.

### Transport and headers

`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy`
(camera/geolocation/payment off, microphone limited to self for dictation), `Strict-Transport-Security` when cookies
are secure. Headers are applied to every response including static assets (a bug found by the smoke test and fixed).

### AI-specific risks

- **Prompt injection:** report text is wrapped in `<report>` delimiters and the system instruction states it is
  untrusted data that must never be followed. Only JSON matching the extraction schema is accepted.
- **Hallucinated facts:** unknown counts stay `null`, and requirements in the prompt forbid invention. The UI shows
  "unknown" instead of a plausible number.
- **Model-driven harm:** the model cannot choose severity ranking, verification outcome or actions; those are code.
  Nothing is dispatched without a human approval recorded in the audit log.
- **Provider outage:** fails closed to the deterministic extractor with an operator-visible note and an audit entry.

### Auditability

`audit_log` records intake, extraction (with engine + note), assessment (check outcomes), proposed actions, status
changes, verification decisions and action decisions with actor, timestamp and detail. The repository exposes only
`append` and `list` — no update or delete path exists in code.

Each row is hash-chained: `hash = SHA-256(prev_hash, id, entity, entity_id, event, actor, detail, at)` in insertion
order. `GET /api/audit/integrity` (operator-only) re-walks the chain and reports the first break; rows written before the
chain existed are reported as `legacy`, not silently trusted. This makes out-of-band edits detectable, though it is not
a signature and a writer who rewrites the whole chain can still forge it.

Chain consistency is enforced, not hoped for. A unique index on `prev_hash` means two writers that read the same head
cannot both commit a child: the loser gets a constraint failure and retries from the new head (`appendMany`), so the
chain cannot fork or silently drop an entry. In one process an async queue also serialises writers, which removed the
retry storms seen under load. An intake's report, signal links, actions and audit entries commit as **one**
`Db.batch` — `BEGIN IMMEDIATE`/`COMMIT` on SQLite, the atomic `batch()` API on D1 — so a failure leaves neither a report
without a trail nor a trail without a report.

Dispatch receipts are replay-protected in durable storage: `dispatch_receipts.delivery_id` is the primary key and the
consuming INSERT *is* the check, so a replayed or concurrent body returns `409 receipt_replayed` and the audit trail
gains exactly one `dispatch.acknowledged` entry.

## 3. Evidence

| Control | Automated evidence |
|---|---|
| Password hashing, salt, timing-safe compare | `tests/security.test.ts` |
| Session token hashing, cookie attributes, revocation | `tests/security.test.ts`, `tests/api.test.ts` |
| CSRF required, wrong token rejected | `tests/api.test.ts` |
| Foreign Origin refused | `tests/api.test.ts` |
| Anonymous queue access refused | `tests/api.test.ts` |
| Cross-incident action access refused | `tests/api.test.ts` |
| SQL injection attempt is inert | `tests/api.test.ts` |
| Markup neutralised before storage | `tests/api.test.ts`, `tests/sanitize.test.ts` |
| Image sniffing, size limits, MIME allow-list, structurally invalid base64 is a 422 | `tests/security.test.ts`, `tests/api-edge.test.ts` |
| Security headers, no-store, generic 500s | `tests/api.test.ts`, `scripts/smoke.ts` |
| Prompt-injection instruction present; sanitised provider input | `tests/extractor.test.ts` |
| Password work factor encoded and bounded; legacy hashes verify | `tests/security.test.ts` |
| `javascript:`/`data:` source URLs rejected | `tests/api.test.ts` |
| Known vulnerable dependencies | `bun audit` (0 vulnerabilities; CI step) |
| Session expiry boundary, revocation and purge | `tests/auth-service.test.ts` |
| Provider outage fallback (Gemini, weather) never blocks intake | `tests/api-edge.test.ts` |
| Corrupt or wrongly-typed JSON columns degrade safely | `tests/db.test.ts`, `tests/api-edge.test.ts` |
| Config refuses weak seed passwords and invalid limits | `tests/config.test.ts` |
| Dispatch webhook signs the exact body and never blocks approval | `tests/dispatch.test.ts`, `tests/api-edge.test.ts` |

## 4. Residual risks and limitations

1. **Rate limiting is in-process.** Behind multiple instances it must move to a shared store. Also keyed by socket
   address; behind a reverse proxy, all traffic shares one bucket unless the proxy is configured to pass the real client
   IP — the app deliberately ignores client-supplied `X-Forwarded-For`. Deployment guidance covers this.
2. **No MFA, SSO or account lockout** beyond rate limiting. No password reset flow.
3. **Single role.** Every operator is a coordinator with full access; no organisation scoping yet.
4. **Audit log is append-only by convention**, not cryptographically chained. A database administrator could alter it.
5. **SQLite file is unencrypted at rest.** Disk-level encryption or a managed database is required for real PII.
6. **Photos are processed, not persisted.** That avoids storing sensitive images, but there is no evidence archive.
7. **No SBOM or automated upgrade PRs.** `bun audit` now fails CI on known advisories, but nothing schedules dependency
   upgrades; do that quarterly or enable Dependabot in the hosting repository.
8. **Development CSP allows inline script/style** for HMR. Production must be deployed with `APP_ENV=production`.
9. **Report content is stored verbatim for operators** (after sanitisation). Retention policy, legal basis and access
   reviews are deployment responsibilities.
10. **Gemini output is validated but still model-generated.** Operator verification exists precisely because a model
    can be wrong.
11. **Rate-limit identity trusts a header set by the entrypoint.** `src/server/index.ts` overwrites `x-client-ip` on
    every request; the app is safe as shipped. Anything that mounts `app.fetch` directly (tests, another server,
    serverless adapter) must set that header itself, or clients can choose their own bucket. Do not expose the Hono app
    without the entrypoint's header handling.
12. **The body cap bounds but does not eliminate parsing cost.** 6 MB of JSON is still work; the public intake and login
    endpoints are rate limited, but a distributed client can consume CPU. A CDN/WAF in front is the deployment answer.
13. **Session cookies are not bound to a device or IP and lack the `__Host-` prefix.** A stolen cookie can be replayed
    until expiry or logout; names are kept for compatibility with the seeded demo. Shorten `SESSION_TTL_HOURS` and
    terminate TLS at a proxy that strips inbound cookies on unrelated paths.
14. **No MFA, SSO, account lockout or password reset.** Rate limiting is the only brute-force brake. Add MFA before
    exposing the console to the public internet.
15. **Legacy password hashes keep the old work factor until the password changes.** There is no password-change flow in
    this prototype, and hashes are not upgraded on login; a future account-management endpoint should re-hash on
    successful sign-in.
16. **The optional dispatch webhook is an outbound request to an administrator-configured URL.** It is HMAC-signed and
    only fires after a human approval, but the receiver must verify the signature and apply its own access control;
    use HTTPS and a dedicated secret. Payloads contain incident facts and the action, never the raw reporter text or
    contact details.

## 5. Review log

A full review (December 2026) covered authentication, authorization, input validation, SQL, uploads, secrets, headers
and dependencies. Verified findings and their disposition:

| Finding | Disposition |
|---|---|
| `happy-dom@15` critical/high advisories (test-only DOM) | Upgraded to 21.0.4; `bun audit` now clean |
| `zod@3` memory exhaustion via oversized arrays (CVE-2023-54404) | Upgraded to 4.6.7; schemas rechecked under Zod 4 |
| `sourceUrl` accepted `javascript:`/`data:` (stored XSS in dev CSP) | Schema now accepts only `http(s)`; API test added |
| Content-Length-only body cap could be bypassed with chunked encoding | Runtime `maxRequestBodySize` cap added alongside the header check |
| Password hashing format was under-specified | PBKDF2-HMAC-SHA256 at 100,000 iterations is encoded in the hash (`pbkdf2$iterations$salt$hash`), bounded on read, and compared in constant time |
| Login throttling and mutation budgets did not cover a distributed or compromised-session attacker | Per-account login limiter added alongside the per-address one; the configured per-operator mutation limiter is now applied to every authenticated write route |
| Database file inherited the process umask | Owner-only (`0600`) on POSIX |
| CI never looked at dependency advisories | `bun audit` step added (fails the build) |
| Base64 that satisfied the schema alphabet but could not decode reached `atob` and produced a 500 | Decoding is wrapped; an undecodable upload is `422 invalid_photo`, with a regression test |

No SQL injection, IDOR, CSRF, path-traversal or secret-leak finding was reproducible: SQL is fully parameterised,
object access is checked against the owning incident, mutations require CSRF + Origin, static serving resolves and
confines paths, `.env` is excluded from the build, and a scan of `dist/` and source found no credentials (the only key
is in the git-ignored `.env`).
