# Testing strategy and results

## 1. Approach

The suite is layered so a failure points at one boundary:

| Layer | Tool | What it proves |
|---|---|---|
| Unit | `bun test` | Priority maths, extraction heuristics, sanitisation, verification rules, password/session primitives, image sniffing |
| Contract | Zod + unit | Model output and client payloads cannot enter the domain malformed |
| Integration (API) | Hono `app.fetch` + in-memory SQLite | Real routes, middleware, SQL, cookies, CSRF, rate limits — no network, no port |
| End-to-end smoke | `scripts/smoke.ts` against a running server | Built client + HTTP + cookie/CSRF + full coordinator journey |
| Accessibility | axe-core on server-rendered DOM | No serious/critical WCAG A/AA violations in key screens |
| Static types | `tsc --noEmit` (strict) | Type safety across client, server, scripts and tests |
| Static analysis | ESLint 9 (type-aware, React hooks, jsx-a11y) | Floating promises, misused JSX handlers, hook misuse, accessibility and unsafe-pattern regressions; zero warnings allowed |
| Build | `vite build` | The client actually compiles and bundles |
| CI | GitHub Actions | Audit → lint → typecheck → coverage-reporting tests → build → live smoke journey on every push and pull request |

Client and provider suites share one harness (`tests/support.ts`): a single happy-dom bridge, one fetch stub with call capture, and no per-suite copies.

There is no mocking of the database or of HTTP: API tests exercise the same `createServerContext` graph as production,
with an injected clock and a fetch stub so results are deterministic and offline.

## 2. Inventory (386 tests, 1,370 assertions)

