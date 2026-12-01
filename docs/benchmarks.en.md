# Store survey-revision benchmark

This benchmark exercises the PostgreSQL RPC behind
`GET /owner-api/v2/stores/:storeId/survey-revisions`. The RPC checks store
ownership and archive status, reads the store’s revision history, and returns
ordered JSON. The runner loads the Community migrations from the checkout and
calls the existing RPC as `service_role`.

[Owner API route](../supabase/functions/owner-api/app.ts) ·
[Repository RPC adapter](../supabase/functions/_shared/supabase.ts) ·
[Database migration](../supabase/migrations/20260829000000_community_v1.sql)

## Measured result on December 1, 2026 (JST)

The GitHub Actions runner completed all nine trials using PostgreSQL 17.10, eight
concurrent clients, two container CPUs and 2 GiB of container memory. Each row
shows the median of the three per-trial percentiles. Each trial submitted 20,000
requests. [Workflow and raw samples](https://github.com/yoshi0703/kuchitoru-zero-oss/actions/runs/46479778299)

| Synthetic stores | Successful requests | Errors or missing requests | p50 (ms) | p95 (ms) | p99 (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 60,000 | 0 | 0.767 | 1.443 | 50.123 |
| 1,000 | 60,000 | 0 | 0.726 | 1.360 | 49.645 |
| 10,000 | 60,000 | 0 | 0.795 | 1.499 | 50.027 |

Both tables recorded 60,000 index scans and zero sequential scans per size.
At 10,000 stores the revision table recorded 4,145 heap buffer reads over the
three timed windows. All nine trials had a p99 between 49.160 and 50.623 ms.
The measurements do not isolate the cause of the tail latency. Authentication,
HTTP, Edge processing and provider latency are outside the timed section.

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
