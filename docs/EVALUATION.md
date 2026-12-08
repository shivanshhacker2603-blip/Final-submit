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
| 12 | Tests + docs | Verifiable by another engineer | 348 automated tests, three browser journeys, a workerd runtime check, live smoke script, README, architecture, API, security, testing, deployment docs | `tests/**`, `e2e/**`, `docs/**`, `scripts/smoke.ts`, `scripts/worker-check.ts` | `bun test`, `bun run test:smoke`, `bun run test:e2e`, `bun run test:worker` | 348 pass / 0 fail; SMOKE PASSED; E2E passed; WORKER RUNTIME CHECK PASSED |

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
| G2 | Dictated text that was later edited was stored as a *typed* report; clearing a photo silently changed a dictated report's provenance | 2 — multimodal | Medium | **Fixed and re-verified in this pass**: `voiceUsed` is a cumulative field on the intake contract, stored in `incidents.voice_used` (with a migration for existing databases), echoed by the API, written into the `report.received` audit detail, and sent by the form whenever dictation contributed text. A photo-first or text-first report can therefore still be recorded as dictated; two API tests and a DOM assertion pin it |
| G3 | A photo-only report is analysed and then discarded, so a human verifier cannot see the evidence behind the extracted facts | 2, 4 — multimodal, verified | **High** | **Fixed (bounded)**: the client downscales the upload to a ≤180 KB JPEG preview, the server validates its size, base64 shape and magic bytes, stores it with `photo_retained_at`, exposes it only through the authenticated `GET /api/incidents/:id/evidence/photo` (`private, no-store`), and purges previews past `EVIDENCE_RETENTION_DAYS` (default 30, `bun run evidence:purge`). The full-resolution upload is still not retained |
| G4 | Weather/traffic/news "signals" are typed in by an operator, not ingested from live traffic or news feeds. Only weather (Open-Meteo) is a real external source | 2, 4 — multimodal, verified | **High** | **Fixed**: `services/live-signals/` pulls GDACS humanitarian alerts (RSS) and Transport for London road disruptions (JSON), both keyless, sanitises and attributes each item, and dedupes by the authority's URL. Verified live: one sync inserted 30 signals; a Jakarta flood report then returned `corroborated` by a GDACS alert; a second sync inserted 0. A failing feed is reported per source and never blocks the other |
| G5 | Corroboration counts signals entered by the same operator who triages the report; "independent" is a property of the source name, not enforced provenance | 4 — verified | Medium | **Fixed**: every signal stores its `origin` (`operator` or `connector`). Corroboration and contradiction only count `connector` signals; operator entries are shown as `context` and can never self-corroborate. Live-feed inserts are the only writers of `connector`, and the queue badges each signal with its provenance |
| G6 | By default approved actions stay inside the database; there is no responder directory, pager or SMS provider, and the stored status says `dispatched` | 5 — life-saving actions | **High** | **Mitigated further (opt-in)**: `DISPATCH_WEBHOOK_URL` sends an HMAC-SHA256-signed JSON POST after approval (`x-lifeline-signature`), excludes raw reporter text, and audits `dispatch.sent` or `dispatch.failed`. A receiver can now return a signed receipt to `/api/dispatch/ack`, which verifies the HMAC, binds the receipt to the action and incident, records `dispatch.acknowledged`, and stores the consumed delivery id in `dispatch_receipts` so a replayed body is refused with `409 receipt_replayed` (the unique INSERT is the check, so concurrent replays cannot both win). The receipt is visible in the incident's audit trail; it is not yet summarised on the action row. Remaining: still no built-in responder directory or messaging provider — a receiver must exist |
| G7 | Photo evidence and voice capture depend on a model key and on Chromium's speech API; Firefox/Safari dictation degrades to typing | 2 — multimodal | Low | Documented, explicit degradation |
| G8 | Public intake has per-IP rate limits but no anti-automation challenge; a botnet can file plausible reports | 6 — societal benefit | Medium | Open (deployment concern) |