| Suite | Tests | Representative cases |
|---|---:|---|
| `tests/api.test.ts` | 33 | auth/401/403, CSRF, foreign origin, intake validation, markup neutralisation, corroboration end-to-end, pagination, filtering, SQL-injection attempt, metrics, approve → dispatch, cross-incident IDOR, operator verification, signals auth, rate limiting, oversized body, generic 500, bare `/api` JSON 404 |
| `tests/verification.test.ts` | 17 | area token matching, completeness pass/warn/fail, photo-only report stays unverified, unverified without independent source, signal corroboration, live rainfall pass, dry-weather caution, all-clear contradiction, duplicate severity warning, unavailable weather, confidence/status derivation, only explicit counter-evidence is conflicting |
| `tests/api-edge.test.ts` | 44 | malformed bodies, generic 500 that leaks no internals, login throttling, re-analysis, action completion and blocking, photo intake (PNG/WebP/mismatch/structurally invalid base64), provider outages (Gemini and weather), corrupt JSON columns, pagination/audit/signal boundaries, duplicate detection, metrics windows |
| `tests/auth-service.test.ts` | 9 | bootstrap idempotency and email normalisation, distinct session tokens, expiry boundary, revocation, expired-session purge |
| `tests/config.test.ts` | 19 | environment defaults, production cookie/HSTS config, boolean/port/rate-limit/seed/origin parsing, invalid values fail fast, log-level validation |
| `tests/db.test.ts` | 13 | idempotent migration, schema tables, reset, foreign keys, unique emails, JSON degradation, LIKE escaping, repository metrics and ordering, audit integrity tolerance |
| `tests/client-lib.test.ts` | 16 | relative/absolute formatting, confidence clamping, label and tone mapping, per-route document titles, CSRF-aware fetch, error envelope mapping, 401 handling, network failure propagation, route/method contract for every endpoint wrapper |
| `tests/client-hooks.test.tsx` | 11 | hash router (default route, navigation, no duplicate history entry), dictation (unsupported browser, interim results ignored, permission denial, unmount stops the microphone), auth provider (session bootstrap + CSRF install, 401 sign-out, logout failure handling, misuse outside the provider) |
| `tests/client-components.test.tsx` | 16 | action decisions (approve, block requires a reason, failure announced, completion), signal form (trim/mapping, server field errors), intake (empty report blocked, text submission + receipt, rejected report keeps the text), sign-in (failure stays, success navigates), triage confirmation (focus moves to the destructive button, cancel returns focus to the select), render error boundary (recoverable page, structured log, healthy children untouched) |
| `tests/ui-primitives.test.tsx` | 5 | busy-button announcement, labelled card vs unlabelled, field hint/error association, alert vs status roles, loading/error/empty/stat markup |
| `tests/dispatch.test.ts` | 6 | outbound dispatch signing, disabled default, non-2xx, transport failure |
| `tests/security.test.ts` | 18 | PBKDF2 hashing and wrong-password rejection, malformed/tampered hashes fail closed, session hashing at rest, cookie attributes, cookie parsing (including malformed percent-encoding), rate-limiter budget recovery and bounded bucket map, image magic bytes, MIME allow-list, decoded-size limit, empty payload |
| `tests/gemini.test.ts` | 8 | provider transport: key in a header (not the URL), response schema/temperature, image inline data, retry on 503, no retry on 400, safety block, non-JSON response, empty candidate |
| `tests/weather.test.ts` | 4 | snapshot parsing, disabled no-op, cache TTL, failure and malformed-response degradation |
| `tests/live-signals.test.ts` | 8 | XML entity/item parsing and limits, GDACS + TfL mapping, provider errors, cross-feed dedupe, failing-feed isolation, disabled no-op, sync route auth/CSRF |
| `tests/hardening.test.ts` | 4 | per-account login throttle across changing IPs, email-case variants sharing one budget, independent account budgets, per-operator mutation budget |
| `tests/integrity.test.ts` | 4 | real-database concurrency: 12 simultaneous intakes end with `verifyChain().ok === true`; 16 simultaneous appends neither fork nor drop entries; a simulated audit failure rolls the report back; a successful report commits with exactly four audit rows |
| `tests/mfa.test.ts` | 7 | RFC 6238 vector, encrypted secret at rest, enrolment re-auth, single-use challenge, wrong/expired/locked codes, concurrent replay of one code (exactly one session), recovery-code one-time use, password+code removal, 401/403/503 boundaries |
| `tests/rate-limit-shared.test.ts` | 4 | two instances share one budget, window reset, hashed keys (no email at rest), 20 concurrent increments admit exactly 5, backend failure falls back locally instead of disabling |
| `tests/responders.test.ts` | 3 | anonymous denial, coordinator-only writes, validation (verified needs a source, invalid category), case-insensitive duplicate 409, search/filter, audit entry, sample rows cannot be promoted |
| `tests/encryption.test.ts` | 6 | AES-GCM round trip, tamper and wrong-key rejection, rotation with a previous key, missing key disables safely, report text stored as ciphertext, plaintext legacy rows migrated in place |
| `tests/static-assets.test.ts` | 6 | SPA shell, immutable hashed assets, missing-asset 404, navigation fallback, encoded traversal refusal, missing build directory |
| `tests/extractor.test.ts` | 13 | Gemini disabled without key, key in header not URL, structured-output request, retry once on 500, no retry on 400, safety block/non-JSON handling, photo inline data, engine selection, schema-invalid fallback, provider-error fallback, prompt sanitisation, prompt-injection instruction, unknown headcount nullable in the response schema |
| `tests/heuristic.test.ts` | 10 | messy flood report, medical emergency, unknown facts stay unknown, traffic/fire/utility classification, count parsing (numeric/word/"family of"), markup stripping, photo-only placeholder, normalisation |
| `tests/priority.test.ts` | 6 | band boundaries, log scale cap, S1 for critical life threat, conflicting evidence penalty, factor sum, unknown headcount |
| `tests/sanitize.test.ts` | 5 | whitespace, control characters/markup, length ceiling, PII redaction, ordinary numbers preserved |
| `tests/incident-mapper.test.ts` | 7 | row → summary/detail mapping, extraction rebuild for re-analysis, omitted optional coordinates, life-threat boolean, empty JSON arrays |
| `tests/client-pages.test.tsx` | 22 | queue loading/success/error/retry/refresh/empty/filters/debounce/pagination, incident loading/render/failure, approval and rejection with CSRF, duplicate-submit prevention, status PATCH, re-analysis, operator verification, action completion, photo-only and fallback notes |
| `tests/a11y.test.tsx` | 8 | axe scans of login, intake, intake receipt, queue card, action controls, signal form, triage card and verification panel; **any** impact level fails the run, not only serious/critical |
| `tests/a11y-surfaces.test.tsx` | 5 | axe scans of the directory, account (enrolment/enabled/error) and MFA sign-in pages; any impact level fails; happy-dom cannot evaluate colour contrast |
| `tests/directory-page.test.tsx` | 8 | responder directory DOM: filters/search, verification source, coordinator-only writes, validation, duplicate 409, availability source requirement |
| `tests/account-page.test.tsx` | 7 | account/MFA DOM: enrolment, confirmation, recovery codes, removal, lockout notice, disable flow |
| `tests/login-mfa.test.tsx` | 5 | MFA sign-in step DOM: challenge prompt, verify, rejected code, recovery path, lockout |
| `tests/photo-attachment.test.tsx` | 13 | photo pipeline DOM: type/size rejection, base64 read, preview URL, replace revoke, unreadable file, reader failure, clear/reset, unmount, thumbnail, stale thumbnail discard, intake submit, remove |
| `tests/weather-check.test.ts` | 8 | fire supported by heat and by wind, calm fire caution, severe-rain structural support, high-wind traffic support, mild-weather caution, not-applicable hazard, provider returns nothing, weather disabled |
| `tests/d1-adapter.test.ts` | 3 | D1 parameter binding and metadata mapping (the deployed Worker adapter), idempotent migration, pre-intake table shape rebuilt child-before-parent |
| `tests/client-ip.test.ts` | 4 | trusted address header, spoofed forwarding headers stripped, `unknown` fallback, incoming request left untouched |

