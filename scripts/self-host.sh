#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
BUNDLE_DIR="$ROOT/deploy/self-hosted/supabase"
UPSTREAM_TAG="self-hosted/v0.8.0"
UPSTREAM_COMMIT="241bb11c0627f2981746d37033f57dbfa81d29b0"
OVERRIDE="$ROOT/deploy/self-hosted/community.compose.yml"
INGRESS=dev
case "${1:-}" in
  --dev) shift ;;
  --https) INGRESS=https; shift ;;
esac

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    printf 'Missing required command: %s\n' "$1" >&2
    exit 1
  }
}

bootstrap() (
  require_command git
  require_command openssl
  require_command docker
  docker compose version >/dev/null

  if [ -f "$BUNDLE_DIR/docker-compose.yml" ]; then
    recorded=$(sed -n 's/^ref=//p' "$BUNDLE_DIR/.supabase-version" 2>/dev/null || true)
    [ "$recorded" = "$UPSTREAM_TAG" ] || {
      printf 'Existing Supabase bundle is not %s. Review it before replacing files.\n' "$UPSTREAM_TAG" >&2
      exit 1
    }
    printf 'Supabase bundle already prepared at %s\n' "$BUNDLE_DIR"
    return
  fi

  [ ! -e "$BUNDLE_DIR" ] || {
    printf 'Refusing to overwrite existing path: %s\n' "$BUNDLE_DIR" >&2
    exit 1
  }

  temp_dir=$(mktemp -d)
  trap 'rm -rf "$temp_dir"' EXIT HUP INT TERM
  # Service users need to read the public bundle files mounted into containers.
  umask 022
  git clone --depth 1 --branch "$UPSTREAM_TAG" --filter=blob:none --sparse \
    https://github.com/supabase/supabase.git "$temp_dir/supabase"
  git -C "$temp_dir/supabase" sparse-checkout set docker
  resolved=$(git -C "$temp_dir/supabase" rev-parse HEAD)
  [ "$resolved" = "$UPSTREAM_COMMIT" ] || {
    printf 'Unexpected Supabase commit: %s\n' "$resolved" >&2
    exit 1
  }

  mkdir -p "$BUNDLE_DIR"
  cp -R "$temp_dir/supabase/docker/." "$BUNDLE_DIR/"
  (
    cd "$BUNDLE_DIR"
    umask 077
    sed -e 's|^SITE_URL=.*|SITE_URL=http://127.0.0.1:3000|' \
        -e 's|^SUPABASE_PUBLIC_URL=.*|SUPABASE_PUBLIC_URL=http://127.0.0.1:8000|' \
        -e 's|^API_EXTERNAL_URL=.*|API_EXTERNAL_URL=http://127.0.0.1:8000/auth/v1|' \
        .env.example > .env
    sh utils/generate-keys.sh --update-env >/dev/null
    sh utils/add-new-auth-keys.sh --update-env >/dev/null
  )

  ai_master_key=$(openssl rand -base64 32)
  session_derivation_key=$(openssl rand -base64 32)
  rate_limit_hmac_key=$(openssl rand -base64 32)
  meo_jobs_token=$(openssl rand -base64 32 | tr -d '\n')
  {
    printf '\n# Kuchitoru Zero Community\n'
    printf 'PGRST_DB_SCHEMAS=api\n'
    printf 'WEB_PORT=3000\n'
    printf 'COMMUNITY_WEB_IMAGE=ghcr.io/yoshi0703/kuchitoru-zero-oss:v2.0.1\n'
    printf 'AI_CREDENTIALS_MASTER_KEY_V1=%s\n' "$ai_master_key"
    printf 'AI_CREDENTIALS_ACTIVE_KEY_VERSION=1\n'
    printf 'SESSION_TOKEN_DERIVATION_KEY=%s\n' "$session_derivation_key"
    printf 'RATE_LIMIT_HMAC_KEY=%s\n' "$rate_limit_hmac_key"
    printf 'TURNSTILE_SITE_KEY=\nTURNSTILE_SECRET_KEY=\n'
    printf 'OPENAI_INTERVIEW_MODEL=\nOPENAI_REVIEW_MODEL=\nOPENAI_REWRITE_MODEL=\n'
    printf 'GEMINI_INTERVIEW_MODEL=\nGEMINI_REVIEW_MODEL=\nGEMINI_REWRITE_MODEL=\n'
    printf 'DEEPSEEK_INTERVIEW_MODEL=\nDEEPSEEK_REVIEW_MODEL=\nDEEPSEEK_REWRITE_MODEL=\n'
    printf 'XAI_INTERVIEW_MODEL=\nXAI_REVIEW_MODEL=\nXAI_REWRITE_MODEL=\n'
    printf 'ANTHROPIC_INTERVIEW_MODEL=\nANTHROPIC_REVIEW_MODEL=\nANTHROPIC_REWRITE_MODEL=\n'
    printf 'GOOGLE_BUSINESS_CLIENT_ID=\nGOOGLE_BUSINESS_CLIENT_SECRET=\nGOOGLE_BUSINESS_REDIRECT_URI=\n'
    printf 'INSTAGRAM_APP_ID=\nINSTAGRAM_APP_SECRET=\nINSTAGRAM_REDIRECT_URI=\nINSTAGRAM_API_VERSION=v25.0\n'
    printf 'MEO_JOBS_ENABLED=false\nMEO_JOBS_TOKEN=%s\n' "$meo_jobs_token"
  } >> "$BUNDLE_DIR/.env"
  {
    printf '# Supabase self-hosted version stamp.\n'
    printf 'ref=%s\n' "$UPSTREAM_TAG"
    printf 'commit=%s\n' "$UPSTREAM_COMMIT"
  } > "$BUNDLE_DIR/.supabase-version"

  printf 'Prepared %s. See the self-hosting guide before using HTTPS mode.\n' "$BUNDLE_DIR"
)

