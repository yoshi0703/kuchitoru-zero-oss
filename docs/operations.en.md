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

Use a separate Docker daemon with no other Supabase containers. The v1.0.0 bundle uses fixed container names, so project names alone cannot isolate it on the same daemon. Prepare a v1.0.0 Git checkout and its pinned official Supabase bundle on the restore host. [v1.0.0 self-hosting guide](https://github.com/yoshi0703/kuchitoru-zero-oss/blob/6616b0ac29a92a39b552cc59d64b5daa344839d4/docs/self-hosting.en.md) Carry the retained v1 configuration and encryption keys into the restore copy and set `COMMUNITY_WEB_IMAGE` to the old web image. Set `SITE_URL`, `SUPABASE_PUBLIC_URL`, `API_EXTERNAL_URL` and the Auth redirect allowlist to the private restore URLs. Before starting services, isolate the host from public ingress and external integrations. Keep schedulers and workers disconnected.

Keep the trusted pre-upgrade custom archive for `postgres` in protected storage as a read-only original. Restore from a copy. Run the following in Bash at the root of the v1.0.0 checkout on the restore host. Set `archive` to the copy's absolute path, `restore_context` to the restore daemon's Docker context, and `active_daemon_id` to the ID returned by `docker info --format '{{.ID}}'` on the active installation.

Start Auth first, then start the old services once to initialize roles such as `supabase_realtime_admin`. If the installation uses custom roles, provision them on the restore target from retained definitions before loading the archive. The commands keep the initialized database under a different name on the new volume. `--create` restores the original database name, owner, settings and grants. `--create` and `--single-transaction` are incompatible. Keep ownership and ACL restoration enabled.

```bash
set -euo pipefail
: "${archive:?}" "${restore_context:?}" "${active_daemon_id:?}"
test -r "$archive"
test "$(docker --context "$restore_context" info --format '{{.ID}}')" != "$active_daemon_id"
project=community-v1-restore
volume="${project}_community-db-data"
cd deploy/self-hosted/supabase
export COMMUNITY_BUILD_SHA=$(git rev-parse HEAD)
test "$COMMUNITY_BUILD_SHA" = 6616b0ac29a92a39b552cc59d64b5daa344839d4
compose() {
  docker --context "$restore_context" compose --project-name "$project" \
    --env-file .env -f docker-compose.yml -f ../community.compose.yml "$@"
}
test -z "$(compose ps --all --quiet)"
test -z "$(docker --context "$restore_context" volume ls --quiet --filter "name=^${project}_")"
compose config --quiet
compose up -d --wait auth
test "$(docker --context "$restore_context" inspect --format \
  '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' \
  "$(compose ps --quiet db)")" = "$volume"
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

Compare the displayed database owner and `postgres` CREATE grant with the pre-upgrade record. If a step fails, leave the restored application stopped, resolve the error, and start over on a fresh restore target. After the comparison, run `compose up -d --wait --build` to start the old services, including Web, gateway and Functions. Recheck the v1 build and migration ledger. Compare store and response counts and the response-history CSV. Sign in as an existing administrator and check that expected stores are accessible and an account without access is denied. Stop the restore project with `compose down` when finished.

The #138 job initialized the old services on a separate volume, compared database ownership and grants, and verified Web, login, response history and tenant isolation. [Successful job](https://github.com/yoshi0703/kuchitoru-zero-oss/actions/runs/46661003965/job/142690200357)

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
