#!/usr/bin/env bash
# Test real attachment and generate_file paths inside a disposable candidate image.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
image="${1:?supply the exact local candidate image}"
image_id=$(docker image inspect --format '{{.Id}}' "$image")
name="woowtechbot-file-verify-$(python3 -c 'import uuid; print(uuid.uuid4().hex[:12])')"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || :; }
trap cleanup EXIT

start_clean() {
  cleanup
  docker run -d --name "$name" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --pids-limit 256 --cpus 2 --memory 2g \
    --user 1001:1001 --tmpfs /data:rw,uid=1001,gid=1001,size=256m \
    --tmpfs /tmp:rw,uid=1001,gid=1001,size=256m \
    -e HOME=/data -e OMB_DATA_DIR=/data/.openmausbot -e OMB_PORT=8799 \
    -e OMB_CONTROL_PLANE_URL= -e OMB_DISABLE_MODEL_MANIFEST_FETCH=1 \
    -e OMB_DISABLE_MODEL_CATALOG_FETCH=1 --entrypoint node "$image_id" \
    /app/dist-server/index.js >/dev/null
  docker exec "$name" node -e "(async()=>{for(let i=0;i<120;i++){try{if((await fetch('http://127.0.0.1:8799/api/health')).ok)return;}catch{} await new Promise(r=>setTimeout(r,250));}process.exit(1)})()"
}

start_clean
docker exec -i "$name" /bin/sh -c 'umask 077; cat > /tmp/generate.py' < "$root/toolchain/tests/file-generation-smoke.py"
timeout 250 docker exec -i -e FILE_DELIVERY_GENERATOR=/tmp/generate.py "$name" node --input-type=module < "$root/scripts/fixtures/file-delivery-smoke.mjs"
start_clean
timeout 250 docker exec -i -e FILE_DELIVERY_CREATE=1 "$name" node --input-type=module < "$root/scripts/fixtures/file-delivery-smoke.mjs"
echo 'candidate file generation and delivery passed with isolated loopback model'
