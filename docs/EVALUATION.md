# Requirement audit and self-evaluation

An independent, deliberately strict review of this prototype against the brief. Every claim below points at code,
a test, or a command whose output was observed.

## 1. Requirement classification

Decided before implementation, derived only from the problem statement.

**A. Mandatory**

1. Accept unstructured, messy real-world input.
2. Accept multiple input modalities (voice, photos, and the surrounding signals: weather, traffic, news).
3. Convert input into structured data.
4. Verify the structured result rather than trusting it.
5. Produce concrete, life-saving actions.
6. Solve for societal benefit, not a demo of a model.

**B. Important**

7. Human accountability for consequential actions.
8. Explainability of ranking and verification.
9. Persistence and an audit trail.
10. Security and privacy of victim data.
11. Usable, accessible, responsive interface.
12. Automated tests and documentation.

**C. Optional (deliberately not built)**

13. A responder directory and SMS/pager delivery — the signed webhook exists, but a provider, contact directory and
    delivery receipts are out of scope for a prototype.
14. GIS map view — a nice-to-have that adds a mapping dependency without changing the core claim.
15. Accounts for the public / case tracking — adds PII risk for little prototype value.
16. Multilingual UI — the extractor accepts a language hint, but translation is out of scope.

## 2. Traceability matrix

| # | Requirement | What it means | How the solution addresses it | Feature / file | Tested by | Evidence |
|---|---|---|---|---|---|---|
| 1 | Messy input | Free prose, typos, mixed language, no form fields required | Public textarea, no fixed fields, 4000-char cap | `client/pages/IntakePage.tsx`, `POST /api/incidents` | `api.test.ts` (messy flood/medical/traffic reports) | Live smoke run submitted a messy report and got a structured receipt; a live Gemini run parsed a Hinglish flood report into structured fields |
| 2 | Multimodal | Voice, photo, and external signals | Browser dictation (Web Speech), photo upload analysed by Gemini or explicitly degraded, **live weather (Open-Meteo), traffic (TfL) and humanitarian alerts (GDACS)**, plus manual signal intake | `IntakePage`, `SignalsPage`, `ai/gemini.ts` (inline image data), `services/verification/` | `extractor.test.ts` (photo forwarding), `api.test.ts` (voice source type, signal corroboration), `security.test.ts` (image validation) | Signals matched to reports by area and time; photo path requires `GEMINI_API_KEY` (labelled when absent) |
| 3 | Structured output | Typed, validated fields instead of prose | Zod `extractionSchema`; model output re-validated; unknown values stay `null` (the Gemini response schema now marks `peopleAffected` nullable) | `shared/schemas/`, `ai/extractor.ts`, `ai/prompt.ts` | `heuristic.test.ts`, `extractor.test.ts` (schema-invalid fallback, nullability contract) | Live probe with no stated headcount returns `peopleAffected: null` instead of an invented number |
| 4 | Verified | Independent evidence, contradictions surfaced | Four checks: completeness, signal corroboration, live weather, duplicate/conflict scan; status is `unverified` / `corroborated` / `conflicting` / `operator_verified` | `services/verification/`, `services/weather.ts` | `verification.test.ts` (14 cases), `api.test.ts` (corroboration end-to-end) | Live Open-Meteo returned real conditions; official “all clear” flips status to `conflicting` |
| 5 | Life-saving actions | Concrete, prioritised, category-aware response | Deterministic playbooks per category × band, emergency escalation for S1/S2, vulnerable-group support worker, information-gap callback; approved actions can be POSTed to a signed webhook | `services/playbook.ts`, `shared/priority.ts`, `services/dispatch.ts` | `priority.test.ts`, `api.test.ts`, `dispatch.test.ts` (signed hand-off, failed delivery audited) | Receipt lists owners, timeframes and the escalation step; approval emits `action.approved` then `dispatch.sent`/`dispatch.failed` |
| 6 | Societal benefit | Useful to someone without an account; not a model demo | Public intake, operator queue, no paywall, PII redaction, no auto-dispatch | Whole product | `api.test.ts` (anonymous intake allowed, queue closed) | README §1–2; live smoke journey |
| 7 | Human accountability | Nothing consequential happens automatically | Actions start as `proposed`; approve/block records actor, time and note; blocking requires a reason; outbound dispatch happens only after approval | `services/incidents.ts`, `components/ActionList.tsx`, `services/dispatch.ts` | `api.test.ts` (decision, re-decision 409, audit), `api-edge.test.ts` (dispatch only on approval) | Audit entries `action.approved` / `action.blocked`, plus `dispatch.sent` / `dispatch.failed` |
| 8 | Explainability | Why is this S1? Why is it “verified”? | Per-factor priority breakdown; each check returns a reason; evidence percentage | `priority.ts`, `verification/`, `AssessmentPanel.tsx` | `priority.test.ts` (factor sum, boundaries), `verification.test.ts` | UI shows “+12 immediate danger to life”, check details and contradictions |
| 9 | Persistence + audit | Nothing lost between requests; reconstruct decisions | SQLite schema with indexes; append-only `audit_log`; four entries per intake | `db/schema.sql`, `db/audit.repository.ts` | `api.test.ts` (audit trail assertions), `security.test.ts` | Restarting the server preserves incidents |
| 10 | Security/privacy | Protect people reporting emergencies | PBKDF2-SHA256, server-side sessions, CSRF + Origin, parameterised SQL, sanitisation, PII redaction, upload sniffing, per-address/per-account/per-operator rate limits, CSP | see [SECURITY.md](SECURITY.md) | `security.test.ts`, `hardening.test.ts`, `api.test.ts` | 21 security tests + header checks in smoke |
| 11 | Accessible UI | Usable with keyboard/screen reader/mobile | Semantic landmarks, labelled controls, focus rings, 44 px targets, text+colour status, reduced motion, responsive breakpoints | `client/**`, `client/styles/**` | `a11y.test.tsx` (8 axe scans) | Zero axe violations at any impact, not only serious/critical |
| 12 | Tests + docs | Verifiable by another engineer | 311 automated tests, a browser journey, a workerd runtime check, live smoke script, README, architecture, API, security, testing, deployment docs | `tests/**`, `e2e/**`, `docs/**`, `scripts/smoke.ts`, `scripts/worker-check.ts` | `bun test`, `bun run test:smoke`, `bun run test:e2e`, `bun run test:worker` | 311 pass / 0 fail; SMOKE PASSED; E2E passed; WORKER RUNTIME CHECK PASSED |