configure_https() {
  host=${KUCHITORU_HTTPS_HOST:?Set KUCHITORU_HTTPS_HOST to the public hostname}
  KUCHITORU_HTTPS_PORT=${KUCHITORU_HTTPS_PORT:-443}
  KUCHITORU_HTTPS_BIND=${KUCHITORU_HTTPS_BIND:-0.0.0.0}
  case "$host:$KUCHITORU_HTTPS_PORT" in
    *[!a-z0-9.:-]*) printf 'Invalid HTTPS hostname or port.\n' >&2; exit 1 ;;
  esac
  if ! printf '%s\n' "$host" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$' ||
     ! printf '%s\n' "$KUCHITORU_HTTPS_PORT" | grep -Eq '^[1-9][0-9]{0,4}$' ||
     [ "$KUCHITORU_HTTPS_PORT" -gt 65535 ]; then
    printf 'Use a lowercase HTTPS hostname and a TCP port from 1 to 65535.\n' >&2
    exit 1
  fi
  case "$KUCHITORU_HTTPS_BIND" in
    0.0.0.0|127.0.0.1) ;;
    *) printf 'Set KUCHITORU_HTTPS_BIND to 0.0.0.0 or 127.0.0.1.\n' >&2; exit 1 ;;
  esac
  for tls_file in "${KUCHITORU_HTTPS_CERT_FILE:?Set the certificate chain path}" "${KUCHITORU_HTTPS_KEY_FILE:?Set the private key path}"; do
    case "$tls_file" in
      /*) ;;
      *) printf 'Certificate and key paths must be absolute.\n' >&2; exit 1 ;;
    esac
  done
  KUCHITORU_HTTPS_AUTHORITY=$host
  if [ "$KUCHITORU_HTTPS_PORT" != 443 ]; then
    KUCHITORU_HTTPS_AUTHORITY="$host:$KUCHITORU_HTTPS_PORT"
  fi
  SITE_URL="https://$KUCHITORU_HTTPS_AUTHORITY"
  SUPABASE_PUBLIC_URL=$SITE_URL
  API_EXTERNAL_URL="$SITE_URL/auth/v1"
  export KUCHITORU_HTTPS_PORT KUCHITORU_HTTPS_BIND KUCHITORU_HTTPS_AUTHORITY
  export SITE_URL SUPABASE_PUBLIC_URL API_EXTERNAL_URL
}

configure_gateway() {
  template="$BUNDLE_DIR/volumes/api/envoy/lds.template.yaml"
  generated="$BUNDLE_DIR/community-lds.template.yaml"
  scratch=$(mktemp "$generated.XXXXXX")
  trap 'rm -f "$scratch"' EXIT HUP INT TERM
  if ! awk -v ingress="$INGRESS" -f "$ROOT/deploy/self-hosted/envoy-ingress.awk" "$template" "$template" > "$scratch"; then
    printf 'The pinned Envoy listener template has an unexpected shape.\n' >&2
    exit 1
  fi
  if ! cmp -s "$scratch" "$generated"; then
    mv "$scratch" "$generated"
  fi
}

community_build_sha() {
  revision=
  if [ -f "$ROOT/RELEASE_COMMIT" ]; then
    revision=$(cat "$ROOT/RELEASE_COMMIT")
  fi
  # The checkout contains the unexpanded placeholder. Only consult Git when
  # the source itself has repository metadata, including linked worktrees.
  if [ -z "$revision" ] || [ "$revision" = '$Format:%H$' ]; then
    if [ -e "$ROOT/.git" ] &&
       top=$(git -C "$ROOT" rev-parse --show-toplevel 2>/dev/null) &&
       [ "$top" = "$(cd "$ROOT" && pwd -P)" ]; then
      revision=$(git -C "$ROOT" rev-parse --verify HEAD)
    fi
  fi
  case "$revision" in
    *[!0-9a-f]*|'') ;;
    *)
      if [ "${#revision}" -eq 40 ]; then
        printf '%s\n' "$revision"
        return
      fi
      ;;
  esac
  printf 'Cannot determine the Community source commit. Use the official release archive or a Git checkout.\n' >&2
  return 1
}

compose() {
  COMMUNITY_BUILD_SHA=$(community_build_sha)
  [ -f "$BUNDLE_DIR/.env" ] || bootstrap
  export COMMUNITY_BUILD_SHA
  (
    cd "$BUNDLE_DIR"
    # Use current bridge isolation and loopback port publication behavior.
    engine_version=$(docker version --format '{{.Server.Version}}')
    if ! [ "${engine_version%%.*}" -ge 28 ] 2>/dev/null; then
      printf 'Self-host ingress requires Docker Engine 28 or newer.\n' >&2
      exit 1
    fi
    if [ "$INGRESS" = https ]; then
      configure_https
    fi
    configure_gateway
    docker compose --env-file .env \
      -f docker-compose.yml \
      -f "$OVERRIDE" \
      -f "$ROOT/deploy/self-hosted/community.$INGRESS.compose.yml" "$@"
  )
}

case "${1:-}" in
  bootstrap)
    bootstrap
    ;;
  up)
    compose up -d --wait --build
    ;;
  migrate)
    [ -f "$BUNDLE_DIR/.env" ] && [ -f "$BUNDLE_DIR/docker-compose.yml" ] || {
      printf 'Prepare the existing Community installation before running migrations.\n' >&2
      exit 1
    }
    compose run --rm --no-deps community-migrate
    ;;
  down)
    compose down
    ;;
  status)
    compose ps
    ;;
  logs)
    shift
    compose logs -f "$@"
    ;;
  config)
    compose config --quiet
    printf 'Docker Compose configuration is valid.\n'
    ;;
  seed)
    compose run --rm community-seed
    ;;
  credentials)
    if [ "$#" -ne 2 ] || { [ "$2" != "check" ] && [ "$2" != "rotate" ]; }; then
      printf 'Usage: %s [--dev|--https] credentials {check|rotate}\n' "$0" >&2
      exit 2
    fi
    [ -f "$BUNDLE_DIR/.env" ] || {
      printf 'Prepare the self-hosted Compose bundle before rotating credentials.\n' >&2
      exit 1
    }
    compose run --build --rm --no-deps -T community-credentials "$2"
    ;;
  *)
    printf 'Usage: %s [--dev|--https] {bootstrap|up|migrate|down|status|logs [service]|config|seed|credentials {check|rotate}}\n' "$0" >&2
    exit 2
    ;;
esac
