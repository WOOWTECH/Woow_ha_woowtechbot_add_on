#!/usr/bin/env bash
# Test branch only (wtb/1200-haos-trim-test), never merged: upgrade test of the 0.1.15 settings trim on real HAOS.
# Usage: steps.sh STEP. 0.1.13 comes from GHCR (the published image, pulled by the Supervisor); the 0.1.15 candidate is
# built on the runner, loaded from the workflow artifact and served to HAOS by a one-off registry on the runner
# (localhost:5000, forwarded into the VM). Nothing is pushed to GHCR.
# Environment: OUT, ADDON_ARCH, IMAGE (candidate tag on the runner), FROM_TAG (0.1.13), FROM_REF (v0.1.13),
# CANDIDATE_REF (commit of the PR), CANDIDATE_VERSION (0.1.15), HA_CREDS.
source "$(dirname -- "${BASH_SOURCE[0]}")/../haos-real/lib.sh"
TRIM=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
ADDON_ARCH=${ADDON_ARCH:?}
LOCAL_IMAGE="localhost:5000/woowtech/{arch}-woowtechbot"
REMOVED='["apporo_odoo_mcp_url","woow_prod_odoo_mcp_url","llm_gw_max_tokens","llm_gw_enabled","llm_gw_upstream","signin_relay_url","signin_relay_token","signin_access_client_id","signin_access_client_secret","android_push_enabled","android_push_relay_url","android_push_credential"]'
KEPT='["public_url","ingress_origin","server_name","timezone","turns_max_running","first_admin_email","published_url"]'

supervisor_exit_count() { hs 'docker logs hassio_supervisor 2>&1' | grep -c 'App woowtechbot exited with non-zero exit code' || :; }

# source_dir REF VERSION: the add-on files of REF, checked to carry VERSION (as scripts/haos-final/steps.sh).
source_dir() {
  local ref=$1 version=$2 dir
  dir=$(mktemp -d)
  git -C "$REPO" fetch -q --depth 1 origin "$ref" 2>/dev/null || git -C "$REPO" fetch -q --depth 1 origin "refs/tags/$ref:refs/tags/$ref"
  git -C "$REPO" archive FETCH_HEAD config.yaml icon.png logo.png DOCS.md README.md CHANGELOG.md translations | tar -x -C "$dir"
  grep -q "^version: \"$version\"" "$dir/config.yaml" || { echo "config.yaml of $ref is not version $version" >&2; return 1; }
  echo "$ref $(git -C "$REPO" rev-parse FETCH_HEAD)" > "$OUT/source-$version.txt"
  echo "$dir"
}

# The options for 0.1.13: old-options.json with this VM's HA address. Values are fake; the file is the evidence.
old_options() {
  jq --arg origin "$ORIGIN" '{options: (.options + {ingress_origin: $origin}), ingress_panel: true}' "$TRIM/old-options.json"
}

holds() {   # holds NAME EXITS_BEFORE: 75 s after health the add-on still runs, never restarted, no new non-zero exit
  local name=$1 before=$2 state container exits
  sleep 75
  state=$(sup_ok GET /addons/$SLUG/info | jq -r .data.state) || state=unknown
  container=$(hs "docker inspect -f '{{.State.Status}} {{.RestartCount}}' $CONTAINER") || container='unknown -1'
  exits=$(supervisor_exit_count)
  jq -n --arg state "$state" --arg status "${container% *}" --argjson restarts "${container#* }" --argjson before "$before" --argjson exits "$exits" \
    '{supervisor_state: $state, container_status: $status, container_restarts: $restarts, nonzero_exits_before: $before,
      nonzero_exits_after: $exits, pass: ($state == "started" and $status == "running" and $restarts == 0 and $exits == $before)}' \
    | tee "$OUT/holds-$name.json"
  jq -e .pass "$OUT/holds-$name.json" >/dev/null
}

