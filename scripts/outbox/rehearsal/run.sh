#!/bin/sh
# The entire rehearsal uses generated values. Never echo environment files,
# container logs, signed request bytes, credentials, or raw database output.
set +x
set -eu
umask 077

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd)
script_dir="$root/scripts/outbox/rehearsal"
# n8n 2.49.9, PostgreSQL 17.12, and PostgREST 14.12
n8n_image='docker.io/n8nio/n8n@sha256:ad0b4e4601b7bdc1bcf21aa19532001536e6db37410854a5bd8558351f08eeea'
postgres_image='docker.io/library/postgres@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
postgrest_image='docker.io/postgrest/postgrest@sha256:54000f24847d01a2c2302e0041cf0618b875c57fb48507d743cfa9aaa50bf43c'
temp=$(mktemp -d)
network="outbox-rehearsal-$(basename "$temp")"
postgres="$network-postgres"
n8n="$network-n8n"
postgrest="$network-postgrest"
stage='setup'
network_created=0
postgres_created=0
n8n_created=0
postgrest_created=0

cleanup() {
  status=$?
  trap - EXIT
  [ "$postgrest_created" -eq 0 ] || docker rm -fv "$postgrest" >/dev/null 2>&1 || true
  [ "$n8n_created" -eq 0 ] || docker rm -fv "$n8n" >/dev/null 2>&1 || true
  [ "$postgres_created" -eq 0 ] || docker rm -fv "$postgres" >/dev/null 2>&1 || true
  [ "$network_created" -eq 0 ] || docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$temp"
  if [ "$status" -ne 0 ]; then
    printf 'Outbox rehearsal failed during %s. Raw service output was suppressed.\n' "$stage" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

quiet() { "$@" >/dev/null 2>&1; }
pg() {
  docker exec -i "$postgres" psql --no-psqlrc --no-password --username postgres --dbname postgres \
    --quiet --no-align --tuples-only --set ON_ERROR_STOP=1 "$@" 2>/dev/null
}
sql_is() { [ "$(pg --command "$1")" = "$2" ]; }
wait_until() {
  count=0
  while ! "$@"; do
    count=$((count + 1))
    [ "$count" -lt 60 ] || return 1
    sleep 1
  done
}

stage='fixture preparation'
mkdir -p "$temp/payload/rehearsal"
node "$script_dir/prepare.mjs" "$temp" "$root/docs/examples/n8n-first-party-outbox.json" >/dev/null 2>&1
quiet openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=receiver.example.com \
  -addext subjectAltName=DNS:receiver.example.com \
  -keyout "$temp/payload/rehearsal/tls.key" -out "$temp/payload/rehearsal/cert.pem"
mv "$temp/master.key" "$temp/payload/rehearsal/master.key"
cp "$temp/workflow.json" "$temp/credentials.json" "$temp/payload/"
cp "$root/scripts/outbox/destination.mjs" "$root/scripts/outbox/signature.mjs" \
  "$root/scripts/outbox/worker.mjs" "$temp/payload/"
cp "$script_dir/probe.mjs" "$script_dir/qr-rpc.mjs" "$temp/payload/rehearsal/"

stage='local Docker socket'
case ${DOCKER_HOST:-unix://} in unix://*) ;; *) exit 1 ;; esac
docker_socket=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)}
case "$docker_socket" in
  unix://*) ;;
  *) exit 1 ;;
esac

stage='pinned local images'
quiet docker image inspect "$n8n_image" || quiet docker pull "$n8n_image"
quiet docker image inspect "$postgres_image" || quiet docker pull "$postgres_image"
quiet docker image inspect "$postgrest_image" || quiet docker pull "$postgrest_image"

stage='isolated PostgreSQL startup'
quiet docker network create --internal "$network"
network_created=1
quiet docker create --pull never --log-driver none --name "$postgres" --network "$network" \
  --network-alias rehearsal-postgres --env-file "$temp/postgres.env" \
  --tmpfs /var/lib/postgresql/data "$postgres_image"
postgres_created=1
quiet docker start "$postgres"
wait_until quiet docker exec "$postgres" pg_isready --host 127.0.0.1 --username postgres

