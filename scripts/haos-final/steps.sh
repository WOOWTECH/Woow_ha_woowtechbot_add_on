#!/usr/bin/env bash
# Test branch only (test/haos-final-image-20261228): the steps of the final image test. Usage: steps.sh STEP
# The Supervisor itself pulls the published image ghcr.io/woowtech/<arch>-woowtechbot:<IMAGE_TAG> from GHCR (no artifact,
# no runner registry), installed from the add-on directory of SOURCE_REF (its config.yaml must carry IMAGE_TAG).
# Environment: OUT, ADDON_ARCH (amd64|aarch64), IMAGE_TAG, SOURCE_REF, FROM_TAG and FROM_REF (update flow), EXPECT_FILE
# (expect.py), EXPECTED_DIGEST (optional manifest digest of the release receipt), HA_CREDS.
source "$(dirname -- "${BASH_SOURCE[0]}")/../haos-real/lib.sh"
FINAL=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
ADDON_ARCH=${ADDON_ARCH:?}
IMAGE_TAG=${IMAGE_TAG:?}
GHCR_REPO=woowtech/$ADDON_ARCH-woowtechbot
APP_ENV="--user 1001:1001 -e HOME=/data -e OMB_DATA_DIR=/data/.openmausbot"
expect() { jq -c ".$1" "$EXPECT_FILE"; }

# json_flag, supervisor_exit_count, first_start_holds and start_addon: the same as scripts/haos-real/steps.sh.
json_flag() { if "$@"; then echo true; else echo false; fi; }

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


# source_dir REF VERSION: the add-on files of REF (a tag or commit of this repository), checked to carry VERSION.
source_dir() {
  local ref=$1 version=$2 dir
  dir=$(mktemp -d)
  git -C "$REPO" fetch -q --depth 1 origin "$ref" 2>/dev/null || git -C "$REPO" fetch -q --depth 1 origin "refs/tags/$ref:refs/tags/$ref"
  # Older tags (0.1.7 release candidates) have no DOCS.md or CHANGELOG.md: take the files the tag has, and give
  # place_addon an empty stand-in for a missing text file (recorded). config.yaml must be there.
  local want=(config.yaml icon.png logo.png DOCS.md README.md CHANGELOG.md translations) have=() missing=() f
  for f in "${want[@]}"; do
    if git -C "$REPO" cat-file -e "FETCH_HEAD:$f" 2>/dev/null; then have+=("$f"); else missing+=("$f"); fi
  done
  git -C "$REPO" archive FETCH_HEAD "${have[@]}" | tar -x -C "$dir"
  [ -f "$dir/config.yaml" ] || { echo "$ref has no config.yaml" >&2; return 1; }
  for f in "${missing[@]}"; do
    case $f in DOCS.md|README.md|CHANGELOG.md) : > "$dir/$f" ;; translations) ;; *) echo "$ref has no $f" >&2; return 1 ;; esac
  done
  grep -q "^version: \"$version\"" "$dir/config.yaml" || { echo "config.yaml of $ref is not version $version" >&2; grep '^version' "$dir/config.yaml" >&2; return 1; }
  echo "$ref $(git -C "$REPO" rev-parse FETCH_HEAD)${missing[*]:+ (not in this ref, empty stand-in: ${missing[*]})}" > "$OUT/source-$version.txt"
  echo "$dir"
}

# The digest GHCR serves for TAG right now (anonymous pull token; the packages are public).
ghcr_digest() {
  local tag=$1 token accept='application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'
  token=$(curl -fsS "https://ghcr.io/token?scope=repository:$GHCR_REPO:pull" | jq -r .token)
  curl -fsSI -H "Authorization: Bearer $token" -H "Accept: $accept" "https://ghcr.io/v2/$GHCR_REPO/manifests/$tag" \
    | tr -d '\r' | awk 'tolower($1)=="docker-content-digest:"{print $2}'
}

