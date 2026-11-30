#!/usr/bin/env bash
set -euo pipefail

scratch="$RUNNER_TEMP/release-actions"
mkdir -p "$scratch"/{tools,kit,rootfs/usr/local/bin,context,bootstrap-auth}
echo "FIXTURE_DIR=$scratch" >> "$GITHUB_ENV"
echo "DOCKER_CONFIG=$scratch/action-auth" >> "$GITHUB_ENV"
echo "$scratch/tools" >> "$GITHUB_PATH"

curl -fSsL --retry 3 'https://github.com/distribution/distribution/releases/download/v3.1.2/registry_3.1.2_linux_amd64.tar.gz' -o "$scratch/registry.tgz"
echo "40df2224d410f72ae425c3371873b078bbdbda3b8b612be9571f0e6751f3acc8  $scratch/registry.tgz" | sha256sum -c -
tar -xzf "$scratch/registry.tgz" -C "$scratch/tools" registry

curl -fSsL --retry 3 'https://github.com/moby/buildkit/releases/download/v0.26.3/buildkit-v0.26.3.linux-amd64.tar.gz' -o "$scratch/buildkit.tgz"
tar -xzf "$scratch/buildkit.tgz" -C "$scratch/kit"
install -d -m1777 "$scratch/rootfs/tmp"
install -m755 "$scratch/kit/bin/"{buildkitd,buildkit-runc,buildctl} "$scratch/rootfs/usr/local/bin/"
tar -C "$scratch/rootfs" -cf - . | docker import   --change 'ENTRYPOINT ["/usr/local/bin/buildkitd"]'   --change 'ENV PATH=/usr/local/bin:/usr/bin:/bin' - 127.0.0.1:5000/codex-fixture/buildkit:local

# This account and password are made-up and used only by the local registry.
printf '%s\n' 'fixture:$2b$05$abcdefghijklmnopqrstuuZJxRXIBX8d3JF1adWtDaKT7LNt2cwY.' > "$scratch/htpasswd"
cat > "$scratch/registry.yml" <<CONFIG
version: 0.1
storage:
  filesystem:
    rootdirectory: $scratch/storage
http:
  addr: 127.0.0.1:5000
auth:
  htpasswd:
    realm: fixture
    path: $scratch/htpasswd
CONFIG
"$scratch/tools/registry" serve "$scratch/registry.yml" > "$scratch/registry.log" 2>&1 &
echo "$!" > "$scratch/registry.pid"
for _ in {1..50}; do
  if curl -fsS -u fixture:fixture-password http://127.0.0.1:5000/v2/ >/dev/null 2>&1; then break; fi
  sleep .2
done
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:5000/v2/)" = 401
printf '%s' fixture-password | docker --config "$scratch/bootstrap-auth" login --username fixture --password-stdin 127.0.0.1:5000
docker --config "$scratch/bootstrap-auth" push 127.0.0.1:5000/codex-fixture/buildkit:local

# This local scanner emits a synthetic SPDX document through BuildKit's scanner protocol.
cat > "$scratch/scanner.c" <<'C'
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
  const char *destination = getenv("BUILDKIT_SCAN_DESTINATION");
  const char *source = getenv("BUILDKIT_SCAN_SOURCE");
  if (!destination || !source) return 1;
  const char *base = strrchr(source, '/');
  char path[4096];
  int size = snprintf(path, sizeof(path), "%s/%s.spdx.json", destination, base ? base + 1 : source);
  if (size < 0 || size >= sizeof(path)) return 1;
  FILE *out = fopen(path, "w");
  if (!out) return 1;
  fputs("{\"_type\":\"https://in-toto.io/Statement/v0.1\","
        "\"predicateType\":\"https://spdx.dev/Document\",\"predicate\":{"
        "\"spdxVersion\":\"SPDX-2.3\",\"dataLicense\":\"CC0-1.0\","
        "\"SPDXID\":\"SPDXRef-DOCUMENT\",\"name\":\"synthetic\","
        "\"documentNamespace\":\"https://example.invalid/spdx/fixture\","
        "\"creationInfo\":{\"created\":\"2026-01-01T00:00:00Z\",\"creators\":[\"Tool: fixture\"]},"
        "\"packages\":[]}}", out);
  return fclose(out) != 0;
}
C
mkdir -p "$scratch/scanner"
cc -static -o "$scratch/scanner/scan" "$scratch/scanner.c"
tar -C "$scratch/scanner" -cf - . | docker import --change 'ENTRYPOINT ["/scan"]' - 127.0.0.1:5000/codex-fixture/scanner:local
docker --config "$scratch/bootstrap-auth" push 127.0.0.1:5000/codex-fixture/scanner:local

printf 'synthetic release payload\n' > "$scratch/context/fixture.txt"
cat > "$scratch/context/Dockerfile" <<'DOCKERFILE'
FROM scratch
ARG FIXTURE_REVISION
LABEL org.opencontainers.image.revision=${FIXTURE_REVISION}
COPY fixture.txt /fixture.txt
DOCKERFILE

curl -fSsL --retry 3 'https://github.com/sigstore/cosign/releases/download/v3.1.2/cosign-linux-amd64' -o "$scratch/tools/cosign"
chmod 755 "$scratch/tools/cosign"
