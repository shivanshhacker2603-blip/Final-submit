# Lifeline Bridge

**A bridge between human intent and complex response systems.** Messy, real-world reports — typed, dictated or
photographed — become structured, independently verified, human-approved action plans for disaster and civic response.

---

## 1. The problem

During a flood, fire or medical emergency, the hardest part is rarely the response itself: it is **intake**.

- A frightened person sends a voice note: *"my uncle and 3 kids are stuck on the first floor near Adyar bridge, water is
  rising, need a boat"*. That single sentence contains a location, a headcount, a hazard, vulnerable people, a need and
  an implied urgency — but it arrives as prose, in a chat app, addressed to nobody in particular.
- A coordinator receives hundreds of these alongside weather bulletins, traffic closures and social posts. Reports
  cannot be compared, counted, deduplicated or prioritised. Nothing can be audited afterwards.
- Worse, an unverified report can trigger a real dispatch and pull resources away from a confirmed emergency.

**Root cause:** a structural mismatch between unstructured human intent and systems that need structured, trustworthy
facts. The missing piece is not another form; it is a *trustworthy transducer* with verification and a human gate.

## 2. The solution

Lifeline Bridge is a working prototype of that transducer, built as an operations console with a public intake side.

```
 citizen report ─┐
 photo / voice ──┤   ┌───────────────┐   ┌────────────────────┐   ┌───────────────────┐
                 ├──►│ EXTRACT       │──►│ VERIFY             │──►│ PLAN & APPROVE    │
 weather signal ─┤   │ Gemini or     │   │ completeness       │   │ deterministic     │
 traffic signal ─┤   │ deterministic │   │ signal corroborate │   │ playbook → human  │
 news signal ────┤   │ fallback      │   │ live weather       │   │ approves / blocks │
 field update ───┘   └───────────────┘   │ duplicate/conflict │   └─────────┬─────────┘
                          schema-bound    └────────────────────┘             │
                          + PII redacted           │                        ▼
                                                   └──────────────► immutable audit trail
```

**Three design commitments make this more than a demo:**

1. **The model transduces; it never decides.** Gemini (or the offline extractor) only fills a strict schema. Severity
   ranking, verification and the action plan are deterministic, unit-tested code that an evaluator can audit.
2. **Verification is layered and explainable.** Every report shows four independent checks with reasons. Contradicting
   evidence is surfaced as *conflicting* — never averaged away into a confidence score.
3. **Nothing is dispatched without a human.** Actions are proposals. Approval records who decided, when and why.

## 3. What actually works

| Capability | Status |
|---|---|
| Public multimodal intake (text, dictation, photo) with validation and rate limiting | **Working** |
| Gemini extraction via the Generative Language REST API, schema-bound, with retry/timeout | **Working — verified live** with `gemini-3.5-flash-lite` |
| Deterministic offline extractor (category, severity, people count, location, needs, hazards, vulnerable groups) | **Working — this is the default when no key is set** |
| Live weather corroboration via Open-Meteo (keyless) | **Working; verified against the live API** |
| **Live traffic + humanitarian alerts** via Transport for London and GDACS (EU JRC), both keyless, deduplicated by source URL and attributed to the issuing authority | **Working; verified live — 15 GDACS alerts + 15 TfL disruptions ingested in one sync** |
| Manual signal intake (weather / traffic / news / partner) + area & time-window matching | **Working** |
| Four-layer verification with explicit contradictions | **Working** |
| Transparent priority score (0–100, S1–S4) with per-factor breakdown | **Working** |
| Deterministic response playbooks; approve / block / complete with audit trail | **Working** |
| Optional signed dispatch webhook for approved actions (HMAC-SHA256, delivery audited) | **Working when configured** |
| Operator accounts, server-side sessions, CSRF, origin guards, rate limits | **Working** |
| Responsive accessible console (WCAG 2.2 AA automated scan in CI) | **Working** |
| Automated tests: 348 across unit / integration / API / security / MFA / shared rate limiting / responder directory / field encryption / provider / connector / D1-adapter / DOM pages / accessibility / real-database integrity, plus 3 browser journeys and a workerd runtime check | **348 passing + E2E + worker check** |
| Lint + CI gate (audit, lint, typecheck, tests, build) | **Passing locally; workflow added** |
| SMS, telephony, email or push notifications | **Not implemented** |
| Multi-tenant organisations, custom roles, SSO | **Not implemented** |

### Honest notes about integrations

- **Gemini** is implemented against the real API (`generateContent`, structured output schema, abort timeout, one
  retry) and **was exercised live from this environment**: a live report returned `engine: gemini`, `engineNote: null`
  and a schema-valid extraction. Automated tests still use a stubbed transport so CI needs no key; without a configured
  key the app falls back to the offline extractor and *labels every incident* with the engine that produced it.
