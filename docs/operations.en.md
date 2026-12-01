# Operations

Self-hosted operators are responsible for updates, backups, monitoring, and third-party API contracts. The following is the minimum operating baseline.

## Backups

- PostgreSQL: run a daily `pg_dump --format=custom` and store it in encrypted storage separate from the database host.
- Configuration: record required secret names, DNS, callback URLs, the release tag, and the Supabase bundle tag, but not secret values.
- Choose retention and recovery points according to store requirements.
- Test restoration into a separate database at least once per release.

Version 1.0.0 does not use Supabase Storage for application data. If a later deployment enables it, add a separate object backup. Never commit backups, database URLs, or secret keys.

## Updates

1. Read release notes and migrations.
2. Back up the database and configuration.
3. Deploy the new tag to staging.
4. Verify account creation, multiple stores, QR intake, BYOK save and generation, local search screens, permission isolation, and key deletion.
5. Confirm that the store reports Google Business Profile as unavailable and cannot start GBP OAuth, sync or publishing. Keep other provider writes disabled during the rehearsal.
6. After the staging checks pass, repeat the update on the intended Community installation. Compare the release tag and commit with the authenticated `owner-api/version` response and verify the migration ledger in the database.

### Upgrading the v1.0.0 Docker installation

1. Rehearse with a restored copy of the v1.0.0 database. Keep the same Compose project name, PostgreSQL volume, Supabase bundle and encryption keys. Preserve the protected bundle directory at `deploy/self-hosted/supabase/`. A newly bootstrapped bundle generates different secrets.
2. Close public ingress. Stop and drain old Functions, scheduled jobs and any outbox workers. Keep PostgreSQL and Auth available to the migration service. For a public installation, prepare the certificate and origin settings in the [HTTPS guide](self-hosting.en.md#same-origin-https). Docker Engine 28 or later is required.
3. Use the v2.0.1 source at the existing installation path. Change the existing bundle's `COMMUNITY_WEB_IMAGE` to `ghcr.io/yoshi0703/kuchitoru-zero-oss:v2.0.1`. Bootstrap preserves the existing `.env`. The normal `up` command builds the web image from this source.
4. Run `./scripts/self-host.sh --https migrate` against the running database, or use `--dev` for a loopback rehearsal. Check `select version from supabase_migrations.schema_migrations order by version;` against the SQL filenames in `supabase/migrations/`. v2.0.1 includes 33 migrations through `20261201133000`. An original v1.0.0 installation already has the first migration. Resolve any failure before reopening traffic.
5. Start the new services with the same mode and project. Verify store sign-in, the response history and its CSV download, a new QR response, an authenticated API call, and the disabled GBP connection. Check that old responses remain in the owner's history and that only explicitly opted-in responses enter Developer API analysis. Retain the pre-upgrade backup until the new installation has been verified.

### Rehearse restoring the pre-upgrade backup

In an isolated PostgreSQL environment with the required cluster roles, restore the pre-upgrade custom archive into a separate empty database using `pg_restore --exit-on-error --single-transaction`. Check that the v1.0.0 ledger contains only `20260829000000`, compare the expected store and response records, and use the retained v1.0.0 distribution and matching configuration when testing the original application. After reopening writes on v2.0.1, a v1.0.0 archive represents only the pre-upgrade recovery point. Follow the forward-migration procedure under [Incident response](#incident-response) to preserve later writes.

The disposable PostgreSQL 17 rehearsal runs with synthetic data and a private Unix socket. It takes a real v1.0.0-format backup before upgrading a restored copy, checks the migration retry and subsequent no-op run, and restores the v1.0.0 and upgraded backups separately. Run `scripts/test-disaster-recovery.sh --disposable` as a non-root user with PostgreSQL 17 binaries on `PATH`, or use the offline container in the [recovery workflow](../.github/workflows/recovery.yml).

#### Restore the old Compose application while the active installation keeps running

Use a Docker daemon with no existing Supabase containers, preferably on a dedicated restore host. The v1.0.0 bundle uses fixed container names. To restore alongside the active installation on one host, use a separate local daemon with its own Docker data directory, plus the loopback ports below. Keep the active installation running and use its daemon only to record its ID and compare its version, migration ledger and known records before and after the rehearsal.

Prepare a fresh v1.0.0 Git checkout and its official Supabase bundle pinned to `self-hosted/v0.8.0` using the [v1.0.0 self-hosting guide](https://github.com/yoshi0703/kuchitoru-zero-oss/blob/6616b0ac29a92a39b552cc59d64b5daa344839d4/docs/self-hosting.en.md). Copy the retained v1 configuration and encryption keys into the restore bundle and set `COMMUNITY_WEB_IMAGE` to the old web image. Isolate the restore host from public ingress and external integrations before starting services. Keep schedulers and workers disconnected.

Run the block in Bash on the Linux host of the restore daemon, with Docker Engine 28 or later, Docker Compose v2.24.4 or later and `ss` from iproute2. Compose v2.24.4 introduced `!override`, which replaces the published port lists from the pinned bundle. The block creates `community.restore.compose.yml` in the restore bundle and binds Web and the gateway to `127.0.0.1:13000` and `127.0.0.1:18000`, and the pooler to loopback ports `15432` and `16543`. On a dedicated host, open Web from a browser on that host or forward both Web and gateway to the same local port numbers over SSH. Check those local ports before setting up forwarding.

Keep the trusted pre-upgrade custom archive for `postgres` as a read-only original and restore from a copy. Start from the root of the v1.0.0 checkout. Set `archive` to the copy's absolute path, `restore_context` to the restore daemon's local Unix-socket context, and `active_daemon_id` to the ID returned by `docker info --format '{{.ID}}'` in the active installation's Docker context.

Start Auth first, then start the old services once to initialize roles such as `supabase_realtime_admin`. Provision any custom roles on the restore target from retained definitions before loading the archive. The commands keep the initialized database under a different name on the new volume. `--create` restores the original database name, owner, settings and grants. `--create` and `--single-transaction` are incompatible. Keep ownership and ACL restoration enabled.

```bash
set -euo pipefail
: "${archive:?}" "${restore_context:?}" "${active_daemon_id:?}"
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $archive = /* && -f $archive && -r $archive ]] || fail "Use a readable archive copy at an absolute path."

endpoint=$(docker context inspect "$restore_context" --format '{{ (index .Endpoints "docker").Host }}') \
  || fail "Could not inspect the restore Docker context."
[[ $endpoint == unix://* ]] || fail "Use a local Unix-socket context on the restore daemon host."
restore_docker() { docker --context "$restore_context" "$@"; }
restore_daemon_id=$(restore_docker info --format '{{.ID}}') || fail "Could not read the restore daemon ID."
[[ -n $restore_daemon_id && $restore_daemon_id != "$active_daemon_id" ]] \
  || fail "The restore daemon ID must be nonempty and different from the active daemon ID."

project=community-v1-restore
volume="${project}_community-db-data"
containers=$(restore_docker ps --all --quiet --filter "label=com.docker.compose.project=$project") \
  || fail "Could not list restore project containers."
[[ -z $containers ]] || fail "The restore project already has containers."
volumes=$(restore_docker volume ls --quiet --filter "name=^${project}_") \
  || fail "Could not list restore project volumes."
[[ -z $volumes ]] || fail "The restore project already has volumes."
listeners=$(ss -H -ltn '( sport = :13000 or sport = :18000 or sport = :15432 or sport = :16543 )') \
  || fail "Could not check restore port availability."
[[ -z $listeners ]] || fail "A restore port is already listening on this host."

cd deploy/self-hosted/supabase
COMMUNITY_BUILD_SHA=$(git rev-parse HEAD) || fail "Could not read the v1 checkout SHA."
[[ $COMMUNITY_BUILD_SHA = 6616b0ac29a92a39b552cc59d64b5daa344839d4 ]] \
  || fail "The restore checkout must be v1.0.0."
export COMMUNITY_BUILD_SHA
grep -Fxq 'commit=241bb11c0627f2981746d37033f57dbfa81d29b0' .supabase-version \
  || fail "Bootstrap the pinned Supabase self-hosted/v0.8.0 bundle."
export SITE_URL=http://127.0.0.1:13000
export SUPABASE_PUBLIC_URL=http://127.0.0.1:18000
export API_EXTERNAL_URL="$SUPABASE_PUBLIC_URL/auth/v1"
export ADDITIONAL_REDIRECT_URLS="$SITE_URL/auth/**"

(
  set -o noclobber
  cat > community.restore.compose.yml <<'YAML'
services:
  api-gw:
    ports: !override ["127.0.0.1:18000:8000"]
  supavisor:
    ports: !override ["127.0.0.1:15432:5432", "127.0.0.1:16543:6543"]
  web:
    ports: !override ["127.0.0.1:13000:8080"]
YAML
) || fail "Could not create a new restore Compose file."

compose() {
  restore_docker compose --project-name "$project" --env-file .env \
    -f docker-compose.yml -f ../community.compose.yml -f community.restore.compose.yml "$@"
}
compose config --quiet
compose up -d --wait auth
db_container=$(compose ps --quiet db) || fail "Could not identify the restore database container."
[[ -n $db_container ]] || fail "The restore database container is missing."
db_volume=$(restore_docker inspect --format \
  '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' \
  "$db_container") || fail "Could not inspect the restore database mount."
[[ $db_volume = "$volume" ]] || fail "The restore database is using an unexpected volume."
compose up -d --wait --build
test "$(compose exec -T db psql -XwAt -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c "SELECT count(*) FROM pg_roles WHERE rolname = 'supabase_realtime_admin'")" = 1
compose exec -T db pg_restore --list < "$archive" | grep -xE ';[[:space:]]*dbname: postgres'
running=$(compose ps --services --status running)
mapfile -t readers < <(printf '%s\n' "$running" | grep -vx db)
test "${#readers[@]}" -gt 0
compose stop "${readers[@]}"
compose exec -T db psql -Xw -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c 'ALTER DATABASE postgres WITH ALLOW_CONNECTIONS false' \
  -c 'ALTER DATABASE postgres RENAME TO community_bootstrap_v1'
compose exec -T db pg_restore -w --exit-on-error --create \
  -U supabase_admin -d template1 < "$archive"
test "$(compose exec -T db psql -XwAt -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c 'SELECT version FROM supabase_migrations.schema_migrations ORDER BY version')" = 20260829000000
compose exec -T db psql -Xw -v ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c "SELECT datdba::regrole AS owner, has_database_privilege('postgres', datname, 'CREATE') AS migration_can_create FROM pg_database WHERE datname = 'postgres'"
```

Compare the displayed database owner and `postgres` CREATE grant with the pre-upgrade record. If the run started services and a step failed, stop only that restore project with the same context and Compose files. Keep its volume for diagnosis and retry on a fresh restore target. After the comparison, use `compose up -d --wait --build` in the same Bash session to start the restored services.

Check `/_deployment.json` and the authenticated `owner-api/version` against the v1 checkout. Recheck the v1 ledger, store and response counts, and response-history CSV against the pre-upgrade record. Sign in as the original owner and confirm access to the expected stores and denial for an account without access. On a rehearsal with synthetic data, open the existing QR form by its original slug on the restore Web origin and compare the published questions with the saved form. Compare the restored bundle version, Auth redirects and private service addresses with the retained configuration and the intended restore overrides. Recheck the active installation's version, ledger and known records using read-only checks. When finished, stop the restore project with `compose down` in the same Bash session so its volume is preserved.

The #138 job checked Web, login, response history, the published form and tenant isolation after restoring to a separate volume. The job stopped the upgraded services before restoring. [Successful job](https://github.com/yoshi0703/kuchitoru-zero-oss/actions/runs/46670072647/job/142722550527)

The Docker installation does not automatically update the Supabase bundle. Use only the bundle tag specified by the Community release and review the official [update guide](https://supabase.com/docs/guides/self-hosting/updating).

If this database has an existing outbox worker, follow the [outbox upgrade procedure](first-party-outbox.md#upgrade-an-existing-outbox-installation) before applying migrations or starting the new distribution.

## Monitoring

- availability of Web `/_deployment.json` and its `buildSha`, `releaseChannel`, and Supabase URL
- availability of the Web home page
- Supabase gateway, Auth, Functions, and PostgreSQL health
- 5xx rate and function timeouts
- migration failures, job failures, and confirmed external action results
- disk usage, database connections, and last successful backup

Do not log request bodies, Authorization headers, or API keys. Set retention periods for store and correlation IDs. Community does not record Kuchitoru-operated monthly AI usage or provider cost. Monitor provider billing and limits in the operator's own provider accounts.

`supabase/seed.sql` is for evaluation with fictional data. Never run it in production, staging, or recovery environments, and never add it to normal startup, updates, migrations, or database resets.

## Daily AI call limits

In a store’s **AI connections**, the owner can set a single daily limit for review drafts, rewrites, and API key checks across all providers. Leave the field empty for unlimited calls or enter zero to pause new calls. The day starts at 00:00 UTC. An attempt uses a slot once the database accepts it, including attempts that fail or return an unconfirmed result. The page shows accepted, failed, and unconfirmed calls and the token counts received from providers.

Providers can charge for a request even when its result is lost. The app makes one send per accepted operation and keeps the slot when a timeout, connection loss, or provider server error leaves the outcome unconfirmed. This behavior also applies without a daily limit. If a provider reports congestion, wait for the indicated interval before making a new request, which uses a separate slot. The limit counts calls. Check the provider’s billing console for actual charges.

## Incident response

1. If external writes are affected, disable external writes for the affected store.
2. Record the version, time, affected stores, correlation IDs, and external provider status.
3. Roll the web app and Functions back to the previous release.
4. Do not destructively roll back the database; add a forward corrective migration.
5. If cross-store access or secret exposure is suspected, determine scope and rotate affected credentials.
6. Re-test the same path after recovery and record the cause and prevention.

## Secret changes

Losing `AI_CREDENTIALS_MASTER_KEY_V1` makes credentials encrypted with that key version unreadable. Rotate it in this order:

1. Add a new 32-byte standard Base64 `AI_CREDENTIALS_MASTER_KEY_V2`.
2. Keep V1 and set `AI_CREDENTIALS_ACTIVE_KEY_VERSION=2`.
3. Verify new saves and reads of existing credentials in staging.
4. Prepare and test a separate procedure to re-encrypt existing credentials with V2.
5. Remove V1 only after confirming that no row remains encrypted with it.

Never rotate by overwriting a key value. Changing `SESSION_TOKEN_DERIVATION_KEY` invalidates existing public session tokens. Rotate the Turnstile site and secret keys as a pair from the same widget.