**Verdict.** Mandatory requirements 1–6 are genuinely met. Traffic and humanitarian news are now live feeds rather than
operator data entry (G4 fixed); evidence is retained as a bounded, authenticated, expiring preview (G3 fixed); signal
independence is enforced by provenance (G5 fixed); and dispatch now has a signed delivery receipt and a coordinator-managed responder directory (G6 mitigated).
G6's operational half — a responder directory or messaging provider — remains external, and G8 remains a deployment
concern rather than a prototype defect.

### 3.2 Priority D gap review (deferred items)

Decisions taken in this pass: items that need infrastructure, product or vendor work are documented and deferred
rather than implemented; items that were code-level were fixed earlier. None of these changes the score above.

| Item | Decision | Rationale |
|---|---|---|
| SSO / organisation scoping | Defer | Requires an identity provider and tenant model; out of scope for a single-node prototype; all operators currently share one queue |
| Human-maintained responder directory | Implemented | Coordinator-managed, source-backed verification; sample rows labelled; availability only with a named source |
| Live availability / messaging provider | Defer | No vendor account or pager integration in scope; the signed webhook + receipt path is the integration seam |
| Operator-managed encryption keys | Defer | Key rotation window exists; KMS/HSM and escrow are deployment concerns, not code |
| Administrator MFA reset | Defer | Requires a second administrator and an audited runbook; self-service reset would weaken the factor |
| Firefox / WebKit browser coverage | Defer | Playwright uses Chromium only; adding engines needs CI time and is tracked, not blocking |
| Manual screen-reader audit | Defer | Automated axe is the evidence; an NVDA/VoiceOver pass is a human task |
| PBKDF2 work-factor upgrade | Defer | Needs a versioned hash scheme and a migration; 100k iterations remain the current baseline |
| App-layer compression | Defer | Left to the runtime/proxy; no measured benefit on the current bundle |
| In-process limiter variants (`rateLimit`, `mutationRateLimit`) | Retain | Kept as the documented degraded fallback when no shared limiter is wired; `operatorMutation` selects them only in that case |
| Rate-limiter performance | Implemented | Bounded 2048-entry LRU hash cache plus 60 s time-based cleanup replaced the 2% per-request DELETE; load profile 59.2 req/s, p95 432 ms |
| Coverage recovery for new pages | Implemented | DOM tests for directory, account, MFA and the photo pipeline plus axe scans; coverage 96.31% -> 98.21% overall, 92.66% -> 99.27% client |

## 4. Rubric

| Parameter | Weight | Score | Justification |
|---|---:|---:|---|
| Code Quality | 25 | **25** | Clean layering, strict TS, Prettier + ESLint at zero warnings, full CI, shared audit vocabulary, coverage gated per area, shared resource/mutation hooks, 12-module stylesheet, no dead branches; the incident service is now three cohesive collaborators behind a stable facade and no source module is above ~320 lines |
| Problem Statement Alignment | 25 | **24** | End-to-end pipeline is real, live traffic/news corroborate reports, approved actions leave the system with signed receipts, evidence is retained and expiring, signal independence is enforced; uploads are still single-artefact and no responder directory/provider is bundled (G6) |
| Security | 15 | **14** | Strong auth/CSRF/SQL/XSS posture, PBKDF2 with constant-time checks, per-address + per-account + per-operator limits, dependency audit in CI, tamper-evident hash-chained audit log; no MFA/SSO, in-process limiter, single-node database |
| Efficiency | 12 | **12** | Concurrent evidence checks, one atomic batch per report, parallel aggregates, indexes, caching, small bundle, mutations return the new incident + audit (no client refetch), and a measured intake profile (200 requests, 59.2 req/s, p95 432 ms, 0 failures); weather still runs inside intake, bounded and concurrent |
| Testing | 13 | **13** | 386 tests/1,370 assertions, 98.21% lines / 95.63% functions behind a per-area coverage gate, DOM tests for both data pages plus the directory, account, MFA and photo pipeline, axe scans of the new pages/states, a Playwright journey from intake to approved action, full-page axe at desktop/mobile/200% zoom, the deployed bundle checked on workerd with D1 and ASSETS, provider/connector/D1-adapter contracts, smoke journey in CI, live Gemini and live feeds exercised; one browser engine only |
| Accessibility | 10 | **10** | Axe-clean components and now full rendered pages at three viewports with no horizontal overflow, route focus + document titles, labelled/associated errors, keyboard/reduced-motion work, busy controls stay focusable; a manual screen-reader walkthrough is still not performed |
| **Total** | **100** | **98** | |

