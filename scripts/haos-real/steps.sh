#!/usr/bin/env bash
# Test branch only (test/haos-real-20261228, test/haos-real-0.1.9-mcp-edge-20261228): the steps of the HAOS workflow. Usage: steps.sh STEP
# Environment: OUT (evidence directory), IMAGE (candidate tag loaded on the runner), ADDON_ARCH (amd64|aarch64),
# VERSION (0.1.8), VARIANT (full|lite), HA_CREDS (from onboard.py).
source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"
ADDON_ARCH=${ADDON_ARCH:-amd64}
VERSION=${VERSION:-0.1.8}
VARIANT=${VARIANT:-full}
LOCAL_IMAGE="localhost:5000/woowtech/{arch}-woowtechbot"
APP_ENV="--user 1001:1001 -e HOME=/data -e OMB_DATA_DIR=/data/.openmausbot"

json_flag() { if "$@"; then echo true; else echo false; fi; }

install_current() {   # the 0.1.8 candidate as a local add-on pulled from the runner's registry
  start_registry "$IMAGE" "woowtech/$ADDON_ARCH-woowtechbot" "$VERSION"
  start_guest_forward | tee "$OUT/registry-forward-check.txt"
  place_addon "$REPO" "$LOCAL_IMAGE"
  # 0.1.9 optional options: OPTIONS_OVERRIDE replaces the options the first start uses (for example {"options": {}}:
  # nothing filled in, the Supervisor merges the shipped defaults).
  if [ -n "${OPTIONS_OVERRIDE:-}" ]; then printf '%s\n' "$OPTIONS_OVERRIDE" > "$RUNNER_TEMP/options.json"; cp "$RUNNER_TEMP/options.json" "$OUT/options-override.json"; fi
  sup_ok POST /store/reload >/dev/null
}

check_image() {   # the add-on container runs the candidate: registry manifest config == candidate image id, HAOS image == that manifest
  local name=$1 image=${2:-$IMAGE} tag=${3:-$VERSION} candidate manifest digest config haos_image repo_digests base=http://127.0.0.1:5000/v2/woowtech/$ADDON_ARCH-woowtechbot
  local accept='application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json'
  candidate=$(docker image inspect -f '{{.Id}}' "$image")
  manifest=$(curl -fsS -H "Accept: $accept" "$base/manifests/$tag")
  digest=$(curl -fsSI -H "Accept: $accept" "$base/manifests/$tag" | tr -d '\r' | awk 'tolower($1)=="docker-content-digest:"{print $2}')
  config=$(jq -r .config.digest <<<"$manifest")
  haos_image=$(hs "docker inspect -f '{{.Image}}' $CONTAINER")
  repo_digests=$(hs "docker image inspect -f '{{json .RepoDigests}}' $haos_image")
  jq -n --arg c "$candidate" --arg m "$digest" --arg cfg "$config" --arg h "$haos_image" --argjson rd "$repo_digests" \
     --arg tag "$(hs "docker inspect -f '{{.Config.Image}}' $CONTAINER")" \
    '{candidate_image_id: $c, registry_manifest_digest: $m, registry_manifest_config_digest: $cfg, haos_container_image: $tag,
      haos_container_image_id: $h, haos_repo_digests: $rd,
      note: "HAOS Docker uses the containerd image store, where an image id is its manifest digest",
      same: ($cfg == $c and ($h == $m or $h == $c or ($rd | map(endswith($m)) | any)))}' | tee "$OUT/$name.json"
  jq -e .same "$OUT/$name.json" >/dev/null
}

# Non-zero exits of the add-on the Supervisor has logged so far (a fresh VM per job, so none before the first start).
supervisor_exit_count() { hs 'docker logs hassio_supervisor 2>&1' | grep -c 'App woowtechbot exited with non-zero exit code' || :; }