step=${1:?step}
case $step in
  install-old)   # 0.1.13 from GHCR with every removed setting filled in (fake values), started once, data written
    src=$(source_dir "$FROM_REF" "$FROM_TAG")
    place_addon "$src" "ghcr.io/woowtech/{arch}-woowtechbot"
    sup_ok POST /store/reload >/dev/null
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/install >/dev/null
    log "$FROM_TAG install from GHCR took $((SECONDS - t0)) s"
    old_options > "$RUNNER_TEMP/old-options.json"
    jq '{options: (.options | with_entries(if (.key | test("token|secret|credential")) then .value = "<fake, see scripts/haos-trim/old-options.json>" else . end)), ingress_panel}' \
      "$RUNNER_TEMP/old-options.json" > "$OUT/old-options-applied.json"
    sup_ok POST /addons/$SLUG/options "$(cat "$RUNNER_TEMP/old-options.json")" | tee "$OUT/old-options-response.json"
    before=$(supervisor_exit_count)
    sup_ok POST /addons/$SLUG/start >/dev/null
    wait_state started
    wait_health health-old
    holds old "$before"
    addon_info | tee "$OUT/addon-info-$FROM_TAG.json"
    # 0.1.13 behaviour with these settings, for comparison: the model gateway listens on 8092, push and relay env set.
    in_addon "--user 0" "$TRIM/probe.mjs" seed | tee "$OUT/probe-old.json"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" create /tmp/haos-state.json | tee "$OUT/lifecycle-create-old.json"
    jq -e .ok "$OUT/lifecycle-create-old.json" >/dev/null
    hs "docker exec $CONTAINER cat /tmp/haos-state.json" > "$RUNNER_TEMP/state.json"
    save_logs old
    grep -E 'settings: |llm-gw|managed MCP|^startup:' "$RUNNER_TEMP/addon-old.log" > "$OUT/addon-log-old-settings-lines.txt" || :
    jq -e '.ports["8092"] == 200 and ([.mcp[].name] | index("ha_apporo_odoo_ro") != null)' "$OUT/probe-old.json" >/dev/null
    ;;

  update)   # the Supervisor update 0.1.13 -> 0.1.15 candidate (runner registry); the old options stay as they were
    start_registry "$IMAGE" "woowtech/$ADDON_ARCH-woowtechbot" "$CANDIDATE_VERSION"
    start_guest_forward | tee "$OUT/registry-forward-check.txt"
    src=$(source_dir "$CANDIDATE_REF" "$CANDIDATE_VERSION")
    place_addon "$src" "$LOCAL_IMAGE"
    sup_ok POST /store/reload >/dev/null
    addon_info | tee "$OUT/addon-info-update-offered.json"
    jq -e '.update_available == true and .version_latest == "'"$CANDIDATE_VERSION"'"' "$OUT/addon-info-update-offered.json" >/dev/null
    hs 'docker logs hassio_supervisor 2>&1 | wc -l' > "$RUNNER_TEMP/sup-lines-before"
    before=$(supervisor_exit_count)
    t0=$SECONDS
    sup_ok POST /store/addons/$SLUG/update '{"backup":false}' | tee "$OUT/update-response.json"
    log "Supervisor update $FROM_TAG -> $CANDIDATE_VERSION took $((SECONDS - t0)) s"
    status=0
    wait_state started || status=1
    wait_health health-updated || status=1
    holds updated "$before" || status=1
    addon_info | tee "$OUT/addon-info-updated.json"
    # What the Supervisor did with the removed keys: its log lines since the update (original text) and the stored options.
    skip=$(cat "$RUNNER_TEMP/sup-lines-before")
    hs "docker logs hassio_supervisor 2>&1 | tail -n +$((skip + 1))" > "$OUT/supervisor-log-since-update.txt" 2>&1 || :
    grep -n -i -E 'woowtechbot|option|schema' "$OUT/supervisor-log-since-update.txt" > "$OUT/supervisor-log-options-lines.txt" || :
    sup_ok GET /addons/$SLUG/info | jq '{options_keys: (.data.options | keys), schema_keys: ([.data.schema[]?.name] // null)}' \
      | tee "$OUT/supervisor-options-after-update.json"
    in_addon "--user 0" "$TRIM/probe.mjs" | tee "$OUT/probe-updated.json"
    in_addon "--user 1001:1001" "$TRIM/probe.mjs" env | tee "$OUT/probe-updated-env.json"
    # Data written by 0.1.13 is still there.
    hs "docker exec -i --user 0 $CONTAINER sh -c 'umask 077; cat > /tmp/haos-state.json'" < "$RUNNER_TEMP/state.json"
    in_addon "--user 0" "$REPO/scripts/test-candidate-lifecycle.mjs" restart-verify /tmp/haos-state.json | tee "$OUT/lifecycle-after-update.json" || status=1
    save_logs updated
    cp "$RUNNER_TEMP/addon-updated.log" "$OUT/addon-log-updated-full.txt" 2>/dev/null || :
    # The Supervisor's log API also returns the 0.1.13 container's lines; the new container's own log has only 0.1.15's.
    hs "docker logs $CONTAINER" > "$OUT/addon-log-updated-container.txt" 2>&1 || :
    # Saving options that still name a removed key, then the kept seven only: the Supervisor's answer, original text.
    sup GET /addons/$SLUG/info | jq '.data.options' > "$RUNNER_TEMP/current-options.json"
    jq '. + {llm_gw_enabled: true}' "$RUNNER_TEMP/current-options.json" > "$RUNNER_TEMP/with-old-key-raw.json"
    jq '{options: .}' "$RUNNER_TEMP/with-old-key-raw.json" > "$RUNNER_TEMP/with-old-key.json"
    { sup POST /addons/$SLUG/options/validate "$(cat "$RUNNER_TEMP/with-old-key-raw.json")" || :; } > "$OUT/validate-with-removed-key.txt" 2>&1
    { sup POST /addons/$SLUG/options "$(cat "$RUNNER_TEMP/with-old-key.json")" || :; } > "$OUT/save-with-removed-key.txt" 2>&1
    hs "docker logs hassio_supervisor 2>&1 | tail -n 30" | grep -i -E 'woowtechbot|option' > "$OUT/supervisor-log-after-save-attempt.txt" || :
    sup GET /addons/$SLUG/info | jq '{options_keys: (.data.options | keys)}' > "$OUT/supervisor-options-after-save-attempt.json" || :
    python3 -I - "$OUT" "$REMOVED" "$KEPT" <<'PY' || status=1