- **Open-Meteo** was exercised live: a Chennai flood report returned real conditions (`0.0 mm/h`, `15 km/h`, `27 °C`)
  and the check correctly reported a *caution* rather than confirmation.
- **GDACS and Transport for London** were pulled live from this environment: one sync inserted 30 signals (15 GDACS
  alerts, 15 TfL disruptions, each with its authority URL). Submitting a Jakarta flood report afterwards returned
  `verificationStatus: corroborated` with the detail *“1 independent signal(s) corroborate: GDACS (EU JRC) — Green
  flood alert in Indonesia.”* A second sync inserted 0, proving the URL dedupe.
- Demo data is created through the **real intake pipeline**, not inserted by hand. It is labelled as demo data in
  `scripts/seed.ts` and is safe to delete (`rm -rf data`).

## 4. Requirements mapping (summary)

| Problem-statement requirement | How it is met | Evidence |
|---|---|---|
| Accept unstructured, messy real-world input | Text, browser dictation, photos, and signal feeds | Live smoke test + `tests/api.test.ts` |
| "Anything": voice, traffic, weather, news, photos | Voice (Web Speech) and photo intake; **live** weather (Open-Meteo), traffic (TfL) and humanitarian news (GDACS) plus manual field signals drive verification | Intake page, `SignalsPage`, `services/live-signals/` |
| Instantly convert to structured data | One synchronous pipeline: sanitise → extract → verify → rank → plan | `tests/heuristic.test.ts`, `receipt` response |
| **Verified** output | Four independent checks + contradiction detection + operator verification | `tests/verification.test.ts` |
| **Life-saving actions** | Category-specific playbooks, S1 escalation, vulnerable-group support worker | `tests/api.test.ts` |
| Human accountability | Approval gate + append-only audit log | `tests/api.test.ts` (approval, audit) |
| Societal benefit | Public intake needs no account; no PII in derived text; evidence not hidden | `src/shared/sanitize.ts`, README §6 |

Full requirement-by-requirement audit, including gaps: **[docs/EVALUATION.md](docs/EVALUATION.md)**.

## 5. Tech stack and why

| Layer | Choice | Rationale |
|---|---|---|
| Runtime | **Bun 1.2+** | One toolchain for server, tests and bundling; fast native SQLite and TypeScript. Node 20+ can run the compiled server, but Bun is the supported target. |
| HTTP | **Hono 4** | Tiny, typed, Web-standard `Request`/`Response`. Lets the API be tested with `app.fetch()` and no socket. |
| Database | **SQLite (`bun:sqlite`)** with explicit SQL | Real persistence with zero infrastructure; single-writer model matches a single alert console. Prepared statements everywhere. |
| Validation | **Zod** | One schema shared by client, server and tests; errors map to field-level messages. |
| AI | **Gemini Generative Language REST** via `fetch` | No SDK dependency, explicit schema, timeouts, retries, and full control over the prompt. |
| Client | **React 18 + Vite** | Component reuse for the console, tiny dependency surface, production build served by the same origin (no CORS). |
| Styling | Hand-written CSS with tokens | No runtime CSS dependency; predictable contrast and focus behaviour. |
| Tests | `bun test` + `axe-core` + `happy-dom` | One runner for unit, API, security and accessibility checks. |
| Lint | **ESLint 9** (flat, type-aware) + `react-hooks` + `jsx-a11y` | Catches floating promises, misused JSX handlers, unnecessary assertions, control-character regexes, hook misuse and accessibility mistakes. Zero warnings allowed. |
| CI | **GitHub Actions** (`.github/workflows/ci.yml`) | Runs lint → typecheck → tests → production build on every push and pull request. |

## 6. Security posture (short version)

- PBKDF2-HMAC-SHA256 password hashing (100,000 iterations, per-user salt) with constant-time comparison; no account enumeration.
- Server-side sessions: 256-bit random token, **only its SHA-256 hash** is stored; `HttpOnly`, `SameSite=Strict`
  cookies; revocable on sign-out.
- CSRF: per-session token header **plus** Origin allow-list **plus** SameSite cookies (defence in depth).
- Every query is parameterised; only fixed SQL fragments are ever concatenated. `LIKE` wildcards are escaped.
- Strict CSP, `nosniff`, `frame-ancestors 'none'`, no-referrer, permissions policy, HSTS when cookies are secure.
- Input sanitisation (control characters, markup, length), PII redaction for derived text, image sniffing by magic
  bytes, 4 MB upload ceiling, 6 MB request ceiling.
