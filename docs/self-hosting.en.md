# Install with Docker Compose

This is the production self-hosting path. It pins the official Supabase self-hosted bundle at `self-hosted/v0.8.0` (commit `241bb11c0627f2981746d37033f57dbfa81d29b0`) and adds the Community web app, migration, and Edge Functions through a thin Compose override.

## 1. Prepare

Install Docker Engine 28 or newer with Docker Compose 2.24.4 or newer, Git, and OpenSSL. HTTPS mode uses the included nginx proxy. For public use, prepare a DNS name and a matching certificate chain and private key.

```bash
git clone https://github.com/yoshi0703/kuchitoru-zero-oss.git
cd kuchitoru-zero-oss
./scripts/self-host.sh bootstrap
```

`bootstrap` expands the official bundle into `deploy/self-hosted/supabase/` and generates these Community secrets in addition to the Supabase keys. It does not print generated values, and it creates `.env` with mode `0600` so only its owner can read or write it. The directory is ignored by Git.

- `AI_CREDENTIALS_MASTER_KEY_V1`
- `SESSION_TOKEN_DERIVATION_KEY`
- `RATE_LIMIT_HMAC_KEY`
- `MEO_JOBS_TOKEN`

## 2. Required configuration

Open `deploy/self-hosted/supabase/.env` and first configure these official bundle values for production:

- `ADDITIONAL_REDIRECT_URLS`: allowed authentication callback URLs
- `DASHBOARD_USERNAME` and the generated `DASHBOARD_PASSWORD`
- `SMTP_*`: production confirmation-email delivery

Then configure these Community values:

- `AI_CREDENTIALS_ACTIVE_KEY_VERSION=1`
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` from the same Cloudflare Turnstile widget

To use AI, set the `*_INTERVIEW_MODEL`, `*_REVIEW_MODEL`, and `*_REWRITE_MODEL` values together for each provider you enable. The provider prefixes are `OPENAI`, `GEMINI`, `DEEPSEEK`, `XAI`, and `ANTHROPIC`. Choose model IDs from each provider's current documentation. A partial three-value set is rejected as misconfiguration. All providers may remain blank; Functions still start and non-AI APIs remain available.

The Compose override maps `SITE_URL` to `ALLOWED_ORIGINS` and `MEO_APP_ORIGIN`. It also passes the official bundle's generated `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `JWT_JWKS` to Functions.

## 3. Optional external connections

Set all three values together when enabling Google Business Profile:

```dotenv
GOOGLE_BUSINESS_CLIENT_ID=
GOOGLE_BUSINESS_CLIENT_SECRET=
GOOGLE_BUSINESS_REDIRECT_URI=https://community.example.invalid/functions/v1/meo-api/oauth/google/callback
```

Set all three required values together when enabling Instagram:

```dotenv
INSTAGRAM_APP_ID=
INSTAGRAM_APP_SECRET=
INSTAGRAM_REDIRECT_URI=https://community.example.invalid/functions/v1/meo-api/oauth/instagram/callback
INSTAGRAM_API_VERSION=v25.0
```

For key rotation on a running deployment, follow the [credential rotation guide](credential-rotation.en.md).

Background jobs default to `MEO_JOBS_ENABLED=false`. Enable them only when a scheduler calls `meo-jobs`, using the generated `MEO_JOBS_TOKEN` as its bearer token.

## 4. Start

### Local development

Development mode publishes the app, API gateway, and pooler only on Docker's IPv4 loopback. It enables HTTP for the developer token endpoints on that local installation. The existing commands without a mode flag select development mode.

```bash
./scripts/self-host.sh --dev config
./scripts/self-host.sh --dev up
./scripts/self-host.sh --dev status
```

