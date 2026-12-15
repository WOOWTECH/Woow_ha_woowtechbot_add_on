#!/usr/bin/env bash
# Run on the external Docker builder with a newly built candidate only.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
image="${1:?supply the exact local candidate image}"
# OMB_ARCH=aarch64 verifies the aarch64 image (OMB_VARIANT=lite: the Lite image, which has no tool-layer suites
# and no document-generation smokes).
# OMB_VERIFY_MEMORY lowers the runtime container limit for small hosts (a 4 GB Raspberry Pi).
arch="${OMB_ARCH:-amd64}"
variant="${OMB_VARIANT:-full}"
tools=1
if [ "$variant" = lite ]; then tools=0; fi
memory="${OMB_VERIFY_MEMORY:-4g}"
inspect_file=$(mktemp)
trap 'rm -f "$inspect_file"' EXIT
docker image inspect "$image" > "$inspect_file"
python3 "$root/scripts/check-release-inputs.py" --arch "$arch" --image-inspect "$inspect_file"
rm -f "$inspect_file"
docker image inspect --format 'Image={{.Id}} bytes={{.Size}}' "$image"
if [ "$tools" = 1 ]; then
  for suite in smoke.sh portability.sh sandbox-verify-tools.sh; do
    docker run --rm --network none --cpus 2 --memory 4g --user 1001 \
      --tmpfs /data:uid=1001,gid=1001,mode=700,size=256m \
      --mount "type=bind,src=$root/toolchain/tests,dst=/test,readonly" \
      --entrypoint bash "$image" "/test/$suite"
  done
fi
runtime=$(mktemp -d "${TMPDIR:-/tmp}/woowtechbot-runtime.XXXXXX")
name="woowtechbot-verify-${runtime##*.}"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || :; rm -rf "$runtime"; }
trap cleanup EXIT
printf '%s\n' '{"public_url":"","ingress_origin":"https://ha.example.invalid","llm_gw_enabled":false,"apporo_odoo_mcp_url":"https://apun-mcp-odoo.woowtech.io/private_fixture_a/mcp","woow_prod_odoo_mcp_url":"https://woowtech-mcp-odoo.woowtech.io/private_fixture_b/mcp"}' > "$runtime/options.json"
# The data directory is ephemeral and contains no user's state or logins.
docker run -d --name "$name" --network none --cpus 2 --memory "$memory" \
  --tmpfs /data:uid=1001,gid=1001,mode=700,size=256m \
  --mount "type=bind,src=$runtime/options.json,dst=/data/options.json,readonly" \
  -e OMB_CONTROL_PLANE_URL= -e OMB_DISABLE_MODEL_MANIFEST_FETCH=1 \
  -e OMB_DISABLE_MODEL_CATALOG_FETCH=1 \
  -e SUPERVISOR_TOKEN=verify-placeholder -e HASSIO_TOKEN=verify-placeholder -e SUPERVISOR_SOCKET=/run/verify-placeholder.sock \
  "$image" >/dev/null
