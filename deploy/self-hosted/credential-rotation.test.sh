#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
fixture_id=$(openssl rand -hex 8)
fixture_network="community-credential-test-$fixture_id"
fixture_db="$fixture_network-db"
fixture_image="community-credential-test:$fixture_id"
baseline=supabase/migrations/20260829000000_community_v1.sql

cleanup() {
  docker rm -fv "$fixture_db" >/dev/null 2>&1 || true
  docker network rm "$fixture_network" >/dev/null 2>&1 || true
  docker image rm "$fixture_image" >/dev/null 2>&1 || true
}
trap cleanup EXIT

POSTGRES_PASSWORD=$(openssl rand -hex 32)
AI_CREDENTIALS_MASTER_KEY_V1=$(openssl rand -base64 32)
AI_CREDENTIALS_MASTER_KEYS="2=$(openssl rand -base64 32)"
export POSTGRES_PASSWORD AI_CREDENTIALS_MASTER_KEY_V1 AI_CREDENTIALS_MASTER_KEYS

docker build --file deploy/self-hosted/credentials.Dockerfile --tag "$fixture_image" .
docker network create --internal "$fixture_network" >/dev/null
docker run --detach --name "$fixture_db" --network "$fixture_network" --network-alias db \
  --env POSTGRES_PASSWORD --env POSTGRES_DB=postgres --env POSTGRES_USER=rotation_admin \
  postgres:17.12-bookworm -c log_statement=all -c 'log_line_prefix=%a ' >/dev/null

ready=false
for ((attempt = 0; attempt < 60; attempt++)); do
  if docker exec "$fixture_db" pg_isready -h 127.0.0.1 -U rotation_admin -q; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  printf 'Disposable PostgreSQL did not start.\n' >&2
  exit 1
fi

PGPASSWORD="$POSTGRES_PASSWORD" docker exec -i --env PGPASSWORD "$fixture_db" \
  psql -XqAt --set=ON_ERROR_STOP=1 -h 127.0.0.1 -U rotation_admin -d postgres <<'SQL'
\getenv fixture_password PGPASSWORD
CREATE ROLE postgres LOGIN NOSUPERUSER PASSWORD :'fixture_password';
GRANT CONNECT, CREATE, TEMP ON DATABASE postgres TO postgres;
SQL

fixture_psql() {
  PGPASSWORD="$POSTGRES_PASSWORD" docker exec -i --env PGPASSWORD "$fixture_db" \
    psql -XqAt --set=ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres "$@"
}

[[ "$(fixture_psql -c 'show is_superuser')" == off ]]
{
  printf 'CREATE SCHEMA private;\n'
  awk '
    /^CREATE TABLE private\.(store_ai_provider_connections|meo_provider_connections) \(/ { keep = 1 }
    keep { print }
    keep && /^\);/ { keep = 0 }
  ' "$baseline"
  awk '
    /^CREATE FUNCTION private\.set_updated_at\(\)/ { keep = 1 }
    keep { print }
    keep && /^\$\$;/ { keep = 0 }
    /^CREATE TRIGGER (meo_provider_connections_set_updated_at|provider_connections_set_updated_at) / { print }
    /ADD CONSTRAINT (meo_provider_connections_pkey|store_ai_provider_connections_store_id_provider_key) / {
      print "ALTER TABLE ONLY private." ($3 ~ /^meo_provider/ ? "meo_provider_connections" : "store_ai_provider_connections")
      print
    }
  ' "$baseline"
} | fixture_psql

docker run --rm --network none --read-only --tmpfs /tmp --env DENO_DIR=/tmp/deno-cache \
  --env AI_CREDENTIALS_MASTER_KEY_V1 --entrypoint deno \
  --volume "$PWD/deploy/self-hosted/credential-rotation.fixture.ts:/community/deploy/self-hosted/credential-rotation.fixture.ts:ro" \
  "$fixture_image" run --no-config --cached-only --no-prompt \
  --allow-env=AI_CREDENTIALS_MASTER_KEY_V1 /community/deploy/self-hosted/credential-rotation.fixture.ts \
  | fixture_psql

fingerprint() {
  fixture_psql -c "with rows as (
    select 'ai' as kind, store_id, provider, to_jsonb(ai) - array['updated_at'] - $1 as data
    from private.store_ai_provider_connections ai
    union all
    select 'integration', store_id, provider, to_jsonb(integration) - array['updated_at'] - $1
    from private.meo_provider_connections integration
  )
  select md5(string_agg(data::text, ',' order by kind, store_id, provider)) from rows;"
}

metadata=$(fingerprint "array['credential_ciphertext', 'credential_iv', 'key_version']")
original=$(fingerprint "array[]::text[]")
rotation() {
  PGPASSWORD="$POSTGRES_PASSWORD" docker run --rm --network "$fixture_network" \
    --read-only --tmpfs /tmp --env DENO_DIR=/tmp/deno-cache \
    --env PGHOST=db --env PGPORT=5432 --env PGDATABASE=postgres --env PGUSER=postgres --env PGPASSWORD \
    --env AI_CREDENTIALS_MASTER_KEYS --env AI_CREDENTIALS_ACTIVE_KEY_VERSION=2 \
    --env AI_CREDENTIALS_MASTER_KEY_V1 "$fixture_image" "$1"
}

rotation check | jq -e '.ok and .before.scanned == 120 and .before.pending == 120 and .before.unreadable == 0 and .rotated == 0'
[[ "$(fingerprint "array[]::text[]")" == "$original" ]]

if unavailable=$(AI_CREDENTIALS_MASTER_KEY_V1='' rotation rotate); then
  printf 'Rotation unexpectedly accepted a missing original key.\n' >&2
  exit 1
fi
jq -e '(.ok | not) and .before.unreadable == 120 and .rotated == 0' <<<"$unavailable"
[[ "$(fingerprint "array[]::text[]")" == "$original" ]]

rotation rotate | jq -e '.ok and .rotated == 120 and .after.scanned == 120 and .after.pending == 0 and .after.unreadable == 0'
[[ "$(fingerprint "array['credential_ciphertext', 'credential_iv', 'key_version']")" == "$metadata" ]]
rotated=$(fingerprint "array[]::text[]")
[[ "$rotated" != "$original" ]]

AI_CREDENTIALS_MASTER_KEY_V1='' rotation rotate \
  | jq -e '.ok and .rotated == 0 and .after.scanned == 120 and .after.pending == 0 and .after.unreadable == 0'
[[ "$(fingerprint "array[]::text[]")" == "$rotated" ]]

# Force PostgreSQL statement/parameter logging in the disposable instance.
# The maintenance session may log the cursor; it must use COPY for ciphertext.
maintenance_logs=$(docker logs "$fixture_db" 2>&1 | awk '$1 == "community_credential_rotation"')
grep -Eq 'COPY +pg_temp\.rotation_input' <<<"$maintenance_logs"
if grep -Eiq "parameters:.*'[A-Za-z0-9+/=]{300,}'" <<<"$maintenance_logs"; then
  printf 'Maintenance logged a rotation payload as a query parameter.\n' >&2
  exit 1
fi

printf 'Credential rotation verified for 120 disposable rows across both credential tables.\n'