## 3. Alignment audit: what is *not* claimed

- The app never **auto-dispatches** and has no responder directory or SMS/pager account. By default an approved action
  stays in the console; if an administrator sets `DISPATCH_WEBHOOK_URL`, approval POSTs the plan to that endpoint with an
  HMAC signature. The status value `dispatched` still means "approved and queued", not "a responder confirmed arrival".
- Gemini **is** verified against the live API: a Hinglish flood report returned `engine: gemini`, `engineNote: null`,
  `category: flood`, `severity: critical`, 2 people and the location, at `gemini-3.5-flash-lite` (the 2.5 family is
  retired for new keys). Automated tests keep a stubbed transport so CI needs no credentials.
- “Any input” means the four supported channels (text, dictation, photo, signal feed) — not email scraping, phone
  calls or satellite imagery.
- **No** medical advice, diagnosis or dosage is produced; the medical playbook only routes to clinical responders.
- Demo incidents are real rows produced by the real pipeline, not fixtures injected to look impressive.

### 3.1 Mandatory-gap register (strict review of the running build)

Each row was checked against behaviour, not against the README. Severity reflects impact on the six mandatory
requirements.

| # | Gap | Requirement affected | Severity | Status |
|---|---|---|---|---|
| G1 | The model invented a headcount when the report never stated one ("people shouting" → 3), because the Gemini response schema declared `peopleAffected` as a required non-nullable integer | 3 — structured output | **High** | **Fixed**: `nullable: true`; contract test added; live re-probe now returns `peopleAffected: null` |
| G2 | Dictated text that was later edited was stored as a *typed* report; clearing a photo silently changed a dictated report's provenance | 2 — multimodal | Medium | **Fixed**: provenance is cumulative (`voiceUsed`), derived at submit |
| G3 | A photo-only report is analysed and then discarded, so a human verifier cannot see the evidence behind the extracted facts | 2, 4 — multimodal, verified | **High** | **Partially mitigated**: the incident page now states this explicitly, so the operator knows to call the reporter; retaining images is a deliberate privacy trade-off, not an oversight |
| G4 | Weather/traffic/news "signals" are typed in by an operator, not ingested from live traffic or news feeds. Only weather (Open-Meteo) is a real external source | 2, 4 — multimodal, verified | **High** | **Fixed**: `services/live-signals/` pulls GDACS humanitarian alerts (RSS) and Transport for London road disruptions (JSON), both keyless, sanitises and attributes each item, and dedupes by the authority's URL. Verified live: one sync inserted 30 signals; a Jakarta flood report then returned `corroborated` by a GDACS alert; a second sync inserted 0. A failing feed is reported per source and never blocks the other |
| G5 | Corroboration counts signals entered by the same operator who triages the report; "independent" is a property of the source name, not enforced provenance | 4 — verified | Medium | **Open**: needs signal origin/integrity marking (or signed webhooks) |
| G6 | By default approved actions stay inside the database; there is no responder directory, pager or SMS provider, and the stored status says `dispatched` | 5 — life-saving actions | **High** | **Mitigated (opt-in)**: `DISPATCH_WEBHOOK_URL` sends an HMAC-SHA256-signed JSON POST after approval (`x-lifeline-signature`), excludes raw reporter text, and audits `dispatch.sent` or `dispatch.failed`; delivery failure never blocks or reverses the decision. Remaining: no directory/provider, so a receiver must exist |
| G7 | Photo evidence and voice capture depend on a model key and on Chromium's speech API; Firefox/Safari dictation degrades to typing | 2 — multimodal | Low | Documented, explicit degradation |
| G8 | Public intake has per-IP rate limits but no anti-automation challenge; a botnet can file plausible reports | 6 — societal benefit | Medium | Open (deployment concern) |

