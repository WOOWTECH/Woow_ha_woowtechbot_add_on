#!/usr/bin/env bash
# Test branch only (test/haos-real-20261228, test/haos-real-0.1.9-mcp-edge-20261228): helpers shared by the HAOS steps. Sourced, not run.
# Supervisor calls go to the real Supervisor REST API (sup.py inside hassio_supervisor, with the CLI's own token).
set -Eeuo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd -- "$HERE/../.." && pwd -P)
VM="$HERE/vm.sh"
OUT=${OUT:?OUT must name the evidence directory}
mkdir -p "$OUT"
SLUG=local_woowtechbot
HDIR=/mnt/data/haos-real
# The origin the browser uses and the add-on reaches HA Core at (it checks HA tokens at <ingress_origin>/api/websocket).
# Inside HAOS, 'homeassistant' resolves to Core; on the runner Chromium maps it to the forwarded 127.0.0.1:8123.
# The port is the one Core really answers on (vm.sh wait records it; Core 2026.12 redirects 8123 to 80).
HA_PORT=$(python3 -c 'import sys, urllib.parse as u; print(u.urlsplit(open(sys.argv[1]).read().strip()).port or "")' "${HAOS_WORK:-/mnt/haos}/ha-origin" 2>/dev/null || echo 8123)
ORIGIN=http://homeassistant${HA_PORT:+:$HA_PORT}
export HA_ORIGIN=$ORIGIN HA_API_ORIGIN=http://127.0.0.1${HA_PORT:+:$HA_PORT}
log() { printf '[%(%H:%M:%S)T] %s\n' -1 "$*"; }
hs() { bash "$VM" ssh "$@"; }
# Supervisor 2026.12 renamed add-ons to apps: /data/apps/{local,data} and containers app_<slug> (older: addons, addon_<slug>).
if [ "$(hs 'if [ -d /mnt/data/supervisor/apps ]; then echo apps; else echo addons; fi' 2>/dev/null || echo apps)" = apps ]; then
  CONTAINER=app_$SLUG; APPS_BASE=/mnt/data/supervisor/apps
else
  CONTAINER=addon_$SLUG; APPS_BASE=/mnt/data/supervisor/addons
fi
ADDON_DIR=$APPS_BASE/local/woowtechbot

push_helpers() {
  hs "mkdir -p $HDIR"
  for f in sup.py registry-forward.py; do hs "cat > $HDIR/$f" < "$HERE/$f"; done
}

# sup METHOD PATH [JSON]: prints the response body; non-zero on an HTTP error.
# A failed docker exec (the Supervisor container being replaced by its self-update) is retried; an HTTP error is not.
sup() {
  local method=$1 path=$2 body=${3:-} rc=0 attempt
  for attempt in 1 2 3 4 5 6; do
    rc=0
    hs "docker cp $HDIR/sup.py hassio_supervisor:/tmp/haos-real-sup.py >/dev/null && T=\$(docker exec hassio_cli sh -c 'echo \${SUPERVISOR_TOKEN:-\$HASSIO_TOKEN}') && docker exec -i -e T=\"\$T\" hassio_supervisor python3 /tmp/haos-real-sup.py $method $path" <<<"$body" || rc=$?
    [ "$rc" = 0 ] && return 0
    [ "$rc" = 3 ] && return 1
    echo "sup $method $path: attempt $attempt failed ($rc), retrying" >&2
    sleep 20
  done
  return "$rc"
}
sup_ok() { local r; r=$(sup "$@") || { echo "$r" >&2; return 1; }; jq -e '.result == "ok"' <<<"$r" >/dev/null || { echo "$r" >&2; return 1; }; printf '%s\n' "$r"; }

# The real system this runs on, as the Supervisor reports it.
record_system() {
  local f=$1
  {
    echo '{'
    echo '"info":';       sup_ok GET /info | jq '.data | {hassos, homeassistant, supervisor, docker, machine, arch, operating_system, state, supported, channel}'
    echo ',"os":';        sup_ok GET /os/info | jq '.data | {version, version_latest, board, boot, data_disk}'
    echo ',"supervisor":'; sup_ok GET /supervisor/info | jq '.data | {version, channel, arch, healthy, supported}'
    echo ',"core":';      sup_ok GET /core/info | jq '.data | {version, machine, arch, image, boot}'
    echo ',"host":';      sup_ok GET /host/info | jq '.data | {operating_system, kernel, chassis, deployment, disk_total, disk_free}'
    echo ',"resolution":'; sup_ok GET /resolution/info | jq '.data | {unsupported, unhealthy}'
    echo ',"containers":'; hs 'docker ps --format "{{.Names}} {{.Image}}"' | jq -R . | jq -s .
    echo '}'
  } | jq . > "$f"
}

addon_info() { sup_ok GET /addons/$SLUG/info | jq '.data | {name, slug, version, version_latest, update_available, state, boot, arch, image,
  ingress, ingress_panel, ingress_entry, ingress_url, ingress_port, repository, startup, apparmor, protected, watchdog, host_network,
  options_keys: (.options | keys)}'; }

# start_registry IMAGE REPO TAG: a one-off registry on the runner with the candidate pushed into it.
start_registry() {
  local image=$1 repo=$2 tag=$3
  sudo mkdir -p /mnt/registry && sudo chmod 777 /mnt/registry
  docker inspect haos-registry >/dev/null 2>&1 || docker run -d --name haos-registry -p 127.0.0.1:5000:5000 -v /mnt/registry:/var/lib/registry registry:2 >/dev/null
  for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:5000/v2/ >/dev/null 2>&1 && break; sleep 1; done
  docker tag "$image" "localhost:5000/$repo:$tag"
  docker push -q "localhost:5000/$repo:$tag"
}