# first_start_holds NAME EXITS_BEFORE CHECK_NEW_LAUNCHER: the first start must succeed (0.1.8: no restart is allowed). 75 s
# after the add-on answered its health check (past the launcher's 60 s managed MCP window, which starts before that), the
# Supervisor still reports started, the container is running and was never restarted, the Supervisor logged no new
# non-zero exit, and the add-on log has no "failed to apply the protected Odoo connections". With CHECK_NEW_LAUNCHER=1 the
# log must also show the 0.1.8 launcher's line for no Odoo connection turned on (the options keep both connections off).
first_start_holds() {
  local name=$1 before=$2 check_new=${3:-1} state container exits logs failed=false nowait=false
  sleep 75
  state=$(sup_ok GET /addons/$SLUG/info | jq -r .data.state) || state=unknown
  container=$(hs "docker inspect -f '{{.State.Status}} {{.RestartCount}}' $CONTAINER") || container='unknown -1'
  exits=$(supervisor_exit_count)
  logs=$(hs "docker logs $CONTAINER" 2>&1 || :)
  grep -E 'managed MCP|^startup:' <<<"$logs" > "$OUT/managed-mcp-log-$name.txt" || :
  grep -q 'failed to apply the protected Odoo connections' <<<"$logs" && failed=true
  grep -q 'no protected Odoo connection is turned on; startup does not wait' <<<"$logs" && nowait=true
  jq -n --arg state "$state" --arg status "${container% *}" --argjson restarts "${container#* }" --argjson before "$before" \
     --argjson exits "$exits" --argjson failed "$failed" --argjson nowait "$nowait" --argjson check "$check_new" \
    '{supervisor_state: $state, container_status: $status, container_restarts: $restarts,
      supervisor_nonzero_exits_before: $before, supervisor_nonzero_exits_after: $exits,
      managed_mcp_failure_in_log: $failed, no_wait_line_in_log: $nowait, starts: 1,
      pass: ($state == "started" and $status == "running" and $restarts == 0 and $exits == $before and ($failed | not)
             and ($check == 0 or $nowait))}' | tee "$OUT/first-start-$name.json"
  jq -e .pass "$OUT/first-start-$name.json" >/dev/null
}

start_addon() {
  local name=$1 check_new=${2:-1} t0=$SECONDS before
  sup_ok POST /addons/$SLUG/options "$(cat "$RUNNER_TEMP/options.json")" >/dev/null
  before=$(supervisor_exit_count)
  sup_ok POST /addons/$SLUG/start >/dev/null
  # One start only: an add-on that ends up in error (for example exit 1 from the launcher) fails the run; it is not
  # started again.
  if ! wait_state started; then
    cp "$OUT/addon-error-log-tail.txt" "$OUT/start-failure-$name-1.txt" 2>/dev/null || :
    echo '{"starts": 1, "first_start_ok": false}' > "$OUT/starts-$name.json"
    log "the first start failed ($((SECONDS - t0)) s); no second start (0.1.8 must start on the first try)"
    return 1
  fi
  wait_health "health-$name"
  first_start_holds "$name" "$before" "$check_new"
  echo '{"starts": 1, "first_start_ok": true}' > "$OUT/starts-$name.json"
  log "started on the first try and still running 75 s after it was healthy ($((SECONDS - t0)) s)"
}

# --- 0.1.9 managed MCP edge flow -------------------------------------------------------------------------------------
FAKE_UPSTREAM_HOST=apun-mcp-odoo.woowtech.io
# A made-up private path on the only host the option accepts; the guest blocks every outside HTTPS connection of the
# add-on network first (block_upstream), so nothing reaches a real service.
FAKE_UPSTREAM_URL="https://$FAKE_UPSTREAM_HOST/private_haosrealfake0000/mcp"
MCP_NAME=ha_apporo_odoo_ro
mcp() { in_addon "$APP_ENV" "$HERE/mcp.mjs" "$@"; }
set_mcp_option() {   # set_mcp_option URL|'': the Apporo Odoo option in the options the next start uses
  jq --arg u "$1" '.options.apporo_odoo_mcp_url = $u' "$RUNNER_TEMP/options.json" > "$RUNNER_TEMP/options.next" &&
    mv "$RUNNER_TEMP/options.next" "$RUNNER_TEMP/options.json"
}
# restart_addon NAME CHECK_NO_WAIT: the owner's restart through the Supervisor with the current options; then the same
# first-start checks (started, healthy, still running 75 s later, no restart, no new non-zero exit, no managed MCP failure).
restart_addon() {
  local name=$1 check_new=${2:-0} before t0=$SECONDS
  sup_ok POST /addons/$SLUG/options "$(cat "$RUNNER_TEMP/options.json")" >/dev/null
  before=$(supervisor_exit_count)
  sup_ok POST /addons/$SLUG/restart >/dev/null
  if ! wait_state started; then
    cp "$OUT/addon-error-log-tail.txt" "$OUT/start-failure-$name-1.txt" 2>/dev/null || :
    log "the start after the restart ($name) failed; no second start"
    return 1
  fi
  # Called as "restart_addon ... || exit 1", where set -e does not apply: every failure returns explicitly.
  wait_health "health-$name" || { hs "docker logs $CONTAINER" > "$OUT/addon-log-$name.txt" 2>&1 || :; return 1; }
  first_start_holds "$name" "$before" "$check_new" || { hs "docker logs $CONTAINER" > "$OUT/addon-log-$name.txt" 2>&1 || :; return 1; }
  hs "docker logs $CONTAINER" > "$OUT/addon-log-$name.txt" 2>&1 || :
  log "restart $name: started on the first try and still running 75 s after it was healthy ($((SECONDS - t0)) s)"
}
# edge_result NAME JSON...: record a check; a failed check fails the step but every check of the step is recorded.
edge_status=0
edge_check() { local name=$1; shift; if "$@" > "$OUT/$name.json"; then log "$name: ok"; else log "$name: FAILED"; edge_status=1; fi; cat "$OUT/$name.json"; }

