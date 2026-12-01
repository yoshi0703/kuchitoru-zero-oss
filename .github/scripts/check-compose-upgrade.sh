#!/usr/bin/env bash
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -d "${RUNNER_TEMP:?}" ]]
repo=$(git rev-parse --show-toplevel)
v1=6616b0ac29a92a39b552cc59d64b5daa344839d4
v2=47585c68afd5e95a7798534b74828345bbc1587a
[[ "$(git rev-parse 'v1.0.0^{}')" == "$v1" && "$(git rev-parse 'v2.0.1^{}')" == "$v2" ]]
[[ -z "$(docker ps -aq --filter 'name=^/supabase-db$')" ]]
[[ -z "$(docker volume ls -q --filter 'label=com.docker.compose.project=community-ci-compose-upgrade')" ]]
[[ -z "$(docker volume ls -q --filter 'label=com.docker.compose.project=community-ci-compose-restore')" ]]

base=$(mktemp -d "$RUNNER_TEMP/zero-compose-upgrade.XXXXXXXX")
chmod 700 "$base"
active="$base/active"
restore="$base/restore"
export COMPOSE_PROJECT_NAME=community-ci-compose-upgrade
source="$active"
release="$v1"
started=no
mock_pid=
compose() (
  export COMMUNITY_BUILD_SHA="$release"
  cd "$source/deploy/self-hosted/supabase"
  args=(--env-file .env -f docker-compose.yml -f ../community.compose.yml)
  if [[ "$release" == "$v2" ]]; then args+=(-f ../community.dev.compose.yml -f "$base/current.yml")
  else args+=(-f "$base/legacy.yml"); fi
  docker compose "${args[@]}" -f "$base/fixture.yml" "$@"
)
cleanup() {
  if [[ "$started" == yes ]]; then compose down -v --remove-orphans >>"$base/compose.log" 2>&1 || true; fi
  if [[ -n "$mock_pid" ]]; then kill "$mock_pid" 2>/dev/null || true; fi
  # The upstream storage service can create root-owned files in its bind mount.
  sudo -n chown -R "$(id -u):$(id -g)" -- "$base" >/dev/null 2>&1 || true
  git -C "$repo" worktree remove --force "$active" >/dev/null 2>&1 || true
  git -C "$repo" worktree remove --force "$restore" >/dev/null 2>&1 || true
  rm -rf "$base"
}
trap cleanup EXIT

# Only the local challenge and legacy host port bindings are supplied by the fixture.
cat > "$base/fixture.yml" <<'YAML'
services:
  functions:
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      SUPABASE_URL: http://kong:8000
      KUCHITORU_LOCAL_INTEGRATION: "1"
      TURNSTILE_SITEVERIFY_URL: http://host.docker.internal:4175/turnstile/v0/siteverify
YAML
cat > "$base/current.yml" <<'YAML'
services:
  api-gw:
    networks:
      community-edge:
        aliases: [kong]
YAML
cat > "$base/legacy.yml" <<'YAML'
services:
  api-gw:
    ports: !override ["127.0.0.1:8000:8000"]
  supavisor:
    ports: !override ["127.0.0.1:5432:5432", "127.0.0.1:6543:6543"]
    ulimits:
      nofile:
        soft: 100000
        hard: 100000
  web:
    ports: !override ["127.0.0.1:3000:8080"]
YAML

