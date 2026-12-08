# Deployment

Lifeline Bridge has two supported targets sharing one application graph:

- **Bun, single process** — the API and the built SPA on one port with SQLite on local disk. One container/VM, one
  backup, no CORS, no cache invalidation between tiers.
- **Cloudflare Worker** — `src/server/worker.ts` with D1 (`env.DB`) and static assets (`env.ASSETS`). This is what the
  Freebuff Sites deployment runs; `bun run build:worker` produces the ESM bundle that `wrangler.jsonc` points at.

## 1. Build and run (Bun)

```bash
bun install --frozen-lockfile
bun run build                      # produces dist/client
APP_ENV=production PORT=8080 bun run src/server/index.ts
```

Validate both runtimes before publishing:

```bash
bun run test:smoke    # Bun server: cookies, CSRF, intake, approval, SPA, cleanup
bun run test:worker   # workerd via wrangler dev: D1 write, 401 gate, env.ASSETS
bun run test:e2e      # Chromium journey against an isolated database
```

Before the first start:

```bash
cp .env.example .env
# set DATABASE_PATH to a persistent volume path,
# set GEMINI_API_KEY if AI extraction is desired,
# leave COOKIE_SECURE unset (production defaults to true).
```

The process:

- creates the database directory and applies migrations idempotently on boot;
- prints the effective URL (useful when `PORT=0` asks for an ephemeral port);
- warns if no operator account exists;
- handles `SIGINT`/`SIGTERM` by stopping the listener, clearing the session sweep and closing SQLite.

Create the first operator once:

```bash
SEED_OPERATOR_EMAIL=you@org.example SEED_OPERATOR_PASSWORD='<12+ chars>' bun run seed
```

Then remove `SEED_OPERATOR_PASSWORD` from `.env`. `seed` also inserts demo signals/incidents through the real intake
pipeline when the database is empty; skip it for a clean production database.

## 2. Required environment

| Variable | Production value |
|---|---|
| `APP_ENV` | `production` (strict CSP, no inline script, Secure cookies) |
| `PORT` | port your proxy forwards to |
| `DATABASE_PATH` | absolute path on persistent storage, e.g. `/var/lib/lifeline/lifeline.sqlite` |
| `COOKIE_SECURE` | leave unset (true in production); set `false` only for plain-HTTP testing |
| `ALLOWED_ORIGINS` | only if a separate admin origin must call the API |
| `GEMINI_API_KEY` | set via secret manager, never committed |
| `WEATHER_ENABLED` | `true` if the host has outbound HTTPS |
| `DISPATCH_WEBHOOK_URL` | empty (optional). HTTPS endpoint that receives approved actions |
| `DISPATCH_WEBHOOK_SECRET` | empty; required when the URL is set, at least 16 characters |

## 3. Reverse proxy and TLS

Terminate TLS at a proxy and forward to the app on loopback. The app binds `127.0.0.1` and **deliberately ignores**
`X-Forwarded-For` / `X-Real-IP` for rate-limit keys (they are client-controlled). Consequences:

- Rate limiting sees the proxy's address, so all clients share one bucket.
- To fix this properly, add a trusted-proxy mode that reads a header only from known proxy addresses, or move rate
  limiting to a shared store keyed by authenticated user.

Minimal Caddy example (automatic TLS):

```caddyfile
bridge.example.org {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8080
}
```

Nginx: proxy `/` to `127.0.0.1:8080`, set `proxy_set_header Host $host`, enable HTTP/2 and HSTS at the edge. Do not
strip the `Set-Cookie` header.

## 4. Process supervision

Example systemd unit (adjust paths/user):

```ini
[Unit]
Description=Lifeline Bridge
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=lifeline
WorkingDirectory=/opt/lifeline-bridge
EnvironmentFile=/opt/lifeline-bridge/.env
ExecStart=/usr/local/bin/bun run src/server/index.ts
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/lifeline

[Install]
WantedBy=multi-user.target
```

## 5. Data protection