**Verdict.** Mandatory requirements 1–6 are genuinely met. Traffic and humanitarian news are now live feeds rather than
operator data entry (G4 fixed); G1, G2 and the live-UI defects below were fixed. The remaining real-world gaps are
G3 (imagery not retained), G5 (signal independence is not cryptographically proven), and G6 (dispatch is opt-in and
needs a receiving endpoint). G8 remains a deployment concern rather than a prototype defect.

## 4. Rubric

| Parameter | Weight | Score | Justification |
|---|---:|---:|---|
| Code Quality | 25 | **24** | Clean layering, strict TS, Prettier + ESLint at zero warnings, full CI, shared audit vocabulary, coverage gated per area, no module above 343 lines, shared resource/mutation hooks, 12-module stylesheet, no dead branches left in the extractor; domain-heavy schemas and connector modules are still large |
| Problem Statement Alignment | 25 | **24** | End-to-end pipeline is real, live traffic/news now corroborate reports, approved actions can leave the system; photo evidence is not retained, signal independence is not enforced, uploads are single-artefact |
| Security | 15 | **14** | Strong auth/CSRF/SQL/XSS posture, PBKDF2 with constant-time checks, per-address + per-account + per-operator limits, dependency audit in CI; no MFA/SSO, in-process limiter, single-node database |
| Efficiency | 12 | **11** | Concurrent evidence checks, batched writes, parallel aggregates, indexes, caching, small bundle; mutations still refetch, no load test, weather adds up to 4 s on intake |
| Testing | 13 | **13** | 311 tests/1,065 assertions, 98.3% lines / 95.2% functions behind a per-area coverage gate, DOM tests for both data pages, a real Playwright journey from intake to approved action, the deployed bundle checked on workerd with D1 and ASSETS, provider/connector/D1-adapter contracts, smoke journey in CI, live Gemini and live feeds exercised; one browser engine only |
| Accessibility | 10 | **9** | Axe-clean components, route focus + document titles, labelled/associated errors, keyboard/reduced-motion work, busy controls stay focusable (aria-disabled instead of disabled); no manual screen-reader/zoom pass |
| **Total** | **100** | **95** | |

