#!/usr/bin/env bash
set -euo pipefail

image="${1:?Expected image repository}"
digest="${2:?Expected image digest}"
version="${3:?Expected release tag}"

if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  printf 'Expected a SHA-256 image digest.\n' >&2
  exit 1
fi

# A single source with no annotations preserves the original manifest bytes.
docker buildx imagetools create --prefer-index=false \
  --tag "$image:$version" --tag "$image:latest" "$image@$digest"

for tag in "$version" latest; do
  manifest_hash="$(docker buildx imagetools inspect --raw "$image:$tag" | sha256sum)"
  if [[ "sha256:${manifest_hash%% *}" != "$digest" ]]; then
    printf 'Release tag %s does not resolve to the verified image digest.\n' "$tag" >&2
    exit 1
  fi
done