## 3. Results

```
bun run format:check → All matched files use Prettier code style
bun run lint         → 0 errors, 0 warnings (--max-warnings=0)
bun run typecheck    → 0 errors
bun test             → 386 pass, 0 fail (37 files, 1,370 assertions, ~24 s)
bun run test:coverage→ coverage gate passes (server 97.73%, client 99.27%, overall 98.21% / 95.63%)
bun run test:e2e     → 3 passed (Chromium: journey + full-page axe at 3 viewports)
bun run test:load    → 200 reports @ 20 concurrent: 59.2 req/s, p95 432 ms, 0 failures
bun run test:worker  → WORKER RUNTIME CHECK PASSED (workerd, D1 batch, env.ASSETS)
bun run build        → success (client 211.28 kB JS / 18.92 kB CSS, gzip 65.99 kB / 4.40 kB)
bun run test:smoke   → SMOKE PASSED (single-origin API + built SPA, cookies, CSRF, audit, cleanup)
live Gemini call     → engine: gemini, category: flood, 2 people, no fallback note (manual, with a real key)
live connector sync  → 30 signals inserted (15 GDACS, 15 TfL); a Jakarta flood report then corroborated by GDACS
```

`.github/workflows/ci.yml` runs the audit, lint, typecheck, tests and build on GitHub-hosted runners (Bun pinned to 1.4.2) for every push
to `main` and every pull request.