import json, re, sys
from pathlib import Path
out, removed, kept = Path(sys.argv[1]), json.loads(sys.argv[2]), json.loads(sys.argv[3])
probe = json.loads((out / 'probe-updated.json').read_text().strip().splitlines()[-1])
info = json.loads((out / 'addon-info-updated.json').read_text())
log = (out / 'addon-log-updated-container.txt').read_text(errors='replace')
env = json.loads((out / 'probe-updated-env.json').read_text().strip().splitlines()[-1]).get('server_env') or {}
stored = json.loads((out / 'supervisor-options-after-update.json').read_text())['options_keys']
checks = {
  'version_is_candidate': info.get('version') == '0.1.15',
  'holds_75s_after_health': json.loads((out / 'holds-updated.json').read_text())['pass'],
  'data_kept': json.loads((out / 'lifecycle-after-update.json').read_text().strip().splitlines()[-1]).get('ok') is True,
  'no_gateway_ports': all(not isinstance(v, int) for v in probe['ports'].values()),
  'no_gateway_processes': probe['gateway_processes'] == [],
  'legacy_mcp_entries_removed': not any(m['name'] in ('ha_apporo_odoo_ro', 'ha_woow_prod_odoo_ro') for m in probe['mcp']),
  'owner_mcp_entry_kept': any(m['name'] == 'owner_kept_mcp' for m in probe['mcp']),
  'legacy_cleanup_logged': 'legacy MCP: removed' in log,
  'email_signin_503': probe['email_start'].get('status') == 503,
  'pair_page_offers_no_email': probe.get('environment_email_signin') is False,
  'output_limit_32000': env.get('OMB_OPENAI_COMPAT_MAX_TOKENS') == '32000',
  'android_push_off': env.get('WOOWTECH_ANDROID_PUSH') == '0' and not env.get('WOOWTECH_ANDROID_PUSH_RELAY') and not env.get('WOOWTECH_ANDROID_PUSH_CREDENTIAL'),
  'no_signin_relay_env': not any(env.get(k) for k in ('OMB_SIGNIN_RELAY_URL', 'OMB_SIGNIN_RELAY_TOKEN', 'OMB_SIGNIN_ACCESS_CLIENT_ID', 'OMB_SIGNIN_ACCESS_CLIENT_SECRET')),
  'no_managed_mcp_env': 'WOOWTECHBOT_MANAGED_MCP_JSON' not in env,
  'kept_server_name': env.get('OMB_SERVER_NAME') == 'trim-upgrade-test',
  'kept_turns_max_running': env.get('OMB_TURNS_MAX_RUNNING') == '3',
  'kept_timezone': env.get('TZ') == 'Asia/Taipei',
  'no_removed_feature_lines_in_log': not re.search(r'is off: |llm-gw|managed MCP|^startup:', log, re.M),
}
result = {'checks': checks, 'pass': all(checks.values()),
          'recorded': {'supervisor_options_keys_after_update': stored,
                       'removed_keys_still_stored_by_supervisor': [k for k in removed if k in stored],
                       'options_json_keys_in_container': probe.get('options_json_keys'),
                       'kept_keys_stored': [k for k in kept if k in stored]}}
(out / 'verdict.json').write_text(json.dumps(result, indent=1, ensure_ascii=False) + '\n')
print(json.dumps(result, indent=1, ensure_ascii=False))
sys.exit(0 if result['pass'] else 1)
PY
    exit $status
    ;;

  *) echo "unknown step $step" >&2; exit 2 ;;
esac
