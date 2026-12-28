// Test branch only: inside the add-on container, as the maus user (loopback owner API, the same API the bot's
// settings page uses). Reads and changes the protected Odoo MCP entries the launcher manages, and the launcher's
// "created, not enabled yet" record.
//   state                      the managed entries and the record
//   wait-enabled NAME [S]      until NAME exists and is enabled (default 120 s)
//   wait-absent NAME [S]       until NAME is gone
//   disable NAME               the owner turns NAME off (PATCH enabled false), then reads it back
//   write-pending NAME         put NAME in the record (what a PATCH that timed out leaves behind)
//   upstream-blocked HOST      an HTTPS request to HOST from the add-on fails at the connection (the guest blocks it)
import fs from 'node:fs';
import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';

const base = 'http://127.0.0.1:8799';
const PENDING = '/data/.woowtechbot-managed-mcp-pending.json';
const MANAGED = ['ha_apporo_odoo_ro', 'ha_woow_prod_odoo_ro'];

async function j(method, path, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  let parsed = {};
  try { parsed = t ? JSON.parse(t) : {}; } catch { parsed = { raw: t.slice(0, 300) }; }
  return { status: r.status, body: parsed };
}

function pendingRecord() {
  try {
    const st = fs.statSync(PENDING);
    return { present: true, mode: (st.mode & 0o777).toString(8), uid: st.uid, content: JSON.parse(fs.readFileSync(PENDING, 'utf8')) };
  } catch (error) { return { present: false, error: error.code || String(error.message) }; }
}

async function state() {
  const listed = await j('GET', '/api/mcp/servers');
  const servers = Array.isArray(listed.body.servers) ? listed.body.servers : [];
  const managed = servers.filter(s => MANAGED.includes(s.name)).map(s => ({ name: s.name, url: s.url, enabled: s.enabled,
    resultBudget: s.resultBudget, apps: s.apps, type: s.type }));
  const pending = pendingRecord();
  const pendingNames = pending.present && Array.isArray(pending.content?.pending) ? pending.content.pending : [];
  return { at: new Date().toISOString(), list_status: listed.status, managed, server_count: servers.length, pending,
    pending_names: pendingNames };
}

const [mode, name, arg] = process.argv.slice(2);
const entry = s => s.managed.find(m => m.name === name);
let out;
if (mode === 'state') {
  out = await state();
  out.ok = out.list_status === 200;
} else if (mode === 'wait-enabled' || mode === 'wait-absent') {
  const limit = Date.now() + Number(arg || 120) * 1000;
  const polls = [];
  for (;;) {
    const s = await state().catch(error => ({ error: String(error.message) }));
    const e = s.managed && entry(s);
    polls.push({ at: s.at, present: Boolean(e), enabled: e?.enabled ?? null, error: s.error });
    const done = mode === 'wait-enabled' ? e?.enabled === true : (s.list_status === 200 && !e);
    if (done || Date.now() > limit) { out = { ...s, ok: Boolean(done), polls: polls.slice(-5), poll_count: polls.length }; break; }
    await sleep(2000);
  }
} else if (mode === 'disable') {
  const before = await state();
  const patched = await j('PATCH', `/api/mcp/servers/${encodeURIComponent(name)}`, { enabled: false });
  const after = await state();
  out = { patch_status: patched.status, before: entry(before), after: entry(after), pending: after.pending,
    ok: patched.status === 200 && entry(after)?.enabled === false };
} else if (mode === 'write-pending') {
  const before = await state();
  fs.writeFileSync(PENDING, `${JSON.stringify({ pending: [name] })}\n`, { mode: 0o600 });
  out = { entry_before: entry(before), pending: pendingRecord(), ok: entry(before)?.enabled === false };
} else if (mode === 'upstream-blocked') {
  const result = await new Promise(resolve => {
    const req = https.request({ host: name, port: 443, method: 'HEAD', path: '/', timeout: 10000 }, res => {
      res.resume(); resolve({ connected: true, status: res.statusCode });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', error => resolve({ connected: false, error: error.code || error.message }));
    req.end();
  });
  out = { host: name, ...result, ok: result.connected === false };
} else {
  console.error(`unknown mode ${mode}`);
  process.exit(2);
}
console.log(JSON.stringify(out));
if (!out.ok) process.exitCode = 1;