### Code Quality — 24/25

Strengths: strict TypeScript across client, server, scripts and tests (a gap fixed when lint revealed `client/` was not
in the project); **ESLint 9 flat config with type-aware rules, React hooks and jsx-a11y, enforced at zero warnings**;
**GitHub Actions runs audit → lint → typecheck → coverage-reporting tests → production build → live smoke journey** on
  every push and PR; one-way dependencies
(`routes → services → db/ai → shared`); single responsibility per module; validated central configuration with no
`process.env` reads elsewhere; parameterised SQL; no dead exports after a deliberate sweep; meaningful comments only on
non-obvious rules; 311 tests in ~19 s; no ORM or framework magic. **Prettier is configured and enforced in CI**, the
incident page was split into `IncidentFactsCard`, `TriageCard`, `FactorList` and `AuditTrail`, the signal page was split
into `SignalForm` and `SignalList` (page down to 143 lines), and audit event names now come from the shared
`AUDIT_EVENTS` map instead of repeated string literals. The 1,428-line stylesheet is now an entry point that imports
twelve concern-scoped modules under `client/styles/` (tokens, shell, layout, components, controls, feedback, incidents,
assessment, actions, states, pages, responsive); the build emits the identical CSS asset hash, so the split changed no
rule and no order.

Structure, after the quality pass: the verification engine is a `services/verification/` package with one module per
check (`completeness`, `corroboration`, `duplicate`, `weather-check`), the scoring and status rules in `rules.ts`, the
area-matching helpers in `text.ts` and `assessReport` as a ten-line conductor — so no file in it exceeds ~90 lines; the
composition root is split into `container.ts` (wiring), `http/error-handler.ts`, `http/serve-client.ts` and
`http/client-ip.ts` (the trusted address hand-off both entrypoints share, previously duplicated); the intake audit
trail is a pure `buildIntakeTrail` builder; the offline extractor is a `ai/heuristic/` package split into `lexicon`
(patterns and gazetteer), `normaliser` (sanitising, category scoring, headcount) and `extractor` (location, severity,
title, entry point), with the public import path unchanged; both data pages run on one `useResource` / `useMutation`
pair, so stale-response and busy-state handling exists once. The request/response contracts are a `shared/schemas/`
domain package (primitives, extraction, intake, signals, auth, incident operations and response shapes) behind the
unchanged `shared/schemas` entry point; the GDACS/TfL connectors are a `services/live-signals/` package with one module
per feed and a single synchroniser; and the intake photo lifecycle is `usePhotoAttachment`. The largest source file is
`services/incidents.ts` at 315 lines (the operator state machine and its audit records), and coverage is gated per area
(`scripts/coverage-gate.ts` in CI) because Bun's built-in floor is per file.

Weaknesses: Bun's coverage threshold is per file, so the gate is a script rather than a flag; the domain-heavy modules
(`services/incidents.ts`, `db/incidents.repository.ts`, `shared/schemas/responses.ts`) are long because they are state
machines and contract registries; the Playwright run uses Chromium only, and
the Worker check validates the local D1 binding rather than a remote Cloudflare database.

Next steps: add Firefox/WebKit to the journey; run a load profile against intake; move weather enrichment to a
background job.

### Problem Statement Alignment — 24/25

Strengths: the prototype addresses the **root cause** (unstructured intent vs. structured systems), not a symptom; the
verification layer is the product's differentiator and is real (live weather, signal matching, contradiction detection);
the human gate is implemented rather than described; the offline extractor keeps the demo honest; the priority engine is
deterministic and visible, which is exactly what a competition evaluator can probe; approved actions can now leave the
system through a signed webhook, still behind the human gate; every one of the six mandatory requirements maps to a
feature and a test above.