stage='PostgreSQL bootstrap'
pg --single-transaction --file - <"$script_dir/bootstrap.sql" >/dev/null
for migration in "$root"/supabase/migrations/*.sql; do
  stage="migration $(basename "$migration")"
  pg --single-transaction --file - <"$migration" >/dev/null
  if [ "$(basename "$migration")" = '20261130174247_developer_api_v1.sql' ]; then
    stage='pre-upgrade Stream C report'
    pg --single-transaction --file - <"$script_dir/legacy-report.sql" >/dev/null
  fi
done
stage='synthetic QR fixture'
pg --single-transaction --file - <"$script_dir/fixture.sql" >/dev/null
pg --single-transaction --file - >/dev/null <<'SQL'
\getenv gateway_password OUTBOX_REHEARSAL_GATEWAY_PASSWORD
create role outbox_qr_gateway noinherit login password :'gateway_password';
grant anon, service_role to outbox_qr_gateway;
SQL

stage='isolated QR database gateway'
quiet docker create --pull never --log-driver none --name "$postgrest" --network "$network" \
  --network-alias rehearsal-postgrest --env-file "$temp/postgrest.env" "$postgrest_image"
postgrest_created=1
quiet docker start "$postgrest"

stage='isolated n8n startup'
quiet docker create --pull never --log-driver none --name "$n8n" --network "$network" \
  --env-file "$temp/n8n.env" --entrypoint /bin/sh "$n8n_image" \
  -c 'while [ ! -f /tmp/outbox-rehearsal/start ]; do sleep 1; done; exec n8n start'
n8n_created=1
quiet docker start "$n8n"
quiet docker exec --user 0 "$n8n" mkdir /tmp/outbox-rehearsal
quiet docker cp "$temp/payload/." "$n8n:/tmp/outbox-rehearsal/"
quiet docker exec --user 0 "$n8n" chown -R node:node /tmp/outbox-rehearsal

stage='n8n CLI credential import'
quiet docker exec "$n8n" n8n import:credentials --input=/tmp/outbox-rehearsal/credentials.json
quiet docker exec "$n8n" rm /tmp/outbox-rehearsal/credentials.json
stage='n8n CLI workflow import'
quiet docker exec "$n8n" n8n import:workflow --input=/tmp/outbox-rehearsal/workflow.json
stage='n8n CLI workflow publication in the local fixture'
quiet docker exec "$n8n" n8n publish:workflow --id=OutboxRehearsal1
printf '%s\n' 'n8n CLI imported and activated the workflow locally.'

stage='local n8n readiness'
quiet docker exec "$n8n" touch /tmp/outbox-rehearsal/start
wait_until quiet docker exec "$n8n" node -e \
  'fetch("http://127.0.0.1:5678/healthz/readiness", {signal: AbortSignal.timeout(2000)})
    .then(response => { if (!response.ok) process.exitCode = 1 })
    .catch(() => { process.exitCode = 1 })'

stage='public QR consent, denial, and replay'
wait_until quiet docker exec -e NODE_USE_ENV_PROXY=0 "$n8n" node -e \
  'fetch("http://rehearsal-postgrest:3000", {signal: AbortSignal.timeout(2000)})
    .then(response => response.body?.cancel()).catch(() => { process.exitCode = 1 })'
docker_bin=$(command -v docker)
deno_bin=${DENO_BIN:-deno}
deno_cache=${DENO_DIR:-$temp/deno-cache}
edge_config="$root/supabase/functions/deno.json"
quiet env DENO_DIR="$deno_cache" "$deno_bin" cache --frozen \
  --config "$edge_config" "$script_dir/qr-consent.ts"
# The real handler loads SDKs that read env during import. Give it only the
# local Docker socket and cache location, with no inherited credentials.
quiet env -i PATH="$PATH" DENO_DIR="$deno_cache" DOCKER_HOST="$docker_socket" "$deno_bin" run \
  --cached-only --frozen --config "$edge_config" --allow-net=127.0.0.1 --allow-env \
  --allow-run="$docker_bin" --allow-read="$temp/qr.jwt" \
  "$script_dir/qr-consent.ts" "$docker_bin" "$n8n" "$temp/qr.jwt"
sql_is 'select count(*) from api.interview_sessions where interview_complete' 2
sql_is 'select count(*) from private.developer_api_survey_consent' 1
sql_is 'select count(*) from private.outbox_deliveries' 1
sql_is "select count(*) from private.outbox_deliveries d join private.outbox_events e
  on e.id = d.event_id join private.developer_api_survey_consent c on c.id = e.resource_id
  where e.event_type = 'feedback.received' and e.store_id = c.location_id and d.state = 'pending'" 1
quiet docker rm -fv "$postgrest"
postgrest_created=0
printf '%s\n' 'The public QR route queued one consented event. Denial and replay added no delivery.'

serve_attempt() {
  # Claim content stays in a private file and is passed to the probe over stdin.
  pg --command 'set role service_role; select api.internal_outbox_claim()' >"$temp/claim.json"
  docker exec -i "$n8n" node /tmp/outbox-rehearsal/rehearsal/probe.mjs "$1" <"$temp/claim.json"
}
settle() {
  [ "$(pg --set "result_status=$1" --file - <<'SQL'
set role service_role;
select api.internal_outbox_settle(id, lease_token, 'http', :result_status)
from private.outbox_deliveries where state = 'in_progress';
SQL
)" = t ]
}

stage='first signed delivery with interrupted acknowledgment'
serve_attempt first
settle 503
sql_is 'select count(*) from public.outbox_example_events' 1
sql_is 'select count(*) from private.outbox_deliveries
  where state = $tag$pending$tag$ and attempt_count = 1' 1
sql_is 'select api.internal_outbox_claim() is null' t

stage='persisted retry delay'
wait_until sql_is 'select next_attempt_at <= clock_timestamp()
  from private.outbox_deliveries where state = $tag$pending$tag$' t

stage='signed redelivery and replay verification'
serve_attempt retry
settle 204
sql_is "select count(*) from public.outbox_example_events r join private.outbox_events e
  on e.id = r.event_id and e.event_type = r.event_type" 1
sql_is 'select count(*) from public.outbox_example_events' 1
sql_is 'select count(*) from private.outbox_deliveries
  where state = $tag$delivered$tag$ and attempt_count = 2' 1
sql_is "select string_agg(http_status::text, ',' order by attempt_number)
  from private.outbox_attempts" '503,204'
printf '%s\n' 'Signed redelivery preserved one receiver row. Tampering, stale signatures, and exact replays were checked.'

stage='Stream C proposal and report transactions, rollback, and replay'
pg --single-transaction --file - <"$script_dir/developer-events.sql" >/dev/null
printf '%s\n' 'Stream C proposal, report, and outbox writes passed atomic rollback and idempotency checks.'

stage='signed Stream C proposal and report delivery'
for event in proposal report proposal report; do
  serve_attempt "$event"
  settle 204
done
sql_is "select count(*) from public.outbox_example_events r join private.outbox_events e
  on e.id = r.event_id and e.event_type = r.event_type
  where (r.event_type, e.origin) in (
    ('report.generated', 'developer_report'), ('proposal.created', 'developer_proposal')
  )" 4
sql_is 'select count(*) from public.outbox_example_events' 5
printf '%s\n' 'n8n recorded all four signed Stream C creation events exactly once.'