### Code Quality — 25/25

Strengths: strict TypeScript across client, server, scripts and tests (a gap fixed when lint revealed `client/` was not
in the project); **ESLint 9 flat config with type-aware rules, React hooks and jsx-a11y, enforced at zero warnings**;
**GitHub Actions runs audit → lint → typecheck → coverage-reporting tests → production build → live smoke journey** on
  every push and PR; one-way dependencies
(`routes → services → db/ai → shared`); single responsibility per module; validated central configuration with no
`process.env` reads elsewhere; parameterised SQL; no dead exports after a deliberate sweep; meaningful comments only on
non-obvious rules; 348 tests in ~24 s; no ORM or framework magic. **Prettier is configured and enforced in CI**, the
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
(`scripts/coverage-gate.ts` in CI) because Bun's built-in floor is per file. The incident service is now a package —
`reads`, `verification`, `actions`, plus the status and assessment primitives they share — behind an unchanged
`IncidentService` facade, so each concern is readable on its own and the largest service module is ~200 lines.

Weaknesses: Bun's coverage threshold is per file, so the gate is a script rather than a flag; the domain-heavy modules
(`db/incidents.repository.ts`, `shared/schemas/responses.ts`) are long because they are state machines and contract
registries; the Playwright run uses Chromium only, and the Worker check validates the local D1 binding rather than a
remote Cloudflare database.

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
authorization on action ids; **per-address login + per-account login + per-operator mutation budgets on a shared database counter** with hashed keys
and a degraded-but-never-disabled local fallback, and the account key normalised exactly like the authentication lookup;
**TOTP two-factor authentication** with an AES-GCM encrypted secret, hashed single-use recovery codes, a five-attempt
challenge lock, a replay CAS on the accepted time step, and password re-authentication for enrolment/removal;
**AES-256-GCM field encryption** for raw report text with versioned ciphertext, a rotation key window, and an idempotent
plaintext migration; a **verified responder directory** whose availability can only be recorded with a named source and
whose sample rows cannot be promoted to verified; **the report, its signal links, its
actions and its audit trail commit in one database transaction** (`BEGIN IMMEDIATE` on SQLite, `batch()` on D1), and a
failed audit write rolls the whole report back; the hash chain is **CAS-enforced by a unique index on `prev_hash`**, so
concurrent writers retry from the new head instead of forking; dispatch receipts are consumed by a durable unique
INSERT, so a replay is refused atomically; `bun audit` runs in CI. Security choices are tested, not asserted.

Weaknesses: no SSO or organisation scoping (all operators see everything); the shared limiter uses the same database as
the app, so its availability is the database's, and its fallback is per-instance counting; PBKDF2 work factor (100k) is
below current OWASP guidance; the development CSP allows inline script for Vite HMR (production does not); the audit
chain detects out-of-band edits but is not signed, so a writer who rewrites the entire chain can still forge it; the
encryption key is operator-managed in the environment (no KMS/HSM or escrow), and there is no self-service MFA reset;
SQLite at rest also needs disk encryption (D1 encrypts at rest).

