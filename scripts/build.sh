#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"
source_dir="${OMB_BUILD_SOURCE:-$root/.build/upstream}"
version=$(python3 scripts/check-release-inputs.py)
engines=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["engines"])')
node_base=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["node_base"])')
hermes_image=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["hermes_image"])')
image="${OMB_BUILD_IMAGE:-woowtechbot-candidate:$version}"
test -f "$source_dir/Dockerfile"
test ! -e "$source_dir/enterprise"
cmp toolchain/locks/SHA256SUMS toolchain/vendor/SHA256SUMS
docker buildx version >/dev/null
docker run --rm --network none --mount "type=bind,src=$root/toolchain,dst=/checks,readonly" \
  "$node_base" bash /checks/scripts/validate-inputs.sh /checks/vendor
docker build --platform linux/amd64 --target oss-server --build-arg "ENGINES=$engines" \
  --tag "woowtechbot-oss:$version" "$source_dir"
# OMB_TOOLS_IMAGE reuses an already verified tools base (for example one built
# for an earlier release); the final stage still overlays this release's /app.
tools_image="${OMB_TOOLS_IMAGE:-}"
if test -z "$tools_image"; then
  tools_image="woowtechbot-tools:$version"
  docker build --platform linux/amd64 --build-arg "OSS_BASE_IMAGE=woowtechbot-oss:$version" \
    --tag "$tools_image" toolchain
fi
docker image inspect "$tools_image" >/dev/null
docker build --platform linux/amd64 --build-arg "TOOLS_IMAGE=$tools_image" \
  --build-arg "APP_IMAGE=woowtechbot-oss:$version" \
  --build-arg "HERMES_IMAGE=$hermes_image" \
  --build-arg "BUILD_VERSION=$version" \
  --tag "$image" .
inspect_file=$(mktemp)
trap 'rm -f "$inspect_file"' EXIT
docker image inspect "$image" > "$inspect_file"
python3 scripts/check-release-inputs.py --image-inspect "$inspect_file"
docker run --rm --network none --entrypoint node "$image" -e \
  'const fs=require("fs"); if(fs.existsSync("/app/dist-server/enterprise")) process.exit(1); console.log("OSS edition files verified");'
printf 'Built candidate: %s\n' "$image"