docker exec -i "$name" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
const base='http://127.0.0.1:8799';
let healthy=false;
for(let n=0;n<120;n++) {
  try { healthy=(await fetch(base+'/api/health')).ok; } catch {}
  if(healthy) break;
  await setTimeout(250);
}
assert(healthy,'server did not become healthy');
const pairing=await (await fetch(base+'/api/auth/pairing',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scopes:['client']})})).json();
const pairedResponse=await fetch(base+'/api/auth/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:pairing.code,cookie:true})});
assert.equal(pairedResponse.status,200,'synthetic client pairing failed');
const paired=await pairedResponse.json();
const cookie=pairedResponse.headers.get('set-cookie')?.split(';')[0];
assert(cookie && paired.session?.id,'synthetic client session is missing');
const sessionHeaders={cookie,'x-woowtech-session-id':paired.session.id};
const session=await (await fetch(base+'/api/auth/session',{headers:sessionHeaders})).json();
assert.equal(session.kind,'session','synthetic client is not authenticated');
assert.equal(session.id,paired.session.id,'session ID changed after pairing');
assert.equal(session.capabilities?.woowtechAndroidPush,1,'Android Direct push patch is missing from client sessions');
assert.equal(session.woowtechAndroidPush?.enabled,false,'Android push must be disabled by default');
const logout=await fetch(base+'/api/auth/logout',{method:'POST',headers:{...sessionHeaders,'content-type':'application/json'},body:'{}'});
assert.equal(logout.status,200,'synthetic client logout failed');
const afterLogout=await (await fetch(base+'/api/auth/session',{headers:sessionHeaders})).json();
assert.notEqual(afterLogout.kind,'session','synthetic client session survived logout');
for (const port of [8093,8094]) {
  const gateway=await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(gateway.status,200,`isolated MCP gateway ${port} did not start`);
}
const expected=new Map([
  ['ha_apporo_odoo_ro','http://127.0.0.1:8093/mcp'],
  ['ha_woow_prod_odoo_ro','http://127.0.0.1:8094/mcp'],
]);
let managed;
for(let n=0;n<120;n++) {
  managed=await (await fetch(base+'/api/mcp/servers')).json();
  const ready=managed.servers.filter(server=>expected.has(server.name));
  if(ready.length===expected.size && ready.every(server=>server.enabled===true)) break;
  await setTimeout(250);
}
for (const server of managed.servers.filter(server=>expected.has(server.name))) {
  assert.equal(server.url,expected.get(server.name));
  assert.equal(server.enabled,true);
  expected.delete(server.name);
}
assert.equal(expected.size,0,'managed MCP entries were not installed');
const edition=await (await fetch(base+'/api/edition')).json();
assert.equal(edition.edition,'oss');
// Patch 0036: a backup job outside the server can have the workspace held still, and give it back. The Podman edition's
// daily backup stops the container only after this, and looks at each bot's tasks before it asks.
const holdRoute=base+'/api/workspace-backup/hold';
const hold=(method,body)=>fetch(holdRoute,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
let granted;
for(let n=0;n<60;n++) {   // it may still be at work right after its start
  granted=await hold('POST',{ttlSeconds:60});
  if(granted.status!==409) break;
  await setTimeout(500);
}
assert.equal(granted.status,200,'the maintenance hold was not granted');
const lease=await granted.json();
assert(lease.held===true && lease.ttlSeconds===60 && /^[A-Za-z0-9-]{8,128}$/.test(lease.leaseId),'the answer is not a maintenance hold');
assert.equal((await hold('POST',{ttlSeconds:60})).status,409,'a second hold was granted');
assert.equal((await fetch(base+'/api/bots?messages=0')).status,503,'the server takes work while it is held');
assert.equal((await fetch(base+'/api/health')).status,200,'the health check fails while the server is held');
const holdStatus=await (await fetch(base+'/api/workspace-backup/status')).json();
assert(holdStatus.hold?.expiresAt,'the status does not tell of the hold');
assert(!JSON.stringify(holdStatus).includes(lease.leaseId),'the status tells the lease id');
assert.equal((await hold('DELETE',{leaseId:'00000000-not-the-lease'})).status,404,'another id released the hold');
assert.equal((await hold('DELETE',{leaseId:lease.leaseId})).status,200,'the hold was not released');
const botsAfter=await fetch(base+'/api/bots?messages=0');
assert.equal(botsAfter.status,200,'the server stayed shut after the hold was released');
const {bots}=await botsAfter.json();
assert(Array.isArray(bots) && bots.every(bot=>typeof bot.waitingForTeammates==='boolean' && Array.isArray(bot.tasks) &&
  bot.tasks.every(task=>typeof task.busy==='boolean')),'the bots do not say whether they work');
const unpaired=await fetch('http://127.0.0.1:8080/api/config');
assert([401,403].includes(unpaired.status),'public edge admitted an unpaired request');
const forged=await fetch('http://127.0.0.1:8099/api/config',{headers:{
  'x-ingress-path':'/api/hassio_ingress/fake','origin':'https://ha.example.invalid'
}});
assert.equal(forged.status,403,'ingress edge admitted a non-Supervisor source');
const { execFileSync }=await import('node:child_process');
const versions={};
for(const command of ['claude','codex']) versions[command]=execFileSync(command,['--version'],{encoding:'utf8',timeout:15000}).trim();
console.log(JSON.stringify({healthy,edition:edition.edition,maintenanceHold:true,bots:bots.length,unpaired:unpaired.status,forgedIngress:forged.status,engines:versions}));
NODE
# Supervisor credentials are for the add-on's own (root) processes: nothing running as the app user (the upstream server and every
# command the AI runs) may inherit them. Run as that user: it can read only its own processes' environment, which is the point.
docker exec -i --user 1001:1001 "$name" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
let checked=0;
for (const pid of readdirSync('/proc').filter(entry=>/^\d+$/.test(entry))) {
  if (Number(pid)===process.pid) continue;   // this checker was started by `docker exec` and carries the container's own environment
  let environment;
  try { environment=readFileSync(`/proc/${pid}/environ`,'latin1'); } catch { continue; }
  checked++;
  for (const name of ['SUPERVISOR_TOKEN','HASSIO_TOKEN','SUPERVISOR_SOCKET']) assert(!new RegExp('(^|\\0)'+name+'=').test(environment),`${name} reached app-user process ${pid}`);
}
assert(checked>0,'no app-user process was readable, so nothing was checked');
console.log(JSON.stringify({appUserProcessesWithoutSupervisorCredentials:checked}));
NODE
if [ "$tools" = 1 ]; then
  timeout 90 docker exec -i --user 1001:1001 "$name" /bin/bash -lc 'python3 -' < "$root/scripts/file-generation-smoke.py"
  timeout 10 docker exec -i --user 1001:1001 "$name" /bin/bash -c 'umask 077; cat > /tmp/generate.py' < "$root/scripts/file-generation-smoke.py"
  timeout 250 docker exec -i --user 1001:1001 -e HOME=/data -e OMB_DATA_DIR=/data/.openmausbot "$name" node --input-type=module < "$root/scripts/file-delivery-smoke.mjs"
  timeout 510 docker exec -i --user 1001:1001 -e HOME=/data -e OMB_DATA_DIR=/data/.openmausbot -e FILE_DELIVERY_CREATE=1 -e FILE_DELIVERY_RICH=1 "$name" node --input-type=module < "$root/scripts/file-delivery-smoke.mjs"
fi
docker inspect --format 'Runtime state={{.State.Status}} oom={{.State.OOMKilled}}' "$name"
