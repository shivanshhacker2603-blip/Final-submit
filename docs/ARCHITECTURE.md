# Architecture and technical decisions

## 1. Problem decomposition

| Question | Answer that shaped the design |
|---|---|
| Who is the user? | Two: a person in distress (public intake, no account) and a duty coordinator (authenticated console). |
| What is the expensive mistake? | Acting on a false or duplicated report. Therefore verification and a human gate outrank automation. |
| What must be auditable? | Why an incident was ranked S1 and who approved each action. Hence a deterministic score with visible factors and an append-only audit log. |
| What is out of scope? | Dispatch integrations, telephony, GIS mapping. The prototype stops at a decision a human can act on. |
| What would make it untrustworthy? | A model inventing facts, silently failing, or taking over ranking. Hence schema-bound extraction, explicit engine labels, and deterministic ranking. |

## 2. System architecture

Single deployable unit, layered, no microservices.

```
┌──────────────────────────── Browser ────────────────────────────┐
│ React 18 SPA (Vite build)   public intake · console · signals    │
│ fetch('/api/…') same-origin · in-memory CSRF token              │
└───────────────────────────────┬─────────────────────────────────┘
                                │ HTTP (same origin)
┌───────────────────────────────▼─────────────────────────────────┐
│ Bun.serve → Hono                                                │
│  middleware: request id · security headers · origin guard ·      │
│              body limit · rate limit · session loader            │
│  routes:     /api/auth · /api/incidents · /api/signals · metrics │
│  static:     dist/client with SPA fallback                       │
├──────────────────────────────────────────────────────────────────┤
│ services:  intake pipeline · verification · playbook ·           │
│            incident service (authorization + audit)              │
│ ai:        Gemini client · prompt/schema · heuristic fallback    │
│ data:      repositories (parameterised SQL) → SQLite             │
│ external:  Open-Meteo (corroboration only, 4 s timeout)          │
└──────────────────────────────────────────────────────────────────┘
```

### Component responsibilities

| Module | Responsibility | Must not |
|---|---|---|
| `routes/*` | HTTP shape, auth middleware, status codes | Contain domain rules |
| `services/intake.ts` | Orchestrate extract → assess → rank → persist → plan | Call HTTP directly (facade boundary) |
| `services/verification/` | One module per evidence check (completeness, corroboration, duplicate, weather) plus `rules` and `text` helpers; `index.ts` only conducts | Mutate incidents |
| `services/playbook.ts` | Deterministic action proposals | Dispatch anything |
| `container.ts` / `http/*` | Composition root, error mapping, static client, trusted client-IP hand-off | Contain domain rules |
| `client/lib/useResource.ts` | Fetch lifecycle: request keys, stale-response discarding, abort, retry | Know about a specific endpoint |
| `client/lib/useMutation.ts` | One in-flight mutation, busy key, error/notice slot | Replace `api` or bypass CSRF |
| `client/lib/usePhotoAttachment.ts` | Photo validation, base64 read and the single preview object URL's lifecycle | Know the submission payload |
| `ai/heuristic/` | Offline extraction split into lexicon, normaliser and extractor | Produce facts the text does not contain |
| `services/incidents/` | Operator facade over `reads`, `verification` and `actions`; a status transition and its audit entry are written together, and the facade keeps the old `IncidentService` surface | Trust ids from the client |
| `auth/mfa.ts`, `auth/totp.ts` | TOTP enrolment/verification, hashed single-use challenges and recovery codes, replay CAS on the accepted step | Trust a code without consuming its challenge |
| `http/rate-limiter.ts` | Shared database counters with a bounded in-process fallback; hashed keys | Read-then-write counters |
| `security/encryption.ts` | AES-256-GCM field encryption, versioned ciphertext, rotation window | Store keys in the database |
| `db/responders.repository.ts` | Directory queries, evidence validation and duplicate prevention by unique index | Trust client-supplied verification |
| `services/live-signals/` | One module per connector (`gdacs`, `tfl`), shared parser/value helpers, and a synchroniser that alone validates, dedupes, writes and audits | Let a connector write or dedupe |
| `ai/extractor.ts` | Engine selection, schema validation, normalisation | Leak provider errors to users |
| `db/*.repository.ts` | SQL and row mapping | Business rules |
| `shared/schemas/` | One module per contract domain (common, extraction, intake, signals, auth, incidents, responses), re-exported from `index.ts` | Treat a response shape as validated input |
| `shared/*` | Contracts, vocabulary, priority, sanitisation | Import server-only modules |