git worktree add --detach "$active" "$v1"
git worktree add --detach "$restore" "$v1"
umask 022
stage() {
  local label=$1
  shift
  if ! "$@" >>"$base/compose.log" 2>&1; then
    printf '%s failed\n' "$label" >&2
    compose ps --all 2>/dev/null || true
    grep -Eio 'no space left on device|no matching manifest|permission denied|failed to compute cache key|dependency failed to start|context deadline exceeded|connection refused|address already in use|unhealthy|exited \([0-9]+\)|ERROR: (syntax error|invalid input syntax|could not|relation|function|role|duplicate|must be owner)' "$base/compose.log" | sort -u >&2 || true
    for service in functions supavisor; do
      printf '%s known log signatures:\n' "$service" >&2
      compose logs --no-color --tail 100 "$service" 2>/dev/null |
        grep -Eio 'bus error|SIGBUS|SIGSEGV|segmentation fault|panicked at|BOOT_ERROR|worker boot error|failed to (create worker|load module|start application)|no such file or directory|operation not permitted|permission denied|cannot modify limit|no space left on device|allocation failed|out of memory|certificate verify failed|UnknownIssuer|network is unreachable|connection refused|Module not found|401 Unauthorized|403 Forbidden|404 Not Found' |
        sort -u >&2 || true
    done
    compose logs --no-color --tail 30 community-migrate 2>/dev/null |
      grep -Eio 'permission denied for (database|schema|table) [a-zA-Z0-9_.-]+|role "[a-zA-Z0-9_.-]+" does not exist|function auth\.jwt\(\) does not exist|read-only transaction' |
      sort -u >&2 || true
    return 1
  fi
  printf 'PASS %s\n' "$label"
}
(umask 077; touch "$base/compose.log")
stage 'bootstrap official v1 bundle' "$active/scripts/self-host.sh" bootstrap
bundle="$active/deploy/self-hosted/supabase"
cfg="$bundle/.env"
secret=$(openssl rand -hex 24)
export KUCHITORU_INTEGRATION_TURNSTILE_SECRET="$secret"
export KUCHITORU_INTEGRATION_TURNSTILE_TOKEN="$(openssl rand -hex 24)"
export KUCHITORU_INTEGRATION_DEVELOPER_TURNSTILE_TOKENS="$(openssl rand -hex 24),$(openssl rand -hex 24),$(openssl rand -hex 24)"
sed -i \
  -e 's|^SITE_URL=.*|SITE_URL=http://127.0.0.1:3000|' \
  -e 's|^SUPABASE_PUBLIC_URL=.*|SUPABASE_PUBLIC_URL=http://127.0.0.1:8000|' \
  -e 's|^API_EXTERNAL_URL=.*|API_EXTERNAL_URL=http://127.0.0.1:8000/auth/v1|' \
  -e 's|^TURNSTILE_SITE_KEY=.*|TURNSTILE_SITE_KEY=compose-fixture|' \
  -e "s|^TURNSTILE_SECRET_KEY=.*|TURNSTILE_SECRET_KEY=$secret|" "$cfg"
chmod 600 "$cfg"
cp -a "$bundle" "$restore/deploy/self-hosted/supabase"
cp "$cfg" "$base/original.env"
node "$repo/scripts/local-turnstile-siteverify-mock.mjs" >"$base/mock.log" 2>&1 &
mock_pid=$!
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:4175/health >/dev/null

images() {
  local label=$1 service
  for service in db auth api-gw functions web; do
    docker inspect --format "$label $service {{.Config.Image}} {{.Image}}" "$(compose ps -q "$service")"
  done
}
volume() {
  docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$(compose ps -q db)"
}
ledger() {
  compose exec -T db psql -XwAt --set=ON_ERROR_STOP=1 -U postgres -d postgres \
    -c 'select version from supabase_migrations.schema_migrations order by version'
}
database_access() {
  compose exec -T db psql -XwAt --set=ON_ERROR_STOP=1 -U supabase_admin -d template1 \
    -c "select datdba::regrole, has_database_privilege('postgres', datname, 'CREATE') from pg_database where datname = 'postgres'"
}
probe() {
  node "$repo/.github/scripts/check-compose-upgrade.mjs" "$1" "$source" "$base/fixture.json" "$release"
}

started=yes
# #73 added this ordering in v2. Starting Auth first avoids that known v1 race.
stage 'v1 DB and GoTrue ready before the v1 migration' compose up -d --wait auth
stage 'v1 Compose web and services started' compose up -d --wait --build
images v1
legacy_volume=$(volume)
[[ "$legacy_volume" == community-ci-compose-upgrade_community-db-data ]]
[[ "$(ledger)" == 20260829000000 ]]
probe v1-create
original_access=$(database_access)
[[ -n "$original_access" ]]
backup() (
  umask 077
  compose exec -T db sh -c 'umask 077; exec pg_dump -w -U supabase_admin -d postgres --format=custom --file=/tmp/community-v1.dump' &&
    docker cp "$(compose ps -q db):/tmp/community-v1.dump" "$base/v1.dump" &&
    [[ "$(head -c 5 "$base/v1.dump")" == PGDMP ]] &&
    compose exec -T db rm -f /tmp/community-v1.dump
)
stage 'v1 custom-format backup captured' backup
stage 'stop the v1 application during update' compose stop web functions
git -C "$active" switch --detach "$v2"
release="$v2"
sed -i 's|^COMMUNITY_WEB_IMAGE=.*|COMMUNITY_WEB_IMAGE=ghcr.io/yoshi0703/kuchitoru-zero-oss:v2.0.1|' "$cfg"
chmod 600 "$cfg"
stage 'preflight and configure the official v2 dev bundle' "$active/scripts/self-host.sh" --dev config
diff -q <(grep -v '^COMMUNITY_WEB_IMAGE=' "$base/original.env") <(grep -v '^COMMUNITY_WEB_IMAGE=' "$cfg")
stage 'apply v2 migrations with the official command' "$active/scripts/self-host.sh" --dev migrate
stage 'v2 Compose web and services started' compose up -d --wait --build
[[ "$(volume)" == "$legacy_volume" ]]
diff -u <(find "$active/supabase/migrations" -name '*.sql' -printf '%f\n' | cut -c1-14 | sort) <(ledger)
images v2
probe v2-verify
stage 'stop upgraded services while preserving the upgraded volume' compose down --remove-orphans

