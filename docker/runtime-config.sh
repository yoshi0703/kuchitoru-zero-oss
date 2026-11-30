#!/bin/sh
set -eu

settings=$(jq -nace -f /etc/nginx/kuchitoru/runtime-config.jq)
app_source=$(printf '%s' "$settings" | jq -er '.appSource')
supabase_source=$(printf '%s' "$settings" | jq -er '.supabaseSource')
runtime_config=$(printf '%s' "$settings" | jq -ace '.runtimeConfig')

# The validated sources cannot alter this include. Same-origin IPs use 'self'.
sed -e "s| __APP_ORIGIN__|${app_source:+ $app_source}|g" \
    -e "s| __SUPABASE_ORIGIN__|${supabase_source:+ $supabase_source}|g" \
    /etc/nginx/kuchitoru/security-headers.template > /tmp/kuchitoru-security-headers.conf

printf 'window.__KUCHITORU_RUNTIME_CONFIG__ = %s;\n' "$runtime_config" \
  > /usr/share/nginx/html/runtime-config.js