step=${1:?step}
case $step in
  system)
    push_helpers
    record_system "$OUT/system.json"
    jq -c '{os: .os.version, board: .os.board, supervisor: .supervisor.version, core: .core.version, docker: .info.docker}' "$OUT/system.json"
    ;;

  onboard)
    python3 -I "$HERE/onboard.py" "$HA_CREDS" "$OUT/onboarding.json"
    ;;

  install)
    install_current
    sup_ok GET /store/addons/$SLUG | jq '.data | {slug, version, installed, available, arch, repository, stage}' | tee "$OUT/store-addon.json"
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "Supervisor install (pull from the loopback registry) took $((SECONDS - t0)) s"
    start_addon install
    addon_info | tee "$OUT/addon-info-installed.json"
    check_image image-installed
    save_logs installed
    ;;

  ingress)
    OUT_DIR="$OUT/ingress" python3 "$HERE/ingress.py" main
    ;;

  pair)   # 0.1.9 optional options: the pairing page (notices, browser one-time code, admin session) and the start log
    status=0
    OUT_DIR="$OUT/ingress" python3 "$HERE/ingress.py" pair "$FLOW" || status=1
    sup_ok GET /addons/$SLUG/info | jq '.data | {state, version, options}' > "$OUT/addon-options-$FLOW.json"
    hs "docker logs $CONTAINER" > "$OUT/addon-log-$FLOW.txt" 2>&1 || :
    grep -E '^settings: |^startup:' "$OUT/addon-log-$FLOW.txt" > "$OUT/settings-lines-$FLOW.txt" || :
    cat "$OUT/settings-lines-$FLOW.txt"
    if grep -q '^startup:' "$OUT/addon-log-$FLOW.txt"; then log 'a startup error was logged'; status=1; fi
    for line in ${EXPECT_LOG:+"$EXPECT_LOG"}; do grep -qF -- "$line" "$OUT/addon-log-$FLOW.txt" || { log "missing log line: $line"; status=1; }; done
    if [ -n "${EXPECT_NO_OFF:-}" ] && grep -q ' is off: ' "$OUT/addon-log-$FLOW.txt"; then log 'a feature notice was logged with nothing switched on'; status=1; fi
    exit $status
    ;;

  tools)
    status=0
    in_addon "$APP_ENV -e VARIANT=$VARIANT" "$HERE/tool-list.mjs" > "$OUT/tool-list.json" || status=1
    jq '{result, checks, error}' "$OUT/tool-list.json" || cat "$OUT/tool-list.json"
    if [ "$VARIANT" = full ]; then
      in_addon "$APP_ENV" "$REPO/scripts/test-candidate-document-read.mjs" > "$OUT/document-read-smoke.txt" 2>&1 || status=1
      tail -c 3000 "$OUT/document-read-smoke.txt"
    fi
    hs "docker inspect -f 'state={{.State.Status}} oom={{.State.OOMKilled}} restarts={{.RestartCount}}' $CONTAINER" | tee "$OUT/container-after-tools.txt"
    exit $status
    ;;

  backup)
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" create /tmp/haos-state.json | tee "$OUT/lifecycle-create.json"
    jq -e .ok "$OUT/lifecycle-create.json" >/dev/null
    hs "docker exec $CONTAINER cat /tmp/haos-state.json" > "$RUNNER_TEMP/state.json"
    t0=$SECONDS
    slug=$(sup_ok POST /backups/new/partial '{"name":"haos-real woowtechbot","addons":["local_woowtechbot"],"homeassistant":false}' | jq -r .data.slug)
    log "backup $slug took $((SECONDS - t0)) s"
    sup_ok GET /backups/$slug/info | jq '.data | {slug, type, name, size, compressed, protected, homeassistant, folders,
      addons: [.addons[] | {slug, version, size}]}' | tee "$OUT/backup-info.json"
    wait_state started
    wait_health health-after-backup
    in_addon "--user 0" "$HERE/mutate.mjs" change | tee "$OUT/after-backup-change.json"
    bot=$(jq -r .botId "$OUT/after-backup-change.json")
    t0=$SECONDS
    sup_ok POST /backups/$slug/restore/partial '{"addons":["local_woowtechbot"]}' >/dev/null
    log "restore took $((SECONDS - t0)) s"
    wait_state started
    wait_health health-after-restore
    hs "docker exec -i --user 0 $CONTAINER sh -c 'umask 077; cat > /tmp/haos-state.json'" < "$RUNNER_TEMP/state.json"
    status=0
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" restart-verify /tmp/haos-state.json | tee "$OUT/lifecycle-after-restore.json" || status=1
    in_addon "--user 0" "$HERE/mutate.mjs" check "$bot" | tee "$OUT/after-restore-check.json" || status=1
    addon_info > "$OUT/addon-info-after-restore.json"
    save_logs after-restore
    exit $status
    ;;

  uninstall)
    OUT_DIR="$OUT/ingress" python3 "$HERE/ingress.py" panels before-removal || :
    sup_ok POST /addons/$SLUG/stop >/dev/null
    wait_state stopped
    addon_info > "$OUT/addon-info-stopped.json"
    stopped_container=$(hs "docker ps --filter name=^/$CONTAINER\$ -q" | wc -l)
    hs "ls -la $APPS_BASE/data/$SLUG" > "$OUT/data-dir-before-uninstall.txt" 2>&1 || :
    sup_ok POST /addons/$SLUG/uninstall >/dev/null
    sleep 5
    OUT_DIR="$OUT/ingress" python3 "$HERE/ingress.py" panels after-removal || :
    installed=$(sup_ok GET /store/addons/$SLUG | jq .data.installed)
    containers=$(hs "docker ps -a --filter name=_$SLUG\$ -q" | wc -l)
    images=$(hs "docker images -q --filter 'reference=localhost:5000/woowtech/*'" | wc -l)
    data_gone=$(hs "test -e $APPS_BASE/data/$SLUG && echo false || echo true")
    panels_after=$(jq '.woowtechbot_panels | length' "$OUT/ingress/panels-after-removal.json" 2>/dev/null || echo null)
    panels_before=$(jq '.woowtechbot_panels | length' "$OUT/ingress/panels-before-removal.json" 2>/dev/null || echo null)
    jq -n --argjson installed "$installed" --argjson containers "$containers" --argjson images "$images" --argjson data_gone "$data_gone" \
      --argjson stopped_running "$stopped_container" --argjson pb "$panels_before" --argjson pa "$panels_after" \
      '{stop: {running_containers_after_stop: $stopped_running}, uninstall: {store_installed: $installed, addon_containers: $containers,
        candidate_images_left: $images, addon_data_dir_removed: $data_gone, ingress_panels_before: $pb, ingress_panels_after: $pa},
        clean: ($stopped_running == 0 and $installed == false and $containers == 0 and $images == 0 and $data_gone == true and $pa == 0)}' \
      | tee "$OUT/uninstall.json"
    jq -e .clean "$OUT/uninstall.json" >/dev/null
    ;;

  install-old)   # upgrade path: the public 0.1.7 (same config as the store's) pulled from GHCR as the same local add-on
    old=$(mktemp -d)
    git -C "$REPO" fetch -q --depth 1 origin main
    git -C "$REPO" archive FETCH_HEAD config.yaml icon.png logo.png DOCS.md README.md CHANGELOG.md translations | tar -x -C "$old"
    git -C "$REPO" rev-parse FETCH_HEAD > "$OUT/old-source-commit.txt"
    grep -q '^version: "0.1.7"' "$old/config.yaml"
    place_addon "$old" "ghcr.io/woowtech/{arch}-woowtechbot"
    sup_ok POST /store/reload >/dev/null
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "0.1.7 install from GHCR took $((SECONDS - t0)) s"
    start_addon old 0
    addon_info | tee "$OUT/addon-info-0.1.7.json"
    hs "docker inspect -f '{{.Image}} {{.Config.Image}}' $CONTAINER" | tee "$OUT/image-0.1.7.txt"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" create /tmp/haos-state.json | tee "$OUT/lifecycle-create-0.1.7.json"
    jq -e .ok "$OUT/lifecycle-create-0.1.7.json" >/dev/null
    hs "docker exec $CONTAINER cat /tmp/haos-state.json" > "$RUNNER_TEMP/state.json"
    hs "docker exec $CONTAINER cat /data/.openmausbot/data-format.json" > "$OUT/data-format-0.1.7.json" 2>/dev/null || echo '{"marker":"absent"}' > "$OUT/data-format-0.1.7.json"
    save_logs old
    ;;

  update)
    install_current
    addon_info | tee "$OUT/addon-info-update-offered.json"
    jq -e '.update_available == true and .version_latest == "'"$VERSION"'"' "$OUT/addon-info-update-offered.json" >/dev/null
    t0=$SECONDS
    before=$(supervisor_exit_count)
    sup_ok POST /store/addons/$SLUG/update '{"backup":true}' >/dev/null
    log "Supervisor update 0.1.7 -> $VERSION took $((SECONDS - t0)) s"
    wait_state started
    wait_health health-after-update
    first_start_holds updated "$before" 1
    addon_info | tee "$OUT/addon-info-updated.json"
    check_image image-updated
    hs "docker exec -i --user 0 $CONTAINER sh -c 'umask 077; cat > /tmp/haos-state.json'" < "$RUNNER_TEMP/state.json"
    status=0
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" restart-verify /tmp/haos-state.json | tee "$OUT/lifecycle-after-update.json" || status=1
    hs "docker exec $CONTAINER cat /data/.openmausbot/data-format.json" > "$OUT/data-format-after-update.json" || :
    save_logs updated
    grep -q 'only way back is a Home Assistant backup' "$RUNNER_TEMP/addon-updated.log" && notice=true || notice=false
    sup_ok GET /backups | jq '[.data.backups[] | select(.name | test("woowtechbot|0.1.7"; "i")) | {slug, name, type, size, addons: (.content.addons // .addons)}]' \
      | tee "$OUT/pre-update-backups.json"
    jq -n --argjson notice "$notice" --argjson verify "$(jq .ok "$OUT/lifecycle-after-update.json" 2>/dev/null || echo false)" \
      --argjson image "$(jq .same "$OUT/image-updated.json")" --argjson backups "$(jq length "$OUT/pre-update-backups.json")" \
      --arg version "$(jq -r .version "$OUT/addon-info-updated.json")" \
      '{updated_version: $version, data_preserved: $verify, runs_candidate_image: $image, one_way_notice_in_log: $notice, pre_update_backups: $backups,
        pass: ($version == "'"$VERSION"'" and $verify and $image)}' | tee "$OUT/upgrade.json"
    jq -e .pass "$OUT/upgrade.json" >/dev/null || status=1
    exit $status
    ;;

  mcp-on)   # 2. turn on the protected Apporo Odoo connection (made-up endpoint), restart: added and enabled, record cleared
    edge_check mcp-before-on mcp state
    block_upstream | tee "$OUT/upstream-block.txt"
    # The block must hold before the connection is turned on; otherwise stop here.
    mcp upstream-blocked "$FAKE_UPSTREAM_HOST" | tee "$OUT/upstream-blocked-before-on.json"
    set_mcp_option "$FAKE_UPSTREAM_URL"
    restart_addon mcp-on 0 || exit 1
    edge_check mcp-on-enabled mcp wait-enabled "$MCP_NAME" 120
    edge_check mcp-on-upstream-blocked mcp upstream-blocked "$FAKE_UPSTREAM_HOST"
    grep -E "managed MCP: (added|enabled) $MCP_NAME" "$OUT/addon-log-mcp-on.txt" > "$OUT/mcp-on-log-lines.txt" || { log "no 'added $MCP_NAME' line"; edge_status=1; }
    grep -E 'read-only MCP ready' "$OUT/addon-log-mcp-on.txt" >> "$OUT/mcp-on-log-lines.txt" || :
    jq -e '(.pending_names | index("'"$MCP_NAME"'")) == null' "$OUT/mcp-on-enabled.json" >/dev/null || { log "record still names $MCP_NAME"; edge_status=1; }
    upstream_block_counters | tee "$OUT/upstream-block-counters-mcp-on.txt"
    exit $edge_status
    ;;

  owner-off)   # 3. the owner turns the entry off through the owner API, restart: it stays off
    edge_check owner-off-disable mcp disable "$MCP_NAME"
    restart_addon owner-off 0 || exit 1
    sleep 20
    edge_check owner-off-after-restart mcp state
    jq -e '(.managed[] | select(.name == "'"$MCP_NAME"'") | .enabled) == false and ((.pending_names | index("'"$MCP_NAME"'")) == null)' \
      "$OUT/owner-off-after-restart.json" >/dev/null || { log "owner's off was not kept"; edge_status=1; }
    if grep -E "managed MCP: .*(enabled|added|updated) $MCP_NAME" "$OUT/addon-log-owner-off.txt"; then log "the launcher changed the owner's entry"; edge_status=1; fi
    grep -E 'managed MCP|read-only MCP' "$OUT/addon-log-owner-off.txt" > "$OUT/owner-off-log-lines.txt" || :
    exit $edge_status
    ;;

  pending-resume)   # 5. what a timed-out enable leaves behind (entry off + named in the record), restart: enabled again
    edge_check pending-written mcp write-pending "$MCP_NAME"
    restart_addon pending-resume 0 || exit 1
    edge_check pending-resume-enabled mcp wait-enabled "$MCP_NAME" 120
    grep -E "managed MCP: enabled $MCP_NAME" "$OUT/addon-log-pending-resume.txt" > "$OUT/pending-resume-log-lines.txt" || { log "no 'enabled $MCP_NAME' line"; edge_status=1; }
    jq -e '(.pending_names | index("'"$MCP_NAME"'")) == null' "$OUT/pending-resume-enabled.json" >/dev/null || { log "record still names $MCP_NAME"; edge_status=1; }
    exit $edge_status
    ;;

  mcp-off)   # turn the connection off again, restart: startup does not wait, the entry is removed in the background
    edge_check mcp-off-before mcp state
    had_entry=$(jq '[.managed[] | select(.name == "'"$MCP_NAME"'")] | length' "$OUT/mcp-off-before.json")
    set_mcp_option ''
    restart_addon mcp-off 1 || exit 1
    edge_check mcp-off-removed mcp wait-absent "$MCP_NAME" 120
    grep -E 'managed MCP' "$OUT/addon-log-mcp-off.txt" > "$OUT/mcp-off-log-lines.txt" || :
    [ "$had_entry" = 0 ] && log "no $MCP_NAME entry before (nothing to remove)" ||
    grep -q "managed MCP: removed $MCP_NAME" "$OUT/addon-log-mcp-off.txt" || { hs "docker logs $CONTAINER" > "$OUT/addon-log-mcp-off.txt" 2>&1 || :; grep -q "managed MCP: removed $MCP_NAME" "$OUT/addon-log-mcp-off.txt" || { log "no 'removed $MCP_NAME' line"; edge_status=1; }; }
    upstream_block_counters | tee "$OUT/upstream-block-counters-end.txt"
    exit $edge_status
    ;;

  install-018)   # 4. upgrade path: the 0.1.8 candidate (PR #61 head e94a8a8) installed, connection on, data written
    git -C "$REPO" fetch -q --depth 1 origin "$OLD_SOURCE_COMMIT"
    old=$(mktemp -d)
    git -C "$REPO" archive "$OLD_SOURCE_COMMIT" config.yaml icon.png logo.png DOCS.md README.md CHANGELOG.md translations | tar -x -C "$old"
    echo "$OLD_SOURCE_COMMIT" > "$OUT/old-source-commit.txt"
    start_registry "$OLD_IMAGE" "woowtech/$ADDON_ARCH-woowtechbot" 0.1.8
    start_guest_forward | tee "$OUT/registry-forward-check.txt"
    PLACE_VERSION= place_addon "$old" "$LOCAL_IMAGE"
    sup_ok POST /store/reload >/dev/null
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "0.1.8 install took $((SECONDS - t0)) s"
    start_addon old-018 1
    addon_info | tee "$OUT/addon-info-0.1.8.json"
    check_image image-0.1.8 "$OLD_IMAGE" 0.1.8
    block_upstream | tee "$OUT/upstream-block.txt"
    mcp upstream-blocked "$FAKE_UPSTREAM_HOST" | tee "$OUT/upstream-blocked-before-on.json"
    set_mcp_option "$FAKE_UPSTREAM_URL"
    restart_addon old-018-mcp-on 0
    mcp wait-enabled "$MCP_NAME" 120 | tee "$OUT/mcp-0.1.8-enabled.json"
    jq -e .ok "$OUT/mcp-0.1.8-enabled.json" >/dev/null
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" create /tmp/haos-state.json | tee "$OUT/lifecycle-create-0.1.8.json"
    jq -e .ok "$OUT/lifecycle-create-0.1.8.json" >/dev/null
    hs "docker exec $CONTAINER cat /tmp/haos-state.json" > "$RUNNER_TEMP/state.json"
    save_logs old-018
    ;;

  update-019)   # Supervisor update 0.1.8 -> 0.1.9 candidate (PR #62 head): data kept, first start succeeds
    start_registry "$IMAGE" "woowtech/$ADDON_ARCH-woowtechbot" "$PLACE_VERSION"
    place_addon "$REPO" "$LOCAL_IMAGE"
    sup_ok POST /store/reload >/dev/null
    addon_info | tee "$OUT/addon-info-update-offered.json"
    jq -e '.update_available == true and .version_latest == "'"$PLACE_VERSION"'"' "$OUT/addon-info-update-offered.json" >/dev/null
    t0=$SECONDS
    before=$(supervisor_exit_count)
    sup_ok POST /store/addons/$SLUG/update '{"backup":true}' >/dev/null
    log "Supervisor update 0.1.8 -> $PLACE_VERSION took $((SECONDS - t0)) s"
    status=0
    wait_state started || exit 1
    wait_health health-after-update
    first_start_holds updated "$before" 0 || status=1
    hs "docker logs $CONTAINER" > "$OUT/addon-log-updated.txt" 2>&1 || :
    addon_info | tee "$OUT/addon-info-updated.json"
    check_image image-updated "$IMAGE" "$PLACE_VERSION" || status=1
    mcp state | tee "$OUT/mcp-after-update.json" || status=1
    jq -e '(.managed[] | select(.name == "'"$MCP_NAME"'") | .enabled) == true and ((.pending_names | index("'"$MCP_NAME"'")) == null)' \
      "$OUT/mcp-after-update.json" >/dev/null || { log "managed entry not enabled after the update"; status=1; }
    hs "docker exec -i --user 0 $CONTAINER sh -c 'umask 077; cat > /tmp/haos-state.json'" < "$RUNNER_TEMP/state.json"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" restart-verify /tmp/haos-state.json | tee "$OUT/lifecycle-after-update.json" || status=1
    save_logs updated
    sup_ok GET /backups | jq '[.data.backups[] | {slug, name, type, size}]' > "$OUT/backups-after-update.json" || :
    jq -n --argjson verify "$(jq .ok "$OUT/lifecycle-after-update.json" 2>/dev/null || echo false)" \
      --argjson image "$(jq .same "$OUT/image-updated.json" 2>/dev/null || echo false)" \
      --argjson first "$(jq .pass "$OUT/first-start-updated.json" 2>/dev/null || echo false)" \
      --arg version "$(jq -r .version "$OUT/addon-info-updated.json")" \
      '{updated_version: $version, first_start_ok: $first, data_preserved: $verify, runs_candidate_image: $image,
        pass: ($version == "'"$PLACE_VERSION"'" and $first and $verify and $image)}' | tee "$OUT/upgrade.json"
    jq -e .pass "$OUT/upgrade.json" >/dev/null || status=1
    exit $status
    ;;

  *) echo "unknown step $step" >&2; exit 2 ;;
esac
