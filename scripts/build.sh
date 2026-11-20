#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"
source_dir="${OMB_BUILD_SOURCE:-$root/.build/upstream}"
version=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["version"])')
engines=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["engines"])')
image="${OMB_BUILD_IMAGE:-woowtechbot-candidate:$version}"
test -f "$source_dir/Dockerfile"
test ! -e "$source_dir/enterprise"
cmp toolchain/locks/SHA256SUMS toolchain/vendor/SHA256SUMS
bash toolchain/scripts/validate-inputs.sh "$root/toolchain/vendor"
docker build --platform linux/amd64 --target oss-server --build-arg "ENGINES=$engines" \
  --tag "woowtechbot-oss:$version" "$source_dir"
docker build --platform linux/amd64 --build-arg "OSS_BASE_IMAGE=woowtechbot-oss:$version" \
  --tag "woowtechbot-tools:$version" toolchain
docker build --platform linux/amd64 --build-arg "TOOLS_IMAGE=woowtechbot-tools:$version" \
  --label "io.hass.version=$version" --label "org.opencontainers.image.version=$version" \
  --tag "$image" .
docker run --rm --network none --entrypoint node "$image" -e \
  'const fs=require("fs"); if(fs.existsSync("/app/dist-server/enterprise")) process.exit(1); console.log("OSS edition files verified");'
printf 'Built candidate: %s\n' "$image"