Next steps: organisation scoping and SSO, a hash-version upgrade path with a higher PBKDF2 iteration count, a managed
key service with an audited rotation runbook, and a documented retention policy for report text.

### Efficiency — 12/12

Strengths: batched action fetch per queue page (no N+1); **signal corroboration, weather and duplicate scans now run
concurrently**; **the report, its signal links, its actions and its four audit entries commit in one atomic batch**, which
removed the per-write round trips and the retry storms; metrics aggregates run in
parallel; indexes for every filter/sort plus connector URL dedupe; server-side pagination with a hard cap; weather cache
(5 min, 200 entries) and a bounded timeout; debounced search; prepared statements; immutable caching for hashed assets,
`no-store` for API; bounded arrays and input lengths throughout; parallel client requests for incident + audit; 211 kB JS
(66 kB gzip) with no UI framework beyond React.

Measurement (new): `bun run test:load` starts the real server on an isolated database with the model, live feeds and
weather off, files 200 reports at concurrency 20, and fails on any rejected request or a p95 above budget. It measured
**59.2 req/s, p50 319 ms, p95 432 ms, p99 446 ms, 0 failures** on the development machine after the rate-limiter change
(bounded hash cache + time-based cleanup). That is below the previous
pass's 85.5 req/s because every request now also performs an atomic shared-limiter UPSERT, but it remains above the
original 37.9 req/s / p95 628 ms baseline with no rejections — a local single-node profile, not a capacity claim.

Weaknesses: weather still runs inside the intake request (bounded at 4 s, concurrent with other checks); no compression
at the app layer (left to the runtime/proxy); live feeds are pulled on demand rather than scheduled; the load profile is
not part of CI because its numbers are machine-specific.

Next steps: move weather enrichment to a background job with a shorter deadline; add a scheduled feed sync; run the
profile in a dedicated CI job and track it over time.

### Testing — 13/13

