# Developer locations rehearsal

This synthetic end-to-end rehearsal exercises Developer API
`GET /locations` through a disposable loopback Supabase gateway, the actual
Edge Function and Data API, and PostgreSQL. It uses a single synthetic
location. The separate 100/1,000/10,000-store benchmark measures the
survey-revision RPC directly in PostgreSQL and uses a different fixture and
latency boundary.

## Run on a disposable Linux VM

Use Node.js 24, the repository-pinned pnpm and Supabase CLI, and a local
Docker daemon at `/var/run/docker.sock`. Package and container downloads may be
needed for setup.

```sh
corepack pnpm install --frozen-lockfile
node scripts/run-developer-locations-rehearsal.mjs test-results/developer-locations-rehearsal.json
```

The GitHub Ubuntu workflow reserves ports 56320–56329 and 58084 before
downloads, following [PR #52](https://github.com/yoshi0703/kuchitoru-zero-oss/pull/52).
It preloads the CLI's Edge Runtime 1.74.2 from GHCR by digest. The runner
uses the same GHCR registry and the checkout's fixed Supabase ports. It copies
the committed Supabase sources from `HEAD` to a fresh project and verifies that
Docker publishes the stack only on loopback. Startup applies the migrations.
Edge Functions use generated local fixtures, and cleanup removes the stack and
data created by the runner. The PR workflow uploads the synthetic JSON.

The rehearsal confirms a generated `example.test` user explicitly via the
local Auth Admin API. It signs in that user, creates one location through the
owner API, and issues one developer token with only `locations:read`. The
same token is used for both phases. Each phase makes four warm-up calls
and 36 timed calls, at concurrency 1 and then 4. The 80 calls fit within
the existing 120-per-token-per-minute limit even if they all land in one
window. Including up to 24 unauthenticated readiness checks and four setup
requests, the runner makes at most 108 HTTP calls. The client counts each
warm-up and measured response without retries.

The JSON records environment, duration, attempts, observed in-flight
concurrency, each HTTP status including 429, and transport, timeout, body-read
and response-validation errors. It reports nearest-rank p50, p95 and p99
in milliseconds for all HTTP responses with a fully read body, and separately
for validated successful responses. Warm-ups are reported separately. The
runner writes an artifact if setup fails and returns nonzero if it cannot
complete or if an unexpected outcome occurs.

The sample is small and uses one local location, one token, and two
concurrency settings. Client timings include the loopback HTTP round trip and
the response body. The rehearsal makes no capacity claims.