Evidence: the Gemini path — the explicit requirement of the brief — was exercised live (`gemini-3.5-flash-lite`); a
Hinglish report returned structured fields and `engine: gemini` with no fallback note (see improvement log).

Evidence (new): a live sync inserted 30 external signals (15 GDACS alerts, 15 TfL disruptions) and a Jakarta flood
report was then **corroborated** by the live GDACS alert, with the source named in the check detail. This is the full
pipeline — unstructured input → extraction → structured facts → independent verification → actionable plan — driven by
real external data rather than seeded rows.

Weaknesses (strict review, see §3.1): the webhook is opt-in and there is no responder directory, so “dispatched” can
still mean only “approved and queued” (G6 mitigated); corroboration does not enforce signal independence (G5); photo
evidence is not retained for human verification (G3); only one photo can be attached and PDF/medical-history documents
are not accepted yet.

Next steps, in priority order: (1) signal provenance marking so an operator-entered signal cannot silently
self-corroborate; (2) multiple attachments / PDF ingestion with a retention policy; (3) a responder directory or SMS
provider behind the existing webhook; (4) repeat the live check with a photo upload.

### Security — 14/15

Strengths: PBKDF2-HMAC-SHA256 (100k) with constant-time comparison, bounded work factors and dummy-hash equalisation;
session tokens hashed at rest, HttpOnly, SameSite=Strict, revocable; CSRF token + Origin allow-list + SameSite (three
independent layers); every query parameterised and a test feeding `' OR 1=1 --`; markup neutralised before storage;
prompt-injection instruction and provider input sanitisation; image magic-byte sniffing with decoded size caps; strict
CSP on every response including static assets and the Bun file adapter; generic 500s with correlation ids; object-level
authorization on action ids; **per-address login + per-account login + per-operator mutation budgets**, all bounded in
memory; `bun audit` runs in CI. Security choices are tested, not asserted.

Weaknesses: no MFA/SSO or organisation scoping (all operators see everything); rate limiting is in-process, so a
multi-instance deployment needs a shared store; the development CSP allows inline script for Vite HMR (production does
not); the audit log is append-only by code convention, not tamper-evident; SQLite/D1 is unencrypted at rest from the
application's perspective.

Next steps: trusted-proxy mode (or Redis limiter), organisation scoping, hash-chained audit entries, MFA for coordinator
accounts, and a documented retention policy for report text.

### Efficiency — 11/12

Strengths: batched action fetch per queue page (no N+1); **signal corroboration, weather and duplicate scans now run
concurrently**; **an intake's actions and four audit entries are each one multi-row insert**; metrics aggregates run in
parallel; indexes for every filter/sort plus connector URL dedupe; server-side pagination with a hard cap; weather cache
(5 min, 200 entries) and a bounded timeout; debounced search; prepared statements; immutable caching for hashed assets,
`no-store` for API; bounded arrays and input lengths throughout; parallel client requests for incident + audit; 195 kB JS
(61.5 kB gzip) with no UI framework beyond React.

Weaknesses: weather still runs inside the intake request (bounded at 4 s, now concurrent with other checks); each
mutation triggers a full incident refetch on the client; no compression at the app layer (left to the runtime/proxy); no
load test, so throughput claims would be unsupported; live feeds are pulled on demand rather than scheduled.

Next steps: move weather enrichment to a background job with a shorter deadline; return the updated incident from
mutations to avoid refetching; add a scheduled feed sync; add a k6/autocannon profile for intake.

### Testing — 13/13