- Rate limiting on public intake and login; generic 401s; generic 500s with a request id that matches the server log.
- Reports are readable only by authenticated operators; action ids are always re-checked against their parent incident.

Full threat model and residual risks: **[docs/SECURITY.md](docs/SECURITY.md)**.

## 7. Accessibility and UX

- Semantic landmarks, one `h1` per page, labelled form controls, visible `:focus-visible` rings, 44 px minimum targets.
- Status is never conveyed by colour alone: badges carry text (`S1 · Immediate`, `Contradicted`, `Supported`).
- Loading, empty, error and success states are explicit; destructive status changes ask for confirmation; blocking an
  action requires a reason.
- `prefers-reduced-motion` and forced-colours modes are honoured.
- Automated **axe-core** scans of the login, intake, queue card, action list and verification panel must pass with zero
  serious or critical violations (`tests/a11y.test.tsx`).

## 8. Quickstart

Prerequisites: **Bun 1.2+** (git Bash, PowerShell, macOS or Linux shell).

```bash
bun install
cp .env.example .env            # optional: add GEMINI_API_KEY
bun run seed                    # creates an operator + demo data through the real pipeline
bun run build                   # builds the client into dist/client
bun run start                   # http://127.0.0.1:8787
```

`bun run seed` prints the generated operator password **once**. For a repeatable demo, set `SEED_OPERATOR_EMAIL` and
`SEED_OPERATOR_PASSWORD` (12+ characters) in `.env` before seeding — and remove the password afterwards if this is not
a throwaway environment.

### Development with hot reload

```bash
bun run dev        # API on 8787 + Vite on 5173 (proxy keeps cookies same-origin)
```

Open <http://127.0.0.1:5173>. `bun run dev` pins the API port to 8787 so the proxy always has a target.

### Configuration

All settings live in `.env` (documented in `.env.example`) and are validated at boot by `src/server/config.ts`.

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | `development` / `production` / `test`; production enables strict CSP and Secure cookies |
| `PORT` | `8787` | HTTP port; `0` requests an ephemeral port and the real URL is logged |
| `DATABASE_PATH` | `./data/lifeline.sqlite` | SQLite file, created with its directory |
| `GEMINI_API_KEY` | empty | Enables Gemini extraction; empty uses the offline extractor and says so |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Model id (2.5 models are retired for new API keys) |
| `WEATHER_ENABLED` | `true` | Live Open-Meteo corroboration (keyless) |
| `LIVE_SIGNALS_ENABLED` | `true` | Enable the GDACS + TfL connector and the "Pull live feeds" action |
| `LIVE_FEED_TIMEOUT_MS` | `6000` | Per-feed outbound timeout; a slow provider never blocks the console |
| `DISPATCH_WEBHOOK_URL` | empty | Optional URL that receives approved actions as a signed JSON POST |
| `DISPATCH_WEBHOOK_SECRET` | empty | HMAC key for `x-lifeline-signature`; required if the webhook URL is set |
| `DATA_ENCRYPTION_KEY` | empty | 32-byte base64url/base64 or 64-hex AES-256-GCM key for report text and MFA secrets; also enables MFA enrolment |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | empty | Comma-separated decrypt-only keys used during a rotation window |
| `MFA_ISSUER` | `Lifeline Bridge` | Label shown by authenticator apps |
| `MFA_CHALLENGE_TTL_SECONDS` | `300` | Lifetime of a single-use second-factor challenge (60–900) |
| `SESSION_TTL_HOURS` | `12` | Session lifetime |
| `COOKIE_SECURE` | `false` (true in production) | Force `Secure` cookies |
| `ALLOWED_ORIGINS` | empty | Extra origins allowed for mutations |
| `RATE_LIMIT_INGEST_MAX` / `_WINDOW_MS` | `20` / `60000` | Public intake budget per client address |
| `SEED_OPERATOR_*` | empty | Bootstrap operator created at boot/seed |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

## 9. Tests

```bash
bun run format:check  # Prettier, enforced in CI
bun run lint          # ESLint (type-aware, React hooks, jsx-a11y), zero warnings allowed
bun run typecheck     # strict TypeScript, no emit, covers client + server + tests
bun test              # 348 tests: unit, integration, API, security, MFA, shared limiter, directory, encryption, provider, connector, D1 adapter, pages, accessibility
bun run test:coverage # tests + coverage gate: 98.1% lines / 95.2% functions, floors per area
bun run test:smoke    # end-to-end against a running server (see scripts/smoke.ts)
bun run test:e2e      # Playwright: public intake → queue → detail → approved action
bun run test:worker   # runs the deployed bundle on workerd via wrangler dev (D1 + ASSETS)
```

