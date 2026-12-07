#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"
# OMB_ARCH picks the Home Assistant architecture to build: amd64 (the full image, the
# default) or aarch64 (the Lite image without the document/data tool layer, see
# docs/aarch64-lite.md). Build aarch64 on an arm64 host; QEMU emulation works but is slow.
arch="${OMB_ARCH:-amd64}"
case "$arch" in
  amd64) platform=linux/amd64; suffix="" ;;
  aarch64) platform=linux/arm64; suffix="-aarch64" ;;
  *) printf 'unsupported OMB_ARCH: %s (use amd64 or aarch64)\n' "$arch" >&2; exit 2 ;;
esac
source_dir="${OMB_BUILD_SOURCE:-$root/.build/upstream}"
version=$(python3 scripts/check-release-inputs.py --arch "$arch")
engines=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["engines"])')
node_base=$(python3 -c 'import json; print(json.load(open("source.lock.json"))["node_base"])')
image="${OMB_BUILD_IMAGE:-woowtechbot-candidate:$version$suffix}"
oss_image="woowtechbot-oss:$version$suffix"
test -f "$source_dir/Dockerfile"
test ! -e "$source_dir/enterprise"
docker buildx version >/dev/null
if test "$arch" = amd64; then
  # The audited tool bundle only exists for amd64.
  cmp toolchain/locks/SHA256SUMS toolchain/vendor/SHA256SUMS
  docker run --rm --network none --mount "type=bind,src=$root/toolchain,dst=/checks,readonly" \
    "$node_base" bash /checks/scripts/validate-inputs.sh /checks/vendor
fi
docker build --platform "$platform" --target oss-server --build-arg "ENGINES=$engines" \
  --tag "$oss_image" "$source_dir"
if test "$arch" = amd64; then
  # OMB_TOOLS_IMAGE reuses an already verified tools base (for example one built
  # for an earlier release); the final stage still overlays this release's /app.
  tools_image="${OMB_TOOLS_IMAGE:-}"
  if test -z "$tools_image"; then
    tools_image="woowtechbot-tools:$version"
    docker build --platform linux/amd64 --build-arg "OSS_BASE_IMAGE=$oss_image" \
      --tag "$tools_image" toolchain
  fi
  docker image inspect "$tools_image" >/dev/null
  docker build --platform linux/amd64 --build-arg "TOOLS_IMAGE=$tools_image" \
    --build-arg "APP_IMAGE=$oss_image" \
    --build-arg "BUILD_VERSION=$version" \
    --tag "$image" .
else
  # Lite: the arm64 oss-server image is the base, so there is no tools image to build.
  docker build --platform "$platform" --file Dockerfile.aarch64 \
    --build-arg "APP_IMAGE=$oss_image" \
    --build-arg "BUILD_VERSION=$version" \
    --tag "$image" .
fi
inspect_file=$(mktemp)
trap 'rm -f "$inspect_file"' EXIT
docker image inspect "$image" > "$inspect_file"
python3 scripts/check-release-inputs.py --arch "$arch" --image-inspect "$inspect_file"
docker run --rm --network none --entrypoint node "$image" -e \
  'const fs=require("fs"); if(fs.existsSync("/app/dist-server/enterprise")) process.exit(1); console.log("OSS edition files verified");'
printf 'Built candidate: %s\n' "$image"
