#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [ "$#" -ne 1 ] || [ "$1" != --disposable ]; then
  fail 'Usage: scripts/test-disaster-recovery.sh --disposable'
fi

# Reject ambient connection settings before looking for tools or creating a cluster.
if [ -n "${DATABASE_URL+x}${SUPABASE_DB_URL+x}${PGHOST+x}${PGHOSTADDR+x}${PGPORT+x}${PGDATABASE+x}${PGUSER+x}${PGSERVICE+x}${PGSERVICEFILE+x}${PGPASSFILE+x}${PGPASSWORD+x}${PGOPTIONS+x}" ]; then
  fail 'Unset database connection variables before running the disposable rehearsal.'
fi

[ "$(id -u)" -ne 0 ] || fail 'Run the disposable rehearsal as a non-root user.'
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
fixtures="$root/deploy/self-hosted/recovery"
migrator="$root/deploy/self-hosted/migrate.sh"

pg_bin=${RECOVERY_PG_BIN:-}
if [ -z "$pg_bin" ]; then
  initdb_path=$(command -v initdb) || fail 'Put PostgreSQL binaries on PATH or set RECOVERY_PG_BIN to their absolute directory.'
  pg_bin=$(dirname "$initdb_path")
fi
case "$pg_bin" in
  /*) ;;
  *) fail 'RECOVERY_PG_BIN must be an absolute directory.' ;;
esac
for tool in initdb pg_ctl postgres psql pg_dump pg_restore; do
  [ -f "$pg_bin/$tool" ] && [ -x "$pg_bin/$tool" ] || fail "Missing PostgreSQL binary: $pg_bin/$tool"
done

umask 077
# Keep the socket path short and independent of the caller's TMPDIR.
work_dir=$(mktemp -d /tmp/kz-dr.XXXXXXXX)
work_dir=$(cd "$work_dir" && pwd -P)
data_dir="$work_dir/data"
socket_dir="$work_dir/socket"
archive="$work_dir/community.dump"
: > "$work_dir/pgpass"

local_command() {
  env -i PATH=/usr/bin:/bin LC_ALL=C PSQLRC=/dev/null "$@"
}

cleanup() {
  status=$?
  trap - EXIT
  if [ -f "$data_dir/postmaster.pid" ]; then
    if ! local_command "$pg_bin/pg_ctl" -D "$data_dir" -m fast -w -t 30 stop >&2; then
      printf 'Could not confirm PostgreSQL stopped. Disposable files kept at %s\n' "$work_dir" >&2
      exit 1
    fi
  fi
  rm -rf -- "$work_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

db_command() {
  database=$1
  shift
  local_command PGHOST="$socket_dir" PGPORT=5432 PGUSER=postgres PGDATABASE="$database" \
    PGPASSFILE="$work_dir/pgpass" PGCONNECT_TIMEOUT=5 "$@"
}

sql() {
  target=$1
  shift
  db_command "$target" "$pg_bin/psql" -X -q --set=ON_ERROR_STOP=1 "$@"
}

check_database() {
  identity=$(sql "$1" --no-align --tuples-only --command "
    select current_setting('data_directory'), current_database(), current_user,
      inet_server_addr() is null and current_setting('listen_addresses') = ''
  ") || fail 'Could not verify the disposable database connection.'
  [ "$identity" = "$data_dir|$1|postgres|t" ] || fail 'Refusing a connection outside the disposable cluster.'
}

migrate() {
  db_command "$1" PSQL_BIN="$pg_bin/psql" COMMUNITY_MIGRATIONS_DIR="$2" /bin/sh "$migrator"
}

schema_snapshot() {
  db_command "$1" "$pg_bin/pg_dump" --schema-only --file="$work_dir/schema.raw"
  # PostgreSQL emits a random psql restriction key in recent plain dumps.
  sed '/^\\restrict /d; /^\\unrestrict /d' "$work_dir/schema.raw" > "$work_dir/$1.schema"
}

history_snapshot() {
  sql "$1" --no-align --tuples-only --command \
    'select row_to_json(migration) from supabase_migrations.schema_migrations migration order by version' \
    > "$work_dir/$1.history"
}

restore_and_verify() {
  check_database "$1"
  db_command "$1" "$pg_bin/pg_restore" --exit-on-error --single-transaction \
    --dbname="$1" "$archive"
  sql "$1" --file="$fixtures/verify.sql"
  schema_snapshot "$1"
  diff -u "$work_dir/recovery_source.schema" "$work_dir/$1.schema"
  history_snapshot "$1"
  diff -u "$work_dir/recovery_source.history" "$work_dir/$1.history"
}

mkdir -m 700 "$socket_dir"
local_command "$pg_bin/initdb" -D "$data_dir" --username=postgres --auth-local=trust \
  --auth-host=reject --encoding=UTF8 --locale=C > "$work_dir/initdb.log" 2>&1 || {
  cat "$work_dir/initdb.log" >&2
  fail 'Failed to initialize the disposable cluster.'
}
local_command "$pg_bin/pg_ctl" -D "$data_dir" -l "$work_dir/postgres.log" -w -t 30 \
  -o "-c listen_addresses='' -c port=5432 -c unix_socket_directories='$socket_dir' -c unix_socket_permissions=0700" start || {
  cat "$work_dir/postgres.log" >&2
  fail 'Failed to start the disposable cluster.'
}

check_database postgres
sql postgres <<'SQL'
create database recovery_source template template0;
create database recovery_restored template template0;
create database recovery_rollback template template0;
SQL

check_database recovery_source
sql recovery_source --file="$fixtures/bootstrap.sql"
migrate recovery_source "$root/supabase/migrations"
sql recovery_source --file="$fixtures/seed.sql"
sql recovery_source --file="$fixtures/verify.sql"
schema_snapshot recovery_source
history_snapshot recovery_source
db_command recovery_source "$pg_bin/pg_dump" --format=custom --file="$archive"

restore_and_verify recovery_restored
printf '%s\n' 'Backup restore verified: fixture data, schema, grants, RLS, and migration history.'

if migrate recovery_restored "$fixtures/upgrade" > "$work_dir/upgrade.log" 2>&1; then
  fail 'The intentionally failing upgrade unexpectedly succeeded.'
fi
if ! grep -Eq 'ERROR: +recovery rehearsal: injected upgrade failure$' "$work_dir/upgrade.log"; then
  cat "$work_dir/upgrade.log" >&2
  fail 'The upgrade failed before the intentional failure.'
fi
sql recovery_restored --file="$fixtures/verify-failure.sql"
sql recovery_restored --file="$fixtures/verify.sql"
printf '%s\n' 'Failed migration rolled back and the prior committed migration remained.'

restore_and_verify recovery_rollback
printf '%s\n' 'Pre-upgrade backup restored and verified in a fresh disposable database.'
