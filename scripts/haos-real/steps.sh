#!/usr/bin/env bash
# Test branch only (test/haos-real-20261228): the steps of the HAOS workflow. Usage: steps.sh STEP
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
  sup_ok POST /store/reload >/dev/null
}

check_image() {   # the add-on container runs the candidate: registry manifest config == candidate image id, HAOS image == that manifest
  local name=$1 candidate manifest digest config haos_image repo_digests base=http://127.0.0.1:5000/v2/woowtech/$ADDON_ARCH-woowtechbot
  local accept='application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json'
  candidate=$(docker image inspect -f '{{.Id}}' "$IMAGE")
  manifest=$(curl -fsS -H "Accept: $accept" "$base/manifests/$VERSION")
  digest=$(curl -fsSI -H "Accept: $accept" "$base/manifests/$VERSION" | tr -d '\r' | awk 'tolower($1)=="docker-content-digest:"{print $2}')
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

start_addon() {
  local name=$1 t0=$SECONDS
  sup_ok POST /addons/$SLUG/options "$(cat "$RUNNER_TEMP/options.json")" >/dev/null
  sup_ok POST /addons/$SLUG/start >/dev/null
  # Recorded as a finding, then started again (at most 4 starts): the launcher stops the add-on when the server is not
  # ready for the managed MCP sync within 60 s, which a slow (emulated) start can exceed.
  local attempt=1
  until wait_state started; do
    cp "$OUT/addon-error-log-tail.txt" "$OUT/start-failure-$name-$attempt.txt" 2>/dev/null || :
    grep -q 'failed to apply the protected Odoo connections' "$OUT/start-failure-$name-$attempt.txt" || return 1
    (( attempt < 4 )) || return 1
    log "start $attempt stopped by the 60 s managed MCP sync timeout ($((SECONDS - t0)) s so far); starting again"
    attempt=$((attempt + 1))
    sup_ok POST /addons/$SLUG/start >/dev/null
  done
  echo "{\"starts\": $attempt}" > "$OUT/starts-$name.json"
  wait_health "health-$name"
  log "started and healthy in $((SECONDS - t0)) s"
}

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
    start_addon old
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
    sup_ok POST /store/addons/$SLUG/update '{"backup":true}' >/dev/null
    log "Supervisor update 0.1.7 -> $VERSION took $((SECONDS - t0)) s"
    wait_state started
    wait_health health-after-update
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

  *) echo "unknown step $step" >&2; exit 2 ;;
esac