# check_ghcr_image NAME TAG: the add-on container runs ghcr.io/<repo>:TAG and HAOS holds the digest GHCR serves for it.
check_ghcr_image() {
  local name=$1 tag=$2 digest haos_image repo_digests config_image want=${EXPECTED_DIGEST:-}
  digest=$(ghcr_digest "$tag")
  config_image=$(hs "docker inspect -f '{{.Config.Image}}' $CONTAINER")
  haos_image=$(hs "docker inspect -f '{{.Image}}' $CONTAINER")
  repo_digests=$(hs "docker image inspect -f '{{json .RepoDigests}}' $haos_image")
  [ "$tag" = "$IMAGE_TAG" ] || want=""
  jq -n --arg d "$digest" --arg ci "$config_image" --arg h "$haos_image" --argjson rd "$repo_digests" --arg want "$want" \
     --arg ref "ghcr.io/$GHCR_REPO:$tag" \
    '{ghcr_reference: $ref, ghcr_manifest_digest: $d, expected_digest: (if $want == "" then null else $want end),
      haos_container_image: $ci, haos_container_image_id: $h, haos_repo_digests: $rd,
      note: "HAOS Docker uses the containerd image store, where an image id is its manifest digest",
      pulled_from_ghcr: ($ci == $ref),
      same: ($d != "" and ($h == $d or ($rd | map(endswith($d)) | any)) and ($want == "" or $want == $d))}' | tee "$OUT/$name.json"
  jq -e '.pulled_from_ghcr and .same' "$OUT/$name.json" >/dev/null
}

# data_format_notice_in LOG: the add-on's one-way data format notice (0.1.7's conversion notice).
data_format_notice_in() { grep -q -E 'data format: .* was last used by an earlier version|資料格式：.*舊版留下的資料' "$1"; }