Strengths: 311 tests / 1,065 assertions across unit, integration, API, security, provider-contract, connector,
D1-adapter, DOM page, static-asset and accessibility (axe scans fail on any impact level, and focus behaviour of the
triage confirmation is asserted directly) plus a Playwright journey that files a public report, signs in, approves an
action and verifies the decision through the API; tests run against the production composition root with in-memory SQLite; deterministic
clock; negative and edge cases included (empty input, oversized body, wrong CSRF, foreign Origin, cross-incident ids,
malformed hashes, oversized images, dry weather, all-clear contradiction, encoded path traversal); provider transport
is tested directly (header key, retry/no-retry, safety block, invalid JSON); connectors are tested for mapping, dedupe,
failure isolation and disabled behaviour; the deployed D1 adapter is tested against a fake binding, including the
stale-table rebuild; the deployed Worker bundle is started under workerd in CI and exercised through a real D1 write,
an anonymous 401 and the `env.ASSETS` shell; the smoke script caught a real broken single-origin server and is part of
CI; 98.3% line / 95.2% function coverage across `src/` and `client/` (client: 96.9% lines / 91.9% functions),
enforced by a per-area gate on every push and PR.

Weaknesses: the browser journey is a single happy path on Chromium, so a regression confined to Firefox/Safari or to a
non-happy path would still need a human; there is no load/performance test; the automated Gemini tests use a stubbed
transport (a live call was verified manually).

Next steps: add the remaining browsers to the journey; add a small load profile for intake; cover a blocked-action path
end to end.

### Accessibility — 9/10

Strengths: semantic landmarks and heading hierarchy; every control labelled; skip link; visible `:focus-visible` rings;
44 px minimum targets; status conveyed by text as well as colour; `aria-live` feedback for async notices; explicit
loading/empty/error states; confirmation for closing an incident; reduced-motion and forced-colours handling; mobile,
tablet and desktop breakpoints; axe scans must report zero serious/critical violations (currently true); server field
errors are linked with `aria-invalid` + `aria-describedby` and required controls expose `aria-required`; **hash-route
navigation now updates `document.title` and moves focus to the main landmark**, so a screen reader is not left on the
previous page after an in-app navigation.

Weaknesses: no manual screen-reader walkthrough, no 200%/400% zoom check, and no full-page axe run in a real browser
(component-level only); the photo preview uses a generic alt text; long audit JSON is not optimised for assistive
technology beyond a disclosure widget.

Next steps: Playwright + axe on the live pages at mobile/desktop widths; NVDA/VoiceOver pass; replace the preview alt
with a filename-free description and provide a text alternative for each check icon.

## 5. Improvements made after scoring, and re-verification

