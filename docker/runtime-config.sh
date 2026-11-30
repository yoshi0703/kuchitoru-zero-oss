#!/bin/sh
set -eu

runtime_config=$(jq -nace -f /etc/nginx/kuchitoru/runtime-config.jq)
app_origin=$(printf '%s' "$runtime_config" | jq -er '.appOrigin')
supabase_origin=$(printf '%s' "$runtime_config" | jq -er '.supabaseUrl')

# The validated origins contain only URI characters and cannot alter this include.
sed -e "s|__APP_ORIGIN__|$app_origin|g" \
    -e "s|__SUPABASE_ORIGIN__|$supabase_origin|g" \
    /etc/nginx/kuchitoru/security-headers.template > /tmp/kuchitoru-security-headers.conf

printf 'window.__KUCHITORU_RUNTIME_CONFIG__ = %s;\n' "$runtime_config" \
  > /usr/share/nginx/html/runtime-config.js