step=${1:?step}
case $step in
  install)   # fresh install of IMAGE_TAG from GHCR
    src=$(source_dir "$SOURCE_REF" "$IMAGE_TAG")
    place_addon "$src" "ghcr.io/woowtech/{arch}-woowtechbot"
    sup_ok POST /store/reload >/dev/null
    sup_ok GET /store/addons/$SLUG | jq '.data | {slug, version, installed, available, arch, repository, stage}' | tee "$OUT/store-addon.json"
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "Supervisor install (pull from GHCR) took $((SECONDS - t0)) s"
    status=0
    start_addon install "$(jq -r 'if .no_wait_line then 1 else 0 end' "$EXPECT_FILE")" || status=1
    addon_info | tee "$OUT/addon-info-installed.json"
    check_ghcr_image image-installed "$IMAGE_TAG" || status=1
    save_logs installed
    cp "$RUNNER_TEMP/addon-installed.log" "$OUT/addon-log-installed-full.txt" 2>/dev/null || :
    notice=$(json_flag data_format_notice_in "$RUNNER_TEMP/addon-installed.log")
    version=$(jq -r .version "$OUT/addon-info-installed.json")
    jq -n --arg v "$version" --argjson notice "$notice" --argjson e "$(cat "$EXPECT_FILE")" \
      '{addon_version: $v, version_ok: ($v == $e.addon_version), data_format_notice_in_log: $notice,
        notice_ok: ($e.data_format_notice == null or $notice == $e.data_format_notice)}' | tee "$OUT/install-checks.json"
    jq -e '.version_ok and .notice_ok' "$OUT/install-checks.json" >/dev/null || status=1
    exit $status
    ;;

  health)   # /api/health inside the add-on
    hs "docker exec -i -e HEALTH_WAIT_S=60 $CONTAINER node --input-type=module" < "$HERE/health.mjs" > "$OUT/api-health.json"
    jq -n --argjson h "$(cat "$OUT/api-health.json")" --argjson e "$(cat "$EXPECT_FILE")" \
      '{version: $h.version, pass: ($h.version == $e.core_version)}' | tee "$OUT/health-check.json"
    jq -e .pass "$OUT/health-check.json" >/dev/null
    ;;

  ingress)
    OUT_DIR="$OUT/ingress" python3 "$FINAL/ingress_final.py" main
    ;;

  tools)
    [ "$(expect tools_smoke)" = true ] || { echo "tools smoke not asked for"; exit 0; }
    status=0
    in_addon "$APP_ENV -e VARIANT=full" "$HERE/tool-list.mjs" > "$OUT/tool-list.json" || status=1
    jq '{result, checks, error}' "$OUT/tool-list.json" || cat "$OUT/tool-list.json"
    in_addon "$APP_ENV" "$REPO/scripts/test-candidate-document-read.mjs" > "$OUT/document-read-smoke.txt" 2>&1 || status=1
    tail -c 3000 "$OUT/document-read-smoke.txt"
    hs "docker inspect -f 'state={{.State.Status}} oom={{.State.OOMKilled}} restarts={{.RestartCount}}' $CONTAINER" | tee "$OUT/container-after-tools.txt"
    grep -q 'state=running oom=false restarts=0' "$OUT/container-after-tools.txt" || status=1
    exit $status
    ;;

  line)   # 0.1.10 LINE channel, no LINE account: the webhook door through the add-on edge, and the card strings
    [ "$(expect line_channel)" = null ] && rec=1 || rec=0
    status=0
    in_addon "$APP_ENV" "$FINAL/line-door.mjs" > "$OUT/line-door.json" || status=1
    cat "$OUT/line-door.json"
    [ "$rec" = 1 ] && exit 0
    exit $status
    ;;

  install-old)   # update flow: FROM_TAG from GHCR with the add-on files of FROM_REF, and data written
    src=$(source_dir "$FROM_REF" "$FROM_TAG")
    place_addon "$src" "ghcr.io/woowtech/{arch}-woowtechbot"
    sup_ok POST /store/reload >/dev/null
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "$FROM_TAG install from GHCR took $((SECONDS - t0)) s"
    start_addon old 0
    addon_info | tee "$OUT/addon-info-$FROM_TAG.json"
    check_ghcr_image image-old "$FROM_TAG"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" create /tmp/haos-state.json | tee "$OUT/lifecycle-create-old.json"
    jq -e .ok "$OUT/lifecycle-create-old.json" >/dev/null
    hs "docker exec $CONTAINER cat /tmp/haos-state.json" > "$RUNNER_TEMP/state.json"
    hs "docker exec $CONTAINER cat /data/.openmausbot/data-format.json" > "$OUT/data-format-before-update.json" 2>/dev/null || echo '{"marker":"absent"}' > "$OUT/data-format-before-update.json"
    save_logs old
    ;;

  update)   # the Supervisor update FROM_TAG -> IMAGE_TAG, both from GHCR
    src=$(source_dir "$SOURCE_REF" "$IMAGE_TAG")
    place_addon "$src" "ghcr.io/woowtech/{arch}-woowtechbot"
    sup_ok POST /store/reload >/dev/null
    addon_info | tee "$OUT/addon-info-update-offered.json"
    jq -e '.update_available == true and .version_latest == "'"$IMAGE_TAG"'"' "$OUT/addon-info-update-offered.json" >/dev/null
    t0=$SECONDS
    before=$(supervisor_exit_count)
    sup_ok POST /store/addons/$SLUG/update '{"backup":true}' >/dev/null
    log "Supervisor update $FROM_TAG -> $IMAGE_TAG took $((SECONDS - t0)) s"
    status=0
    wait_state started
    wait_health health-after-update
    first_start_holds updated "$before" "$(jq -r 'if .no_wait_line then 1 else 0 end' "$EXPECT_FILE")" || status=1
    addon_info | tee "$OUT/addon-info-updated.json"
    check_ghcr_image image-updated "$IMAGE_TAG" || status=1
    hs "docker exec -i --user 0 $CONTAINER sh -c 'umask 077; cat > /tmp/haos-state.json'" < "$RUNNER_TEMP/state.json"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" restart-verify /tmp/haos-state.json | tee "$OUT/lifecycle-after-update.json" || status=1
    hs "docker exec $CONTAINER cat /data/.openmausbot/data-format.json" > "$OUT/data-format-after-update.json" 2>/dev/null || echo '{"marker":"absent"}' > "$OUT/data-format-after-update.json"
    save_logs updated
    cp "$RUNNER_TEMP/addon-updated.log" "$OUT/addon-log-updated-full.txt" 2>/dev/null || :
    notice=$(json_flag data_format_notice_in "$RUNNER_TEMP/addon-updated.log")
    unchanged=$(json_flag cmp -s "$OUT/data-format-before-update.json" "$OUT/data-format-after-update.json")
    sup_ok GET /backups | jq '[.data.backups[] | select(.name | test("woowtechbot"; "i")) | {slug, name, type, size}]' | tee "$OUT/pre-update-backups.json"
    jq -n --argjson notice "$notice" --argjson unchanged "$unchanged" --argjson e "$(cat "$EXPECT_FILE")" \
       --argjson verify "$(jq .ok "$OUT/lifecycle-after-update.json" 2>/dev/null || echo false)" \
       --arg version "$(jq -r .version "$OUT/addon-info-updated.json")" \
      '{updated_version: $version, data_preserved: $verify, data_format_notice_in_log: $notice, data_format_json_unchanged: $unchanged,
        pass: ($version == $e.addon_version and $verify
               and ($e.data_format_notice == null or $notice == $e.data_format_notice)
               and ($e.data_format_unchanged_on_update == null or $unchanged == $e.data_format_unchanged_on_update))}' | tee "$OUT/upgrade.json"
    jq -e .pass "$OUT/upgrade.json" >/dev/null || status=1
    exit $status
    ;;

  *) echo "unknown step $step" >&2; exit 2 ;;
esac