# Inside HAOS: 127.0.0.1:5000 forwards to the runner's registry (a container on the host network).
start_guest_forward() {
  hs "img=\$(docker inspect -f '{{.Config.Image}}' hassio_supervisor) && docker rm -f haos-real-registry-forward >/dev/null 2>&1; docker run -d --name haos-real-registry-forward --network host -v $HDIR/registry-forward.py:/fwd.py:ro --entrypoint python3 \"\$img\" /fwd.py >/dev/null"
  for _ in $(seq 1 20); do hs 'docker exec haos-real-registry-forward python3 /fwd.py check' 2>/dev/null && return 0; sleep 2; done
  return 1
}

# place_addon SOURCE_DIR IMAGE_REPO: the add-on directory as a local add-on (/addons/woowtechbot), image name replaced.
place_addon() {
  local src=$1 image=$2 stage
  stage=$(mktemp -d)
  cp "$src"/config.yaml "$src"/icon.png "$src"/logo.png "$src"/DOCS.md "$src"/README.md "$src"/CHANGELOG.md "$stage"/
  [ -d "$src/translations" ] && cp -r "$src/translations" "$stage"/
  sed -i "s#^image: .*#image: $image#" "$stage/config.yaml"
  # PLACE_VERSION (0.1.9 test only): the version the Supervisor sees, so it offers 0.1.8 -> 0.1.9 as an update. The
  # image itself is built from the PR head as is (its labels still say the version in the PR's config.yaml).
  [ -n "${PLACE_VERSION:-}" ] && sed -i "s#^version: .*#version: \"$PLACE_VERSION\"#" "$stage/config.yaml"
  grep -E '^(version|image):' "$stage/config.yaml"
  cp "$stage/config.yaml" "$OUT/placed-config-$(grep -E '^version:' "$stage/config.yaml" | tr -dc '0-9.').yaml"
  tar -C "$stage" -cf - . | hs "rm -rf $ADDON_DIR && mkdir -p $ADDON_DIR && tar -C $ADDON_DIR -xf -"
  python3 - "$stage/config.yaml" "$ORIGIN" > "$RUNNER_TEMP/options.json" <<'PY'
import json, sys, yaml
config = yaml.safe_load(open(sys.argv[1]))
options = dict(config['options'])
options['ingress_origin'] = sys.argv[2]
print(json.dumps({'options': options, 'ingress_panel': True}))
PY
  rm -rf "$stage"
}

wait_health() {
  local name=${1:-health}
  hs "docker exec -i -e HEALTH_WAIT_S=${HEALTH_WAIT_S:-300} $CONTAINER node --input-type=module" < "$HERE/health.mjs" | tee "$OUT/$name.json"
}

wait_state() {
  local want=$1 state=""
  for _ in $(seq 1 90); do
    state=$(sup_ok GET /addons/$SLUG/info | jq -r .data.state) || state=unknown
    [ "$state" = "$want" ] && return 0
    if [ "$state" = error ]; then
      echo "add-on state error; its log:" >&2
      hs "docker logs --tail 120 $CONTAINER" 2>&1 | tee "$OUT/addon-error-log-tail.txt" >&2 || :
      return 1
    fi
    sleep 4
  done
  echo "add-on state $state, wanted $want" >&2
  return 1
}

save_logs() { sup GET /addons/$SLUG/logs > "$RUNNER_TEMP/addon-$1.log" 2>&1 || :; tail -n 80 "$RUNNER_TEMP/addon-$1.log" > "$OUT/addon-log-$1-tail.txt" || :; }

# in_addon "DOCKER_EXEC_FLAGS" SCRIPT [ARGS...]: run a repo script inside the add-on container through stdin.
in_addon() { local flags=$1 script=$2; shift 2; hs "docker exec -i $flags $CONTAINER node --input-type=module - $*" < "$script"; }

# block_upstream: inside HAOS, the add-on network (hassio, 172.30.32.0/23) may not reach any outside address, so a
# protected Odoo connection turned on with a made-up private path never reaches a real Odoo MCP service. The HAOS 18.4
# kernel has no REJECT target (iptables: "Extension REJECT revision 0 not supported") and DROP would turn every attempt
# into a slow timeout, so this uses policy routing: traffic from the hassio network to a non-private address is routed
# to an "unreachable" table (the connection fails at once with EHOSTUNREACH). The Supervisor (172.30.32.2) and the DNS
# plugin (172.30.32.3) keep the main table, private ranges stay on it, and the runner-side registry is reached by the
# host network forwarder, which is not affected.
block_upstream() {
  hs 'set -e
    ip route show table 4711 | grep -q unreachable || ip route add unreachable default table 4711
    add() { ip rule show | grep -q "^$1:" || ip rule add priority "$@"; }
    add 4700 from 172.30.32.2 lookup main
    add 4701 from 172.30.32.3 lookup main
    add 4702 from 172.30.32.0/23 to 10.0.0.0/8 lookup main
    add 4703 from 172.30.32.0/23 to 172.16.0.0/12 lookup main
    add 4704 from 172.30.32.0/23 to 192.168.0.0/16 lookup main
    add 4705 from 172.30.32.0/23 to 127.0.0.0/8 lookup main
    add 4710 from 172.30.32.0/23 lookup 4711
    ip rule show | grep -E "^47[01][0-9]:"; echo "table 4711:"; ip route show table 4711'
}
upstream_block_counters() { hs 'ip rule show | grep -E "^47[01][0-9]:"; ip route show table 4711' || :; }