- Back up `DATABASE_PATH` plus `-wal`/`-shm` together, or use `sqlite3 <db> ".backup <target>"` on a schedule.
- The file contains sensitive report text. Use disk encryption and restrict file permissions (the service user only).
- Retention: reports contain PII. Define a retention window and delete/anonymise resolved incidents accordingly; there
  is no automatic purge in this prototype.
- `raw_text` is never shown outside an authenticated session, and is AES-256-GCM encrypted at rest when
  `DATA_ENCRYPTION_KEY` is set (recommended for every deployment). Without the key the column stays plaintext and MFA
  enrolment is unavailable, and `/api/health` reports `security.encryptionAtRest: false`.

### Encryption key management

```bash
# 32 bytes, base64url; generate once per environment and store in the secret manager
bun -e "console.log(crypto.getRandomValues(new Uint8Array(32)).toBase64())"
```

- The key is read only from the environment; it is never written to the database, logs or source.
- Startup encrypts any plaintext `raw_text` rows in place, idempotently. Keep a database backup before the first boot
  with a new key.
- **Rotation:** move the old key to `DATA_ENCRYPTION_KEY_PREVIOUS`, set the new key, restart. New writes use the new key
  and old rows decrypt through the previous-key list. Once all rows have been read/rewritten (or on a maintenance
  window with the migration script), remove the previous key. Removing it while ciphertext still uses it makes those
  rows unreadable; that is irreversible without the key, so keep a backup.
- **Rollback:** an older build ignores the key and reads ciphertext as plaintext (`v1.…`), so rolling back the *code* is
  safe only if the previous build already had decryption. Take a backup before rotating.

### Two-factor authentication

MFA is enabled per account from `#/account` after `DATA_ENCRYPTION_KEY` is configured. The server stores only an
encrypted TOTP secret and hashed, one-time recovery codes. `MFA_ISSUER` labels the authenticator entry. A lost device
is recovered with a stored recovery code; there is no administrator reset endpoint, so keep recovery codes offline. If
all factors are lost, an operator with database access must clear `mfa_secret_enc`/`mfa_enabled_at` for that account and
that action should be audited operationally.

### Shared rate limiting

Budgets live in the `rate_limits` table so every instance using the same database shares them. On Cloudflare, D1 is the
shared store; on SQLite, the file is the single shared store for that host. If the database is unavailable the limiter
falls back to a bounded in-process limiter (protection continues, distributed counting does not) and `/api/health`
reports `security.rateLimits: degraded-local`; alert on that value.

## 6. Scaling path

| Need | Change |
|---|---|
| Multiple app instances | Limits already share the database; move sessions to the same shared store (Redis/Postgres) and SQLite to PostgreSQL (repository interfaces are the seam) |
| More intake volume | Enqueue extraction (background worker) instead of doing it inside the request; return a receipt to poll |
| Faster weather | Fetch conditions asynchronously and attach when available; keep the timeout-bounded synchronous call as fallback |
| Multi-organisation | Add `org_id` to users/incidents/actions and scope every query by it |

## 7. Post-deploy checklist

1. `GET /api/health` returns `{"status":"ok"}` with `geminiConfigured` matching your configuration.
2. `GET /` returns HTML with `content-security-policy` and `x-frame-options: DENY`.
3. `APP_ENV=production` → no `'unsafe-inline'` in `script-src`.
4. Sign in, submit a report, approve an action, confirm the entry appears in the audit trail.
5. `POST /api/incidents` without a cookie works; `GET /api/incidents` without a cookie returns `401`.
6. `GET /api/health` reports `security.encryptionAtRest`, `security.mfaAvailable` and `security.rateLimits` as expected.
7. `GET /api/responders` requires a session; sample rows are labelled and no availability is claimed without a source.
8. Enrol MFA, sign out, sign in with a code, then use one recovery code and confirm it cannot be reused.
9. Submit from a foreign `Origin` and confirm `403 origin_not_allowed`.
10. Restart the process and confirm the incident and session behaviour you expect (sessions survive restart; expired
    sessions are swept).
