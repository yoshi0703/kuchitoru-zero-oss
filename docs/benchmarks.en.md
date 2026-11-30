# Store survey-revision benchmark

This benchmark exercises the PostgreSQL RPC behind
`GET /owner-api/v2/stores/:storeId/survey-revisions`. The RPC checks store
ownership and archive status, reads the store’s revision history, and returns
ordered JSON. The runner loads the Community migrations from the checkout and
calls the existing RPC as `service_role`.

[Owner API route](../supabase/functions/owner-api/app.ts) ·
[Repository RPC adapter](../supabase/functions/_shared/supabase.ts) ·
[Database migration](../supabase/migrations/20260829000000_community_v1.sql)

## Cloud VM result · 2026-12-01 JST

The worktree was clean before editing. Its origin was
`https://github.com/yoshi0703/kuchitoru-zero-oss.git` and
`git rev-parse HEAD` returned `f32d2d0c1ed2fd169e76c532d0a23a0c8ad12e5d`.

| Planned stores | Actual concurrent clients | Measured samples | p50 / p95 / p99 | Transaction errors | PostgreSQL metrics |
| ---: | ---: | ---: | --- | --- | --- |
| 100 | 0 | 0 | Unavailable | Unavailable | Unavailable |
| 1,000 | 0 | 0 | Unavailable | Unavailable | Unavailable |
| 10,000 | 0 | 0 | Unavailable | Unavailable | Unavailable |

The runner exited with status 1 at preflight. The local Docker daemon reported
`No such image: postgres:17.10-bookworm` and its cache contained zero images.
The VM also had no native `postgres`, `initdb`, `psql` or `pgbench`
executables. The runner made no registry request. PostgreSQL startup, migration
loading, seeding, and timing remain unverified on a live database.

The VM ran Debian 13.7, Linux 6.18.57 on x86-64, and Python 3.12.14.
The execution sandbox reported five visible CPUs with a four-CPU cgroup quota
and a 16 GiB memory limit. The local Docker client and daemon were 29.9.2.
These are preflight observations.

## Run on a Cloud VM

Use Python 3.10+ and a local Docker daemon at `/var/run/docker.sock` with a
preloaded PostgreSQL 17 image containing `initdb`, `postgres`, `pg_isready`,
`psql`, and `pgbench`, with the standard `postgres` OS user. The default
image is `postgres:17.10-bookworm`, which matches the database minor version
reported in the baseline migration. Use the same image ID across comparisons.

```bash
bench_dir=$(mktemp -d)
python3 -B benchmarks/store-survey-revisions/run.py \
  --output "$bench_dir/results"
```

Pass `--image` to select an already-loaded PostgreSQL 17 image by tag or ID.
The runner uses the fixed local Unix socket for Docker. It starts one fresh
container with networking disabled, no published ports or bind mounts, a
1 GiB temporary filesystem for PostgreSQL and pgbench logs, 2 CPUs, and
2 GiB of memory shared by driver and database. PostgreSQL listens on a Unix
socket inside the container. Normal completion and handled errors trigger
container cleanup.

## Regression protocol

- Seed a separate database for each store count with one synthetic owner
  and five synthetic revisions per store. Apply the checkout’s migrations,
  retain the schema’s constraints and triggers, and analyze the two queried
  tables. Minimal Auth objects support loading the migration. Verify seed counts,
  ordered owner results, and empty results for a different owner and a missing
  store before timing.
- Run three serial rounds. Rotate the order of the sizes across rounds. Before
  each trial, call the RPC once per store and run an unmeasured 250 requests per
  client. The measured workload uses eight persistent pgbench clients on two
  driver threads, with one RPC per transaction and 2,500 attempts per client.
  Each trial plans 20,000 attempts, or 60,000 per store count across the three
  rounds. Use uniform store selection with the fixed per-round random seeds
  and no transaction retries. Clients issue their next request after the
  previous request finishes.
- Keep the individual trials. The runner calculates nearest-rank p50, p95,
  and p99 from successful transaction times, converts microseconds to
  milliseconds, and records the sample size and error counts. It checks the
  client count from pgbench against the client IDs in the raw log and requires
  a full, error-free sample for a valid trial. A failed or incomplete trial is
  visible in the artifacts and gives a nonzero exit status.
- Start each comparison with a fresh container. Hold the VM class and load,
  PostgreSQL image ID, runner settings, fixture shape, and request mix fixed.
  For each store count, compare the median of the three per-trial percentiles
  and inspect their spread alongside error counts and PostgreSQL counters.
  Repeat changes comparable to the run-to-run variation before calling them
  regressions. There is no automatic timing threshold.

The output directory contains `run.json` with checkout and environment
metadata. A completed trial adds raw pgbench records, console output, and
a JSON summary with successful sample size, reported concurrency, logged
errors, and planned attempts missing from the log. The trial summary also
includes measured-window PostgreSQL table and index counter deltas for
`api.stores` and `private.store_survey_revisions`. These cover sequential and
index scans, index tuple counts, and heap, index, and TOAST buffer activity.
A PostgreSQL buffer read may come from the OS cache or temporary filesystem.

The timed path includes the SQL client round trip, RPC execution, and JSON
result transfer over the Unix socket. It excludes HTTP, PostgREST, Edge and
Auth processing, and all external providers. Uniform reads, warm data,
fixed revision counts, a temporary filesystem, disabled autovacuum, and a
co-located load generator limit what the results can show. The benchmark
supports comparisons for this workload and makes no capacity guarantees.