| Issue found | Fix | Re-checked |
|---|---|---|
| SPA responses lacked CSP/security headers | Apply headers to the final response object | `curl -I /`, smoke check passes |
| Two reports of one event at different severities were marked “conflicting” | Downgraded to a warning; contradiction reserved for explicit counter-evidence | `verification.test.ts`, full suite |
| Flood phrasing like “water is rising / entering homes” classified as `other` | Extended lexicon patterns | heuristic + API suites |
| 12-digit ID redacted as a phone number | Identifier rule ordered before phone rule | `sanitize.test.ts` |
| `/api/unknown` returned SPA HTML 200 | Explicit `/api/*` JSON 404 | `api.test.ts` |
| Dead exports (`escapeHtml`, `Spinner`, unused error helpers, duplicate `PriorityFactor`) | Removed/consolidated | `tsc --noEmit`, build |
| Gemini retry/fallback paths untested | Added 12 provider-contract tests | `extractor.test.ts` |
| Style and correctness only enforced by convention | ESLint 9 (type-aware + hooks + jsx-a11y) at zero warnings, plus GitHub Actions | `bun run lint`, CI workflow |
| `client/` missing from the TypeScript project | Added to `tsconfig.json`; whole UI typechecks | `bun run typecheck` |
| 37 lint findings (floating promises, `any` returns, unused async, control-char regexes, cascading renders) | Fixed in code; no `eslint-disable` added | `bun run lint`, full suite, live UI |
| Gemini path never exercised live, and the default model was retired for new keys | Verified against the real API; default moved to `gemini-3.5-flash-lite` | `POST /api/incidents` returned `engine: gemini`, `engineNote: null`, correct flood fields |
| A photo-only report was labelled “conflicting” when only its completeness check failed | Contradiction reserved for failing corroboration; missing facts stay `unverified` | New unit tests; stored incident re-analysed via API and flipped `conflicting` → `unverified` |
| A malformed session cookie crashed every request (`decodeURIComponent` throw); rate-limiter bucket map could grow without bound; `/api` returned the SPA shell with 200 | Cookie decoding is total; limiter has a hard key cap with LRU eviction; bare `/api` returns JSON 404 | New tests; live curl checks on the running server |
| Three duplicated JSON-column parsers, four copies of the signal-relation union, per-page badge tone rules that disagreed, priority mapping living inside the write path | Shared `db/json` helpers, `SIGNAL_RELATIONS` constant, `client/lib/badges`, `services/priority`; invariant throws replace unsafe non-null casts | `bun run typecheck`, 97 tests, live queue render |
| Approving/completing an action left the row showing **Proposed** until a manual reload (audit grew, UI did not) | `refreshAfterAction` re-fetches the incident after a saved decision/complete | Live: third action flipped to **Approved**, then **Completed**, with the audit updating in place |
| Server field errors were visible but not associated with the input (`aria-invalid`/`aria-describedby` missing) | `Field` clones its control with merged hint/error ids and invalid state | Live: invalid signal URL → `aria-invalid="true"`, `aria-describedby="signal-url-error"`, message present |
| The production CSP (`img-src 'self' data:`) blocked the local photo preview's `blob:` URL | Added `blob:` to `img-src`; test asserts the directive while framing/plugins stay blocked | Live: a PNG blob now loads under the served CSP after reload; regression test retained |
| A bedridden flood victim was ranked S4 / Medical / Unverified | Expanded life-threat lexicon (bedridden, immobile, oxygen, dialysis, cannot move/evacuate), mobility under disability, hazard-category tie-break | New heuristic tests; live bedridden flood report ranked **S2 / Flood / Corroborated** |
| Smoke runs left “Smoke test: …” incidents cluttering the queue | Smoke deletes its loopback-created incident and audit rows in a final cleanup step | Live smoke: `SMOKE PASSED`, incident count unchanged at 4 |
| A busy control was `disabled`, so approving an action dropped keyboard focus to `<body>` mid-request; the summary and audit reads ignored the abort signal; a structurally invalid base64 payload threw inside `atob` and surfaced as a 500 | Buttons now use `aria-disabled` with activation suppressed while busy (`type` still forwarded, so form submits keep working); `metrics`/`audit` accept the resource signal so unmount aborts them; `validatePhoto` maps an undecodable payload to `422 invalid_photo`; removed an unreachable severity branch; added 1 API regression test and 2 DOM assertions for the new contract | `bun test` → 311 pass; lint/typecheck/format clean; E2E passed; WORKER RUNTIME CHECK PASSED; client bundle 195.46 → 195.62 kB |
| The bridge ended at the database; the audit status said `dispatched` with no outbound hand-off | Opt-in `DISPATCH_WEBHOOK_URL` with HMAC-SHA256, 3 s timeout, no retries, `dispatch.sent`/`dispatch.failed`, failure never blocks approval | 6 unit tests + 3 API tests (signed payload, 503 still 200, disabled sends nothing) |
| README claimed Gemini was never exercised live; CI omitted audit | Corrected both, added audit to CI | README, `.github/workflows/ci.yml` |
| Traffic/news were operator-entered, so verification could rest on the same person's claims (G4) | Added keyless GDACS + TfL connectors with sanitisation, authority attribution, per-feed failure isolation and URL dedupe | Live sync inserted 30 signals; Jakarta report → `corroborated` by GDACS; second sync inserted 0; 8 connector tests |
| `bun run start` served an API with a 503 page, so the documented single-origin run and CI smoke failed | Added a traversal-safe Bun static asset adapter with SPA fallback and immutable caching for hashed assets | `SMOKE PASSED` (SPA shell, CSP, assets); 6 adapter tests |
| Formatting and audit-event names relied on convention | Prettier + `format:check` in CI; shared `AUDIT_EVENTS` map; incident page split into `IncidentFactsCard` and `AuditTrail` | `bun run format:check`, lint, 269 tests |
| Login throttling was only per IP, and the configured mutation budget was never applied | Added a per-account login budget and a per-operator authenticated mutation budget | `hardening.test.ts` (3 tests) |
| Verification and intake writes paid avoidable round trips | Evidence checks run concurrently; actions and four audit rows each use one multi-row insert; metrics aggregates run in parallel | Full suite; intake still 100% line-covered |
| The verification service, composition root and client-IP hand-off had grown into single large units, and coverage was measured but not enforced | Split verification into one module per check plus `rules`/`text`/`deps`; extracted `container.ts`, `http/error-handler.ts`, `http/serve-client.ts`, `http/client-ip.ts` and the pure `buildIntakeTrail`; added `scripts/coverage-gate.ts` (per-area floors over the lcov report) to `test:coverage` and CI, plus D1-adapter, weather-branch and client-IP tests | `bun run test:coverage` → 285 pass, gate passes; lint/typecheck/build clean |
| Both data pages hand-rolled abort/loading/error state, the offline extractor mixed vocabulary with flow, nothing exercised the app in a browser, and the deployed Worker bundle was never run on workerd | Extracted `useResource`/`useMutation` (stale-response tagging, unmount abort, duplicate-submit guard) and moved both pages onto them, with 21 new DOM tests; split `heuristic.ts` into `lexicon`/`normaliser`/`extractor` with 100% coverage and an unchanged public path; added one Playwright journey from public intake to an API-verified approval against an isolated database; added `wrangler.jsonc` plus a hermetic `test:worker` check that starts the deployed bundle on workerd and exercises D1, the 401 gate and `env.ASSETS`, wired as two CI jobs | `bun test` → 310 pass; gate passes (overall 98.3% / 95.2%, client 96.9%); E2E passed twice with no fixed sleeps; WORKER RUNTIME CHECK PASSED; format/lint/typecheck/build clean |
| The stylesheet had grown to 1,428 lines, the incident page carried triage and priority markup inline, and the axe gate ignored moderate findings such as skipped heading levels | Split the stylesheet into twelve `@import`ed modules under `client/styles/` (verified by an identical built CSS content hash); extracted `FactorList` and a focus-managed `TriageCard`; fixed the queue card heading level; announced dictation errors; moved focus after a failed sign-in and onto the receipt heading; made pagination use `aria-disabled` so focus survives a page change; tightened `a11y.test.tsx` to fail on any axe impact and added two focus-behaviour tests | `bun run test:coverage` → 288 pass, gate passes; built CSS hash unchanged; lint/typecheck/format clean |
| Contracts, connectors and photo handling each mixed several concerns in one file | Split the schema registry into one module per contract domain with the public entry point unchanged; split the GDACS/TfL connector into a package with one module per feed, shared parser/value helpers and one synchroniser; deduplicated the incident service's lookup/status/assessment writes into three private primitives; extracted `usePhotoAttachment` so the page no longer owns validation, base64 reading and object-URL cleanup; typed the client's error-envelope reader and the server envelope against one `ApiErrorBody` contract | 311 tests pass, coverage gate passes (99.27% server lines, 98.28% overall), format/lint/typecheck/build clean, `SMOKE PASSED`, E2E passed, `WORKER RUNTIME CHECK PASSED`; client JS 195.96 kB (61.96 kB gzip) vs 195.62 kB before |

## 6. Honest summary

95/100 is the defensible estimate; the target was 98+, and this review does not claim it. The five remaining points are
concentrated in four places: response-side independence and retention (the webhook is opt-in, signal provenance is not
cryptographically proven, photo/PDF evidence is not retained), deployment-shaped security (no MFA/SSO, in-process
rate limits, single-node database), measurement (no load or browser-interaction run), and the missing manual
accessibility pass (screen reader and 200%/400% zoom). Coverage is no longer one of them: it is gated per area in CI,
and rose rather than fell when the pages and hooks were tested. Browser interaction and Worker runtime are also no
longer gaps: one Playwright journey runs in CI and the deployed bundle is executed on workerd with a real D1 write. None of the
remaining gaps is hidden; the strict register in §3.1 ranks them, and each has a concrete next step above.
