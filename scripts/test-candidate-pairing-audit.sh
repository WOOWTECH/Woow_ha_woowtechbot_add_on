#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
image="${1:?supply an image containing the candidate audit and observer files}"
result_dir="$(mktemp -d)"
name="wtb-pair-audit-${RANDOM}-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$result_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker run -d --name "$name" --network none --memory 2g --memory-swap 2g --cpus 1 \
  --tmpfs /data:rw,size=512m \
  --mount "type=bind,src=$root/scripts/test-candidate-pairing-audit.cjs,dst=/audit-test.cjs,readonly" \
  --mount "type=bind,src=$result_dir,dst=/results" \
  -e OMB_CONTROL_PLANE_URL= -e OMB_DISABLE_MODEL_MANIFEST_FETCH=1 -e OMB_DISABLE_MODEL_CATALOG_FETCH=1 \
  --entrypoint sh "$image" -c '
    printf "%s" '\''{"public_url":"https://fixture.invalid","ingress_origin":"http://ha.test:8123","first_admin_email":"fixture@example.invalid","llm_gw_enabled":false}'\'' > /data/options.json
    exec node /opt/omb-addon/supervisor.cjs
  ' >/dev/null
docker exec -u 0 "$name" node /audit-test.cjs
docker exec -u 0 "$name" node -e '
  const report = require("/results/pairing-audit.json");
  if (!report.complete || Object.values(report.checks).some(value => value !== true)) process.exit(1);
'