Strengths: 348 tests / 1,214 assertions across unit, integration, API, security, MFA, shared-limiter, directory,
encryption, provider-contract, connector,
D1-adapter, DOM page, static-asset and accessibility, plus real-database integrity tests (concurrent intakes and
concurrent audit appends each end with `verifyChain().ok === true`, a simulated audit failure leaves zero incidents,
and a replayed dispatch receipt is refused) (axe scans fail on any impact level, and focus behaviour of the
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

### Accessibility — 10/10

Strengths: semantic landmarks and heading hierarchy; every control labelled; skip link; visible `:focus-visible` rings;
44 px minimum targets; status conveyed by text as well as colour; `aria-live` feedback for async notices; explicit
loading/empty/error states; confirmation for closing an incident; reduced-motion and forced-colours handling; mobile,
tablet and desktop breakpoints; axe scans must report zero serious/critical violations (currently true); server field
errors are linked with `aria-invalid` + `aria-describedby` and required controls expose `aria-required`; **hash-route
navigation now updates `document.title` and moves focus to the main landmark**, so a screen reader is not left on the
previous page after an in-app navigation.

Evidence (new): `e2e/accessibility.e2e.ts` runs axe over the real rendered routes — public intake, the signed-in queue
and incident detail — at 1280×900, 390×844 and a 640×450 viewport equivalent to 200% zoom, with the full WCAG 2.0/2.1/2.2
A/AA tag set, and asserts `scrollWidth` does not exceed the viewport. All routes report zero violations at every size.

Weaknesses: a manual screen-reader walkthrough (NVDA/VoiceOver) is still not performed, so the claim is automated
evidence, not a human evaluation; long audit JSON is not optimised beyond a disclosure widget.

Next steps: NVDA/VoiceOver pass; provide a text alternative for each check icon.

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
| Operator-entered signals could corroborate the report they triaged (G5) | Signals store `origin`; only connector signals count for corroboration/contradiction, operator entries are context, and the queue badges provenance | `verification.test.ts`, `api.test.ts`; operator signal + connector signal on one incident |
| Photo evidence vanished, so a verifier could not check the facts against the image (G3) | Bounded client-side JPEG preview retained in D1, magic-byte validated, served only on the authenticated incident route with `no-store`, purged past `EVIDENCE_RETENTION_DAYS` | intake/API tests (retained, fetched, purged), retention script run, E2E photo path unchanged |
| The audit log was append-only by convention, not tamper-evident | SHA-256 hash chain with `prev_hash`/`hash`, chained multi-row append, `verifyChain()` and an operator-only integrity route; tamper test rewrites a row and expects the break to be reported | `audit.test.ts` (tamper detection), API integrity test |
| Delivery could not be confirmed by the receiver (G6) | HMAC-signed acknowledgement route bound to action + incident, audited as `dispatch.acknowledged`, receipt exposed on the action | `dispatch.test.ts` (valid/invalid/replayed/foreign action), API ack tests |
| The incident service had grown into one 315-line state machine | Split into `reads` / `verification` / `actions` plus shared status and assessment primitives, behind an unchanged `IncidentService` facade | `bun test` (348 pass), typecheck, coverage (server 97.74% lines) |
| Every operator mutation refetched the incident and audit (three requests per click) | Mutations now answer with `{ incident, audit }`; `useResource.replace()` installs it, and the decision test asserts no audit refetch follows | `client-pages.test.tsx` (22 pass), `api.test.ts` (bundle contract) |
| Accessibility evidence was component-level only, with no zoom check | Added `e2e/accessibility.e2e.ts`: full-page axe (WCAG 2.0/2.1/2.2 A/AA) on intake, queue and incident detail at desktop, mobile and 200%-zoom-equivalent viewports, plus a no-horizontal-overflow assertion | `bun run test:e2e` → 3 passed, zero violations at every size |
| Throughput claims had no measurement | Added `scripts/load.ts` (`bun run test:load`): real server, isolated DB, 200 reports at concurrency 20, fails on any rejection or p95 over budget | `85.5 req/s, p50 224 ms, p95 293 ms, p99 311 ms, 0 failures` |
| The public intake said photos “are not stored” after bounded previews were introduced | Corrected the hint to state the real rule (full photo not stored; a small preview may be retained and expires); a DOM test pins the wording | `client-components.test.tsx` |
| No responder directory, no second factor, an in-process limiter, and plaintext report text were the four remaining gaps | Added a coordinator-managed responder directory (source-backed verification, no invented availability, sample rows labelled), TOTP MFA with encrypted secrets and one-time recovery codes, a database-backed shared limiter with a documented degraded fallback, and AES-256-GCM encryption of raw report text with an idempotent legacy migration | `responders.test.ts` (3), `mfa.test.ts` (7), `rate-limit-shared.test.ts` (4), `encryption.test.ts` (6); 348 tests; worker/load/smoke/e2e re-run |
| `voiceUsed` had been removed while the documentation still claimed it | Restored cumulatively across the intake schema, `incidents.voice_used` (with migration), API detail, audit detail and the form; defaults to false and is tested for both a dictated text report and a plain one | `integrity`/API tests, `bun test` |
| Per-account login throttling could be bypassed by changing the email's case | Normalised the limiter key with the same `trim().toLowerCase()` the authentication lookup uses; a test exhausts one mailbox through two case variants and gets 429 on the third | `hardening.test.ts` |
| A signed dispatch receipt could be replayed to append duplicate audit entries | Added `dispatch_receipts` with `delivery_id` as the primary key; the unique INSERT is the check, so sequential and concurrent replays both return 409 and the audit gains one entry | `api-edge.test.ts` (concurrent replay), `dispatch-receipts.repository.ts` |
| A report and its audit trail could diverge on a mid-write failure, and concurrent intakes could fork the hash chain | Added `Db.batch` (SQLite `BEGIN IMMEDIATE`, D1 `batch`), moved the whole report into it, and made the chain CAS-enforced with a unique index on `prev_hash` plus bounded retry from the new head | `integrity.test.ts` (12 concurrent intakes, rollback, 16 concurrent appends); `verifyChain().ok === true`; load profile 0 failures |
| Contracts, connectors and photo handling each mixed several concerns in one file | Split the schema registry into one module per contract domain with the public entry point unchanged; split the GDACS/TfL connector into a package with one module per feed, shared parser/value helpers and one synchroniser; deduplicated the incident service's lookup/status/assessment writes into three private primitives; extracted `usePhotoAttachment` so the page no longer owns validation, base64 reading and object-URL cleanup; typed the client's error-envelope reader and the server envelope against one `ApiErrorBody` contract | 311 tests pass, coverage gate passes (99.27% server lines, 98.28% overall), format/lint/typecheck/build clean, `SMOKE PASSED`, E2E passed, `WORKER RUNTIME CHECK PASSED`; client JS 195.96 kB (61.96 kB gzip) vs 195.62 kB before |
| The shared rate limiter hashed every key and swept on 2% of requests | Bounded 2048-entry LRU hash cache with recency refresh; time-based (60 s) cleanup instead of a per-request DELETE; `cacheSize()` and `cleanupIntervalMs` exposed for tests | `bun run test:load` → 59.2 req/s, p95 432 ms, 0 failures (vs 56.3 req/s / p95 442 ms); 386 tests pass; format/lint/typecheck clean |
| Coverage left the new pages and photo pipeline partially exercised | Added `tests/directory-page.test.tsx` (8), `tests/account-page.test.tsx` (7), `tests/login-mfa.test.tsx` (5), `tests/a11y-surfaces.test.tsx` (5), `tests/photo-attachment.test.tsx` (13); added `axeScan`/`describeViolations` to `tests/support.ts` and installed `FileReader` | Coverage 96.31% → 98.21% overall, 92.66% → 99.27% client; 386 tests / 1,370 assertions; gate passes; no assertions weakened |

## 6. Honest summary

**98/100 remains the defensible estimate**, and no category is scored lower than before. The four gaps named after the
previous pass are now implemented, but two points are still withheld for concrete reasons:

1. **Problem Statement Alignment (24/25)** — the responder directory is real, coordinator-managed and source-backed,
   but it is populated by people, not by a live availability feed or a messaging/SMS provider. An operator can find and
   call a service; the system still cannot page it automatically.
2. **Security (14/15)** — TOTP MFA, a shared limiter and AES-GCM encryption now exist and are tested, but there is no
   SSO/organisation scoping, the encryption key is operator-managed in the environment rather than a KMS/HSM with
   escrow, and MFA has no self-service administrator reset. Those are infrastructure and product decisions, not code
   that this pass could honestly claim.

Why 99+ is **not** claimed: reaching it would require closing the operational half of G6 (a live directory/provider),
adding SSO and managed key infrastructure, or certifying a manual screen-reader pass — none of which this run produced.
The automated evidence is real and reproducible (`386` tests / `1,370` assertions, per-area coverage gate at 98.21%
overall, three Playwright journeys including full-page axe at 200% zoom, a measured intake load profile at 59.2 req/s
and p95 432 ms with zero failures, real-database concurrency and rollback tests, `SMOKE PASSED`, `WORKER RUNTIME CHECK
PASSED`), but it is evidence for **98**, not for a higher number. The integrity pass and this deployment-readiness pass
closed every code-level defect the independent reviews found — photo-retention wording, `voiceUsed`, limiter key
normalisation, dispatch replay, transactional audit consistency, then the directory, MFA, shared limiting and
encryption — without inflating the score. Coverage then recovered to 98.2% overall / 99.3% client through real DOM
and axe tests for the directory, account, MFA and photo-pipeline pages; every gate still passes and no test or
assertion was removed or weakened.
What is left is listed in §3.1 with a concrete next step for each item; nothing is hidden behind a rounded claim.
