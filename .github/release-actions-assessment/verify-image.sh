#!/usr/bin/env bash
set -euo pipefail

[[ "$IMAGE_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]
root=http://127.0.0.1:5000/v2/codex-fixture/image
fetch() { curl -fsS -u fixture:fixture-password "$@"; }
accept='Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json'
for tag in v0.0.0-fixture latest; do
  actual=$(fetch -I -H "$accept" "$root/manifests/$tag" | tr -d '\r' | awk 'tolower($1)=="docker-content-digest:" {print $2}')
  test "$IMAGE_DIGEST" = "$actual"
done
docker image inspect codex-fixture:ci --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' | grep -Fx "$GITHUB_SHA"
fetch -H "$accept" "$root/manifests/$IMAGE_DIGEST" | jq -r '
  .manifests[]
  | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest")
  | .digest' | while read -r digest; do
    fetch -H "$accept" "$root/manifests/$digest" | jq -r '.layers[].annotations["in-toto.io/predicate-type"]'
  done > "$FIXTURE_DIR/attestations"
grep -Fx 'https://spdx.dev/Document' "$FIXTURE_DIR/attestations"
grep -E '^https://slsa.dev/provenance/' "$FIXTURE_DIR/attestations"

cd "$FIXTURE_DIR"
export COSIGN_PASSWORD=fixture-key-password
export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9
export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" all_proxy="$ALL_PROXY"
export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
cosign generate-key-pair
target="127.0.0.1:5000/codex-fixture/image@$IMAGE_DIGEST"
cosign sign --yes --key cosign.key --allow-insecure-registry --use-signing-config=false --tlog-upload=false --bundle cosign.bundle.json "$target"
test -s cosign.bundle.json
cosign verify --key cosign.pub --allow-insecure-registry --offline --insecure-ignore-tlog "$target" > verified.json
jq -e --arg digest "$IMAGE_DIGEST" '[.[].critical.image["docker-manifest-digest"]] | index($digest) != null' verified.json