The dependency direction is one-way: `client`/`routes` → `services` → `db`/`ai` → `shared`.

## 3. Data flow of one report

1. `POST /api/incidents` arrives (public, rate limited, origin-checked, ≤ 6 MB, schema-validated).
2. Photo, if present, is decoded and sniffed by magic bytes; declared MIME alone is not trusted.
3. Text is stripped of control characters and markup, whitespace-normalised and length-capped.
4. Extraction runs: Gemini with a JSON response schema, or the deterministic extractor. Output is validated;
   invalid model output is discarded in favour of the fallback, and the reason is stored as `engine_note`.
5. `redactPersonalData` produces the shareable text (phones, emails, long identifiers).
6. Verification runs four checks (completeness, signal corroboration, live weather, duplicate/conflict scan) and
   derives `verificationStatus` + evidence strength. The signal scan, weather lookup and duplicate scan are independent,
   so they run concurrently.
7. Priority is computed from severity, life threat, scale (log2), vulnerable groups and verification.
8. Incident, signal links, proposed actions and four audit entries are persisted in one request; actions and the four
   audit rows are each written with a single multi-row insert (chunked below D1's bound-parameter ceiling).
9. The public response returns a receipt — structured facts, checks, evidence and proposed actions — deliberately
   without raw text from anyone else.

## 4. Database design (SQLite)

| Table | Purpose | Key columns | Indexes |
|---|---|---|---|
| `users` | Operator accounts | `email` unique, `password_hash` (PBKDF2-SHA256, 100k) | unique email |
| `sessions` | Server-side sessions | `token_hash` PK, `user_id`, `csrf_token`, `expires_at` | user, expiry |
| `incidents` | Structured report + assessment (`voice_used` keeps cumulative dictation provenance) | `priority_band`, `status`, `category`, `region`, JSON arrays | created, status+created, band+score, category+region+created |
| `signals` | Independent evidence | `kind`, `area`, `category`, `observed_at`, `source_url` | observed, category+observed, source_url (dedupe) |
| `incident_signals` | Evidence link with relation | `(incident_id, signal_id)` PK, `relation` | PK |
| `actions` | Human-approved responses | `incident_id`, `status`, `decided_*` | incident, status+created |
| `audit_log` | Append-only, hash-chained trail (`prev_hash`, `hash`; SHA-256 over prev hash, row identity, event, actor, detail and time; unique `prev_hash` is the chain CAS) | `entity`, `entity_id`, `event`, `actor`, `prev_hash`, `hash` | entity+entity_id+created, unique prev_hash |
| `dispatch_receipts` | Consumed delivery ids; the primary-key INSERT is the replay check | `delivery_id` PK, `incident_id`, `action_id`, `status`, `received_at` | delivery_id, action_id |
| `responders` | Operator directory; verification status + source, availability only with a named source, `sample` rows for training data | identity, organisation, category, region, contacts, `verification_status`, `availability`, timestamps | unique (name_key, region_key), category+region, verification |
| `rate_limits` | Shared fixed-window counters (one row per hashed key) | `key` PK, `count`, `reset_at` | key, reset_at |
| `mfa_challenges` | Single-use second-factor challenges (hashed ids) | `id` PK, `user_id`, `attempts`, `expires_at`, `consumed_at` | user, expiry |
| `mfa_recovery_codes` | One-time recovery codes (hashed) | `id` PK, `user_id`, `code_hash`, `used_at` | user+used |

JSON arrays are used for short, bounded lists (needs, hazards) because they are always read whole with the incident.
Foreign keys are enforced; `ON DELETE CASCADE` keeps dependent rows consistent. Migrations are idempotent and recorded
in `schema_migrations`.

## 5. API surface

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | public | Liveness + which engine is active |
| `GET` | `/api/metrics` | operator | Queue load, bands, pending approvals |
| `POST` | `/api/auth/login` | public + rate limit | Issue session cookie + CSRF token |
| `POST` | `/api/auth/logout` | operator + CSRF | Revoke session |
| `GET` | `/api/auth/me` | operator | Current user + CSRF token |
| `POST` | `/api/incidents` | public + rate limit | Intake |
| `GET` | `/api/incidents` | operator | Filtered, paginated queue |
| `GET` | `/api/incidents/:id` | operator | Full incident |
| `PATCH` | `/api/incidents/:id` | operator + CSRF | Status transition |
| `POST` | `/api/incidents/:id/verify` | operator + CSRF | Human verification |
| `POST` | `/api/incidents/:id/reanalyse` | operator + CSRF | Re-run verification |
| `GET` | `/api/incidents/:id/audit` | operator | Audit trail |
| `POST` | `/api/incidents/:id/actions/:actionId/decision` | operator + CSRF | Approve / block |
| `POST` | `/api/incidents/:id/actions/:actionId/complete` | operator + CSRF | Complete an approved action |
| `GET` | `/api/signals` | operator | Recent signals |
| `POST` | `/api/signals` | operator + CSRF | Record a signal |
| `POST` | `/api/signals/sync` | operator + CSRF | Pull GDACS alerts and TfL disruptions, deduplicated by URL |

Details and payloads: [API.md](API.md).

## 6. Key decisions and trade-offs

| Decision | Why | Cost accepted |
|---|---|---|
| **Deterministic priority, model-only extraction** | Life-safety ranking must be reproducible and explainable; models drift. | Less expressive than a learned ranker; weights are explicit policy. |
| **Human approval gate** | A model or malicious report must not trigger field operations. | Slower than full automation — intentional. |
| **Two extraction engines, one schema** | Product stays functional without credentials and degrades transparently. | Fallback quality is lower; the UI and audit trail label it. |
| **Verification refuses to average contradictions** | A false S1 costs resources; a hidden contradiction is worse. | More incidents stay `unverified` until a human acts. |
| **SQLite + explicit SQL over an ORM** | Zero infrastructure, fully readable queries, no N+1 surprises, easy audit. | Single writer; migration path needed for scale. |
| **Server-side sessions instead of JWT** | Instant revocation; no token replay after logout. | One database read per request (indexed PK). |
| **Same-origin SPA served by the API** | No CORS surface, cookies just work, one deployment artifact. | Client rebuild needed for production changes. |
| **Hash router instead of a routing library** | Deep links work anywhere, zero extra dependency. | No nested layouts or code splitting yet. |
| **In-memory rate limiter** | Adequate for one console instance; no Redis dependency. | Not shared across processes (documented limitation). |

## 7. Efficiency notes

- **No N+1:** one batched actions query per queue page; signal links are loaded only for a single incident.
- **Concurrent evidence:** signal corroboration, live weather and duplicate scanning run in parallel, so a slow provider
  no longer adds its latency after the database reads.
- **Batched writes:** an intake's proposed actions and four audit entries use multi-row inserts instead of one round trip
  per row; metrics aggregates run concurrently.
- **Indexes** cover every filter and sort used by the queue and audit views, plus `signals.source_url` for connector
  dedupe.
- **Pagination** is enforced server-side (`pageSize` ≤ 50, default 20).
- **Weather lookups** are cached for 5 minutes per rounded coordinate, capped at 200 entries, with a timeout.
- **Live feeds** are pulled on demand (never on a read path), bounded per feed, sanitised, and skipped when already seen.
- **Search** is debounced (300 ms) client-side and escapes `LIKE` wildcards.
- **Static assets** are served with immutable caching for hashed filenames; HTML is `no-cache`.
- **Login cost** is dominated by PBKDF2-SHA256 (100k iterations), which is intentional; attempts are rate limited per
  address and per account.
- **Bounded work everywhere:** input length caps, array caps from the schema, audit query cap, request body cap.

Known bottlenecks, in order: model latency (1–3 s synchronous on intake), the live weather lookup (bounded at 4 s, now
concurrent with other checks; a candidate for background enrichment), PBKDF2 under login bursts, and SQLite's single
writer under concurrent mutations. The repository interfaces are where those would be swapped.

## 8. Testing seams

`createServerContext({ config, db, now, fetchImpl })` builds the exact production graph with an injected clock and
fetch implementation, so API tests need no network and no port. `createWeatherChecker`, `createGeminiClient`,
`createExtractor` and the live connectors are independently testable, and the priority/verification logic is pure.
`createFileAssets` is tested against a temp directory, including encoded traversal attempts.

The deployed Worker has its own seam: `scripts/worker-check.ts` starts `dist/worker.js`
under `wrangler dev` (workerd) with a local D1 binding and drives real routes through it, so a
runtime-only incompatibility is caught in CI rather than at publish time.
