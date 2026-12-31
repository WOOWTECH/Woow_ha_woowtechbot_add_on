// Test branch only: runs inside the add-on container (as root) and prints one JSON line about the running add-on:
// which loopback gateway ports answer, the app's MCP entries (names and URLs only), the email sign-in door and, from
// /proc, which settings-derived variables the app user's processes carry (names, and only the non-secret values).
// Reading another user's /proc/<pid>/environ needs that user (the container has no CAP_SYS_PTRACE): run 'env' as 1001.
// argv[2]: 'seed' adds the two entries the removed Odoo MCP sync used to create plus an owner entry, then probes.
import { readdirSync, readFileSync } from 'node:fs';
const base = 'http://127.0.0.1:8799';
const mode = process.argv[2] || 'probe';
const out = { mode };
async function call(method, path, body) {
  const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, json };
}
if (mode === 'seed') {
  out.seeded = [];
  for (const [name, url] of [['ha_apporo_odoo_ro', 'http://127.0.0.1:8093/mcp'], ['ha_woow_prod_odoo_ro', 'http://127.0.0.1:8094/mcp'],
    ['owner_kept_mcp', 'http://127.0.0.1:9/mcp']]) {
    const existing = (await call('GET', '/api/mcp/servers')).json?.servers?.find(s => s.name === name);
    if (existing) { out.seeded.push({ name, status: 'already' }); continue; }
    const r = await call('POST', '/api/mcp/servers', { name, type: 'http', url, headers: {}, enabled: true, resultBudget: 16000, apps: true });
    // OpenMausBot creates every new MCP server disabled; enabling is a separate call (as the removed sync did).
    const enabled = r.status === 201 ? await call('PATCH', `/api/mcp/servers/${encodeURIComponent(name)}`, { enabled: true }) : null;
    out.seeded.push({ name, status: r.status, enable_status: enabled?.status ?? null });
  }
}
if (mode !== 'env') {
out.ports = {};
for (const port of [8092, 8093, 8094]) {
  try { const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) }); out.ports[port] = r.status; }
  catch (e) { out.ports[port] = String(e?.cause?.code || e?.message || e); }
}
const servers = (await call('GET', '/api/mcp/servers')).json?.servers || [];
out.mcp = servers.map(s => ({ name: s.name, url: s.url, enabled: s.enabled }));
try {
  const r = await fetch('http://127.0.0.1:8080/api/auth/email/start', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{}', signal: AbortSignal.timeout(10000) });
  out.email_start = { status: r.status, body: (await r.text()).slice(0, 200) };
} catch (e) { out.email_start = { error: String(e?.message || e) }; }
// What the pair page reads to decide whether to show an email sign-in entry (shared patch 0053: false without a mail route).
try { out.environment_email_signin = (await call('GET', '/.well-known/openmausbot/environment')).json?.capabilities?.emailSignIn ?? null; }
catch (e) { out.environment_email_signin = String(e?.message || e); }
}
const NAMES = ['OMB_OPENAI_COMPAT_MAX_TOKENS', 'OMB_SERVER_NAME', 'OMB_TURNS_MAX_RUNNING', 'TZ', 'WOOWTECH_ANDROID_PUSH',
  'WOOWTECH_ANDROID_PUSH_RELAY', 'WOOWTECH_ANDROID_PUSH_CREDENTIAL', 'OMB_SIGNIN_RELAY_URL', 'OMB_SIGNIN_RELAY_TOKEN',
  'OMB_SIGNIN_ACCESS_CLIENT_ID', 'OMB_SIGNIN_ACCESS_CLIENT_SECRET', 'WOOWTECHBOT_MANAGED_MCP_JSON'];
const SHOW = new Set(['OMB_OPENAI_COMPAT_MAX_TOKENS', 'OMB_SERVER_NAME', 'OMB_TURNS_MAX_RUNNING', 'TZ', 'WOOWTECH_ANDROID_PUSH']);
let server = null;
for (const pid of readdirSync('/proc').filter(p => /^\d+$/.test(p))) {
  let cmd = '', env = '';
  try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'latin1'); env = readFileSync(`/proc/${pid}/environ`, 'latin1'); } catch { continue; }
  // The server the launcher starts carries OMB_TUNNEL_SOCKET (set only by launcher.cjs for its child).
  if (!/(^|\0)OMB_TUNNEL_SOCKET=/.test(env)) continue;
  out.candidates = [...(out.candidates || []), cmd.split('\0').join(' ').trim().slice(0, 120)];
  if (server && !cmd.includes('dist-server')) continue;
  const vars = Object.fromEntries(env.split('\0').filter(Boolean).map(v => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
  server = { pid: Number(pid), cmd: cmd.split('\0').join(' ').trim().slice(0, 120) };
  for (const name of NAMES) {
    if (!(name in vars)) continue;
    server[name] = SHOW.has(name) ? vars[name] : (vars[name] ? '<set, not shown>' : '');
  }
  if (cmd.includes('dist-server')) break;
}
out.server_env = server;
out.gateway_processes = readdirSync('/proc').filter(p => /^\d+$/.test(p)).map(p => { try { return readFileSync(`/proc/${p}/cmdline`, 'latin1'); } catch { return ''; } })
  .filter(c => /llm-gw\.mjs|odoo-mcp-readonly\.mjs/.test(c)).map(c => c.split('\0').join(' ').trim());
if (mode !== 'env') try { out.options_json_keys = Object.keys(JSON.parse(readFileSync('/data/options.json', 'utf8'))).sort(); } catch (e) { out.options_json_keys = String(e.message); }
console.log(JSON.stringify(out));