Fresh bundles use <http://127.0.0.1:3000> for the app and <http://127.0.0.1:8000> for the gateway. If an existing bundle still uses `localhost` and you want to switch to `127.0.0.1`, update `SITE_URL`, `SUPABASE_PUBLIC_URL`, `API_EXTERNAL_URL`, and any configured callback URLs together. The browser must use the exact `SITE_URL` origin. Keep Docker's default private bridge networking and do not forward these ports to another host. If you previously published any plaintext ports, stop that stack before starting the updated configuration. Use `pnpm supabase:start` for the separate Supabase CLI development stack so its bridge defaults to loopback too.

For local evaluation only, explicitly load the fictional account and store. Never run this command in production.

```bash
./scripts/self-host.sh --dev seed
```

Only this command starts the `community-seed` profile and applies `supabase/seed.sql`.

### Same-origin HTTPS

The app and browser-facing Supabase routes share one HTTPS origin. Only the nginx TLS port is published. nginx replaces client-supplied forwarding metadata before routing to Envoy's loopback-only listener in their shared network namespace. Edge Runtime is on a separate Docker bridge shared only with Envoy. Keep Envoy ports 8000 and 8001 and Edge port 9000 private. Use the supplied Compose network settings and keep unrelated workloads off the Edge bridge.

nginx and both Envoy listeners record only HTTP status and duration in their access logs. GoTrue, Edge Runtime, and other components have separate logging settings. Review their logs independently before enabling export or broad access.

```bash
export KUCHITORU_HTTPS_HOST=community.example.invalid
export KUCHITORU_HTTPS_CERT_FILE=/etc/kuchitoru/tls/fullchain.pem
export KUCHITORU_HTTPS_KEY_FILE=/etc/kuchitoru/tls/privkey.pem
./scripts/self-host.sh --https config
./scripts/self-host.sh --https up
./scripts/self-host.sh --https status
```

Replace the example name and paths with your hostname and operator-managed PEM files. The proxy mounts them read-only. Set `KUCHITORU_HTTPS_PORT` if using a port other than 443. `KUCHITORU_HTTPS_BIND=127.0.0.1` restricts HTTPS to the local machine for testing. HTTPS mode derives `SITE_URL`, `SUPABASE_PUBLIC_URL`, and `API_EXTERNAL_URL` from this origin. Use that origin for callback URLs and in any developer API client. Studio and the pooler remain internal in this configuration. Use the same environment and mode for status, logs, and shutdown. Stop the current stack before switching modes.

The first start applies migrations to an empty database. Create the first account and stores through the application. The dispatcher routes these Functions:

- `owner-api`
- `developer-api`
- `public-interview`
- `meo-api`
- `meo-jobs`
- `meo-workspace`

The Compose override pins the dispatcher's global `VERIFY_JWT` setting to `false` because the dispatcher cannot configure it per Function. `owner-api`, `meo-workspace`, and the `/v1/*` routes in `meo-api` verify users through Supabase user middleware inside each Function. The `meo-api` OAuth flow checks stored state at the callback. It then checks the browser challenge on the authenticated completion route. `meo-jobs` compares its dedicated bearer token, while `public-interview` uses publishable-key middleware.

## 5. Verify

1. Create an account and sign in through the confirmation email.
2. Create multiple stores and verify store-scoped operator isolation.
3. Submit a QR response and verify response history.
4. Save a dedicated AI key for one store and confirm that only its final four characters appear.
5. Verify drafting, the local search workspace, and key deletion.
6. Confirm no secret appears in browser Network data, server logs, or the JavaScript bundle.
7. Confirm external writes are disabled by default, run only after an owner/admin enables the store setting and an owner, admin, or editor sends `confirmed: true`, and reject analysts.

## Stop and logs

```bash
./scripts/self-host.sh --https logs
./scripts/self-host.sh --https down
```

`down` preserves persistent volumes. The script intentionally provides no shortcut for destructive `docker compose down -v`.

Before public exposure, follow the official [Supabase Docker self-hosting guide](https://supabase.com/docs/guides/self-hosting/docker) for secrets, SMTP, TLS, CORS, network controls, and backups. See [operations.en.md](operations.en.md) for updates and recovery.
