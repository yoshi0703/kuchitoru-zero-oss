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
v1_archive="$work_dir/community-v1.dump"
v2_archive="$work_dir/community-v2.dump"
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
    --dbname="$1" "$3"
  sql "$1" --file="$fixtures/verify.sql"
  schema_snapshot "$1"
  diff -u "$work_dir/$2.schema" "$work_dir/$1.schema"
  history_snapshot "$1"
  diff -u "$work_dir/$2.history" "$work_dir/$1.history"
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
create database recovery_v1 template template0;
create database recovery_source template template0;
create database recovery_restored template template0;
create database recovery_rollback template template0;
create database recovery_v1_rollback template template0;
SQL

check_database recovery_v1
sql recovery_v1 --file="$fixtures/bootstrap.sql"
# v1.0.0 shipped only this immutable migration and the same migrator.
mkdir "$work_dir/v1-migrations"
cp "$root/supabase/migrations/20260829000000_community_v1.sql" "$work_dir/v1-migrations/"
migrate recovery_v1 "$work_dir/v1-migrations"
sql recovery_v1 --file="$fixtures/seed.sql"
sql recovery_v1 --file="$fixtures/verify.sql"
[ "$(sql recovery_v1 --no-align --tuples-only --command '
  select version from supabase_migrations.schema_migrations order by version
')" = '20260829000000' ] || fail 'The v1.0.0 fixture must start with only its released migration history.'
schema_snapshot recovery_v1
history_snapshot recovery_v1
db_command recovery_v1 "$pg_bin/pg_dump" --format=custom --file="$v1_archive"
restore_and_verify recovery_source recovery_v1 "$v1_archive"
printf '%s\n' 'The upgrade starts from a verified v1.0.0 backup restored to a separate database.'

# Fail the history insert, after the real BYOK SQL has run.
sql recovery_source <<'SQL'
create function supabase_migrations.reject_byok_history() returns trigger
language plpgsql as $$
begin
  raise exception 'recovery rehearsal: injected BYOK history failure';
end;
$$;
create trigger reject_byok_history before insert on supabase_migrations.schema_migrations
for each row when (new.version = '20261201120000')
execute function supabase_migrations.reject_byok_history();
SQL
if migrate recovery_source "$root/supabase/migrations" > "$work_dir/byok-upgrade.log" 2>&1; then
  fail 'The intentionally failing BYOK history insert unexpectedly succeeded.'
fi
if ! grep -Eq 'ERROR: +recovery rehearsal: injected BYOK history failure$' "$work_dir/byok-upgrade.log"; then
  cat "$work_dir/byok-upgrade.log" >&2
  fail 'The upgrade failed before the injected BYOK history insert failure.'
fi
sql recovery_source <<'SQL'
do $$
begin
  if not exists (select from supabase_migrations.schema_migrations where version = '20261201110000')
     or exists (select from supabase_migrations.schema_migrations where version >= '20261201120000') then
    raise exception 'The failed BYOK upgrade left incorrect migration history';
  end if;
  if exists (
       select from pg_attribute where not attisdropped and (
         (attrelid = 'private.store_runtime_limits'::regclass and attname = 'byok_daily_calls')
         or (attrelid = 'private.service_usage'::regclass and attname in ('input_tokens', 'output_tokens'))
       )
     ) or to_regclass('private.service_usage_byok_store_day') is not null
       or to_regprocedure('api.internal_owner_byok_daily_calls_v1(uuid,uuid,uuid,boolean,integer,integer)') is not null then
    raise exception 'BYOK schema changes persisted after the migration history insert failed';
  end if;
end
$$;
drop trigger reject_byok_history on supabase_migrations.schema_migrations;
drop function supabase_migrations.reject_byok_history();
SQL

migrate recovery_source "$root/supabase/migrations"
sql recovery_source --file="$fixtures/verify.sql"
sql recovery_source <<'SQL'
do $$
begin
  if not exists (select from supabase_migrations.schema_migrations
       where version = '20261201120000' and name = 'byok_daily_calls')
     or not exists (select from supabase_migrations.schema_migrations where version = '20261201133000')
     or to_regclass('private.service_usage_byok_store_day') is null
     or (select count(*) from private.store_runtime_limits where byok_daily_calls is null) <> 2 then
    raise exception 'The v1.0.0 upgrade retry did not install BYOK and preserve the legacy defaults';
  end if;
end
$$;
SQL
for migration in "$root"/supabase/migrations/*.sql; do
  filename=${migration##*/}
  printf '%s\n' "${filename%%_*}"
done > "$work_dir/expected-versions"
sql recovery_source --no-align --tuples-only --command \
  'select version from supabase_migrations.schema_migrations order by version' > "$work_dir/applied-versions"
diff -u "$work_dir/expected-versions" "$work_dir/applied-versions"
sql recovery_source --file="$fixtures/seed-v2.sql"
sql recovery_source --file="$fixtures/verify-v2.sql"
schema_snapshot recovery_source
history_snapshot recovery_source
cp "$work_dir/recovery_source.schema" "$work_dir/before-rerun.schema"
cp "$work_dir/recovery_source.history" "$work_dir/before-rerun.history"
migrate recovery_source "$root/supabase/migrations"
schema_snapshot recovery_source
history_snapshot recovery_source
diff -u "$work_dir/before-rerun.schema" "$work_dir/recovery_source.schema"
diff -u "$work_dir/before-rerun.history" "$work_dir/recovery_source.history"
sql recovery_source --file="$fixtures/verify.sql"
sql recovery_source --file="$fixtures/verify-v2.sql"
printf '%s\n' 'v1.0.0 upgrade verified: failed BYOK history insert rolled back DDL, upgrade retried, and re-run was a no-op.'
db_command recovery_source "$pg_bin/pg_dump" --format=custom --file="$v2_archive"

restore_and_verify recovery_restored recovery_source "$v2_archive"
sql recovery_restored --file="$fixtures/verify-v2.sql"
printf '%s\n' 'Upgraded backup restore verified: legacy data, consent, role boundaries, schema, and migration history.'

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

restore_and_verify recovery_rollback recovery_source "$v2_archive"
sql recovery_rollback --file="$fixtures/verify-v2.sql"
printf '%s\n' 'The v2 backup before the simulated future migration restored in a fresh disposable database.'

restore_and_verify recovery_v1_rollback recovery_v1 "$v1_archive"
printf '%s\n' 'The original v1.0.0 backup restored with its original data, RLS, schema, and single-entry migration ledger.'