source="$restore"
release="$v1"
export COMPOSE_PROJECT_NAME=community-ci-compose-restore
stage 'fresh restore volume initialized with the original v1 Auth service' compose up -d --wait auth
restored_volume=$(volume)
[[ "$restored_volume" == community-ci-compose-restore_community-db-data && "$restored_volume" != "$legacy_volume" ]]
# Some cluster roles, including supabase_realtime_admin, are created by the
# services on first boot. The database-level archive references those roles.
stage 'initialize the original bundle roles on the fresh restore volume' compose up -d --wait
[[ "$(compose exec -T db psql -XwAt --set=ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c "select count(*) from pg_roles where rolname = 'supabase_realtime_admin'")" == 1 ]]
mapfile -t readers < <(compose ps --services --status running | grep -vx db)
[[ ${#readers[@]} -gt 0 ]]
stage 'stop the fresh restore bundle readers before loading the archive' compose stop "${readers[@]}"
# Replacing the database keeps the roles initialized in the new cluster.
stage 'drop the empty restore database' compose exec -T db psql -Xw --set=ON_ERROR_STOP=1 -U supabase_admin -d template1 \
  -c 'drop database postgres with (force)'
restore_archive() {
  local restore_log="$base/pg-restore.log"
  docker cp "$base/v1.dump" "$(compose ps -q db):/tmp/community-v1.dump" || return
  compose exec -T db pg_restore --list /tmp/community-v1.dump |
    grep -E '^;[[:space:]]*dbname: postgres$' >/dev/null || return
  # Restore the original database owner, settings and grants as well as its objects.
  if compose exec -T db pg_restore -w --verbose --exit-on-error --create \
    -U supabase_admin -d template1 /tmp/community-v1.dump >"$restore_log" 2>&1; then
    compose exec -T db rm -f /tmp/community-v1.dump
    return
  fi
  return 1
}
if ! stage 'restore v1 archive in the separate volume' restore_archive; then
  restore_log="$base/pg-restore.log"
  # Extract object names and common error classifications without SQL or connection strings.
  grep -Eo 'pg_restore: creating [A-Z ]{3,30} "[a-zA-Z0-9_.-]{1,90}"' "$restore_log" | tail -8 >&2 || true
  grep -Eio 'could not read from input file|could not execute query|connection to server.*failed|permission denied (for (schema|table|database) [A-Za-z0-9_.-]+)?|must be (superuser|owner) to [a-z ]+|already exists|does not exist|is not available|extension "[A-Za-z0-9_.-]+"|schema "[A-Za-z0-9_.-]+"|unsupported version|unrecognized configuration parameter "[A-Za-z0-9_.-]+"|violates [a-z ]+ constraint|cannot create extension|can only create extension in database [A-Za-z0-9_.-]+|input file appears to be a text format dump|out of memory' "$restore_log" |
    tail -12 >&2 || true
  # The primary pg_restore error omits SQL statements and row-level DETAIL.
  grep -E '^pg_restore: error:' "$restore_log" |
    sed -E 's/(postgres(ql)?:\/\/)[^ ]+/\1[redacted]/g; s/[A-Za-z0-9_+=\/-]{24,}/[redacted]/g' |
    cut -c1-240 | head -4 >&2 || true
  exit 1
fi
[[ "$(database_access)" == "$original_access" ]]
[[ "$(ledger)" == 20260829000000 ]]
stage 'restored v1 Compose web and services started' compose up -d --wait --build
[[ "$(ledger)" == 20260829000000 ]]
images restored-v1
probe restored-verify
stage 'remove disposable restored stack' compose down -v --remove-orphans
source="$active"
release="$v2"
export COMPOSE_PROJECT_NAME=community-ci-compose-upgrade
stage 'remove disposable upgraded stack' compose down -v --remove-orphans
started=no