CI (`.github/workflows/ci.yml`) runs the dependency audit, Prettier check, lint, typecheck, tests and the production
build on every push and pull request, then boots the built server and runs the HTTP smoke journey.

The smoke script logs in, submits a messy report over HTTP, approves an action, and asserts the audit trail, the
CSRF refusal and the presence of security headers. It is the check that caught a real CSP gap on the SPA response.

Test inventory and results: **[docs/TESTING.md](docs/TESTING.md)**.

## 10. Project structure

```
src/shared/          domain vocabulary, zod contracts, priority engine, sanitisation (client+server+test)
src/server/
  app.ts             composition root: repos → services → routes, static SPA, error handling
  index.ts           Bun entrypoint, socket owner, client-IP injection, shutdown
  config.ts          validated, centralised environment configuration
  ai/                Gemini client, prompt + response schema, offline extractor, normaliser
  services/          intake pipeline, verification, weather, live GDACS/TfL connector, playbooks,
                     incident service, mapper
  http/              security headers, origin/CSRF/rate limits, static assets, validation helpers
  db/                schema.sql, migrations, repositories (one per aggregate)
  auth/              password hashing, session cookies, auth service
  http/              security headers, origin/CSRF/rate limits, validation helpers
  routes/            auth, incidents, signals
client/              React console: pages, components, API client, hash router, CSS tokens
tests/               348 automated tests + shared harness
e2e/                 one Playwright journey (isolated database, offline extraction)
scripts/             dev runner, seeder, smoke test, worker runtime check
eslint.config.js     lint rules (type-aware + hooks + accessibility)
.github/workflows/   CI: lint, typecheck, tests, production build
docs/                architecture, API, security, testing, deployment, evaluation
```

## 11. Documentation

- [Architecture and decisions](docs/ARCHITECTURE.md)
- [API reference](docs/API.md)
- [Security model](docs/SECURITY.md)
- [Testing and results](docs/TESTING.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Requirement audit and rubric](docs/EVALUATION.md)

## 12. Known limitations

1. **Single instance by design.** Rate limiting and the SQLite writer are per-process. Horizontal scaling needs a
   shared limiter (Redis) and PostgreSQL — the repository interfaces are the seam.
2. **The offline extractor is lexicon-based** (English, small gazetteer). It is honest about uncertainty but will miss
   unusual phrasing; Gemini is the intended primary extractor.
3. **Gemini is verified live** against the real API (`gemini-3.5-flash-lite`): a Hinglish flood report came back as
   `category: flood`, `severity: critical`, 2 people, location “Adyar pul ke paas”, an English title and `engine: gemini`
   with no fallback note. Automated tests still use a stubbed transport, so CI needs no key. Google has retired the
   2.5 models for new keys, which is why 3.5 is the default; any model id can be set via `GEMINI_MODEL`.
4. **Dictation depends on the browser's** speech recognition (Chromium-based browsers); unsupported browsers get a
   clear message and typed input.
5. **The full photo is analysed but not stored.** A bounded preview (JPEG, ≤180 KB, longest edge 480 px) is retained
   in the database for verifier review, reachable only by a signed-in operator on that incident, and purged after
   `EVIDENCE_RETENTION_DAYS` (default 30; `bun run evidence:purge` locally). A production system would still move it
   to an encrypted object store with the same retention rule.
6. **Live feeds are public and best-effort.** GDACS is global; the TfL traffic feed covers London. Both can rate-limit
   or change shape, which is why a failed sync is reported per source and never blocks intake. A deployment for another
   city would add its transport authority behind the same `LiveFeed` interface.
7. **No SMS, phone or push notifications.** Approved actions can be POSTed to an optional signed webhook
   (`DISPATCH_WEBHOOK_URL`) for a real pager/dispatch bridge, but no responder directory or messaging provider is
   bundled. A receiver can sign its acknowledgement with `DISPATCH_ACK_SECRET` and POST it to `/api/dispatch/ack`; the
   receipt is verified, scoped to the action and incident, and recorded in the audit trail. Delivery failures are
   audited and never block the human decision.
8. **Coordinates come from a 16-city gazetteer** in fallback mode. A production deployment should swap in a geocoder
   behind the same interface.
9. **No organisation scoping or role granularity** — every operator is a coordinator for the whole queue.
10. **One photo per report; no PDF or multi-document upload.** The retained item is a downscaled preview, not the
    original file, and a medical-history document cannot yet be attached as a separate artefact. This is the main
    remaining gap against a literal reading of "multiple documents", not a hidden claim.