Coverage (`bun run test:coverage`): **98.2% lines / 95.6% functions** across `src`, `client` and `scripts`, and the run
fails if any area drops below its floor (`scripts/coverage-gate.ts` reads the lcov report, because Bun's own threshold is
per file and cannot express an area floor): `src/server` 96% lines / 93% functions, `src/shared` 97% / 95%, `client` 88%
/ 80%. Measured: server 97.7% / 96.7%, shared 97.2% / 100%, client 99.3% / 93.7%. Core server
modules are at or near 100% lines (`intake.ts`, `heuristic.ts`, `extractor.ts`, `prompt.ts`, `session.ts`,
`validate.ts`, `audit.repository.ts`, `actions.repository.ts`, `security.ts`, `live-signals.ts` at 99.1%, `gemini.ts` at
100%), `client/lib/api.ts` and `client/components/ui.tsx` are at 100% lines, and the client hooks are at 98–100%
(`useHashRoute`, `useAuth`, `useDictation`). The remaining uncovered client lines are the branches that need a real browser: the Web Speech constructor itself (the
hook's state machine around it is exercised with a fake recognition object). The photo pipeline is now exercised by
`tests/photo-attachment.test.tsx` against happy-dom's `FileReader`.

## 4. Failures found and fixed during development

The suite is not decorative — these were genuine defects it exposed:

1. **SPA responses had no CSP or security headers.** Middleware set headers through Hono's prepared headers, which are
   dropped when a handler returns a raw `Response`. Found by the smoke test; fixed by applying headers to the final
   response object. Re-verified with `curl -I` and the smoke run.
2. **Flood reports were classified as “other”.** The lexicon missed phrasings like “water is rising” and “water
   entering homes”. Found by the heuristic and API suites; patterns extended and re-run.
3. **A 12-digit national ID was reported as a phone number**, so the identifier redaction never applied. Fixed by
   ordering the identifier rule before the phone rule.
4. **Two reports of the same event with different severities were marked “conflicting”.** That is scale uncertainty,
   not a contradiction, and would have downgraded real incidents. Rule changed to a warning; unit and API tests
   updated and re-run.
5. **`/api/unknown` returned the SPA HTML with a 200** because the catch-all matched before the API 404. Found by
   the API suite; an explicit `/api/*` JSON 404 was added.
6. **`client/` was never in the TypeScript project** (only pulled in transitively by tests), so parts of the UI were
   not typechecked. Found by enabling ESLint's project service; `client` was added to `tsconfig.json` and the whole UI
   typechecks clean.
7. **Three pages triggered cascading renders** (`react-hooks/set-state-in-effect`) by calling `setState('loading')`
   inside an effect. Loading is now derived from the request key, and fetches only set state in promise callbacks —
   no rule suppression. Lint and the live UI were both re-verified.
8. **A control-character regex and a misleading character class** were replaced with explicit code-point filters and
   Unicode property escapes (`\p{L}\p{N}`) rather than silencing the rules.
9. **The queue's incident cards used `h3` directly under the page `h1`**, skipping a heading level for screen-reader
   navigation. Found only after the axe gate was tightened to fail on every impact level (it had passed as a *moderate*
   finding); the card title is now an `h2` styled by class, so nothing visual changed.
10. **A photo-only report was labelled “conflicting”** because any failed check counted as a contradiction. Missing
   facts are uncertainty, not counter-evidence: only a failing corroboration check can now produce `conflicting`, and
   completeness failure yields `unverified`. Found while reading the live queue; covered by a unit test and confirmed
   by re-analysing the stored incident through the API (`conflicting` → `unverified`).

## 5. Interpretation notes

- `vitest`/`jest` are not used: Bun's runner covers every layer here with less configuration.
- The accessibility scan is component-level (jsdom-like DOM via happy-dom). It catches labelling, role, contrast-token
  and heading problems but cannot replace a manual screen-reader pass — that remains a documented gap.
- The Gemini client is tested against a stubbed transport so the suite runs without credentials. The live path was
  verified manually once against the real API (`gemini-3.5-flash-lite`) on 2026-12-04: a Hinglish flood report stored
  `engine: gemini`, `engineNote: null`; the 2.5 model family is retired for new keys, so that verification is also why
  the default model moved to 3.5.
- Weather tests use injected snapshots; the live Open-Meteo call was verified manually through the running server
  (real `0.0 mm/h, 15 km/h, 27 °C` returned for Chennai).

## 6. How to run

```bash
bun install
bun run typecheck
bun test
bun test --coverage
bun run build
bun run seed && bun run start   # in one terminal
bun run test:smoke              # in another
bun run test:e2e                # Playwright; starts its own isolated server
bun run test:worker             # wrangler dev on workerd, D1 + static assets
```

The two new checks are deliberately separate from `bun test`: the Playwright
journey needs a browser and a running server, and the Worker check needs the
workerd runtime. `.e2e.ts` is outside Bun's test discovery on purpose.

`test:smoke` accepts `BASE_URL`, `SMOKE_EMAIL` and `SMOKE_PASSWORD`.
