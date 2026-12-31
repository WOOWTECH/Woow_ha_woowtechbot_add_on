'use strict';
// Up to 0.1.13 the add-on could add two protected Odoo MCP entries to the app (apporo_odoo_mcp_url and
// woow_prod_odoo_mcp_url), each pointing at a loopback gateway the add-on started. 0.1.15 removed both settings and
// both gateways. An entry left behind would point at a port nothing listens on any more, so on every start the add-on
// removes an entry that still has exactly its old name and loopback address. Nothing is added or changed, an entry the
// owner pointed elsewhere is kept, and no failure stops the add-on: it is logged and the next start tries again.

const fs = require('node:fs');
const http = require('node:http');

const LEGACY_ENTRIES = Object.freeze(new Map([
  ['ha_apporo_odoo_ro', 'http://127.0.0.1:8093/mcp'],
  ['ha_woow_prod_odoo_ro', 'http://127.0.0.1:8094/mcp'],
]));
// The marker file of the removed sync ("created, not enabled yet"); it means nothing any more.
const LEGACY_PENDING_FILE = '/data/.woowtechbot-managed-mcp-pending.json';
// After the first attempt: 5 s, 10 s, 20 s, 40 s, 80 s, then every 160 s (about 15 minutes in all).
const RETRY_DELAYS_MS = Object.freeze([5000, 10000, 20000, 40000, 80000, 160000, 160000, 160000]);

function request(target, method, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({ ...target, method, path }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) req.destroy(new Error('MCP list too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        let body = {};
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { body = null; }
        resolve({ status: res.statusCode || 0, body });
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('request timed out')));
    req.end();
  });
}

// One pass: list the app's MCP servers and delete the leftover entries. Returns the names removed.
async function removeLegacyMcpEntries(target, { timeoutMs = 5000, call = request } = {}) {
  const listed = await call(target, 'GET', '/api/mcp/servers', timeoutMs);
  if (listed.status !== 200 || !Array.isArray(listed.body?.servers)) throw new Error(`cannot list MCP servers (${listed.status})`);
  const removed = [];
  for (const server of listed.body.servers) {
    if (!server || LEGACY_ENTRIES.get(server.name) !== server.url) continue;
    const result = await call(target, 'DELETE', `/api/mcp/servers/${encodeURIComponent(server.name)}`, timeoutMs);
    if (result.status !== 200) throw new Error(`cannot remove MCP server ${server.name} (${result.status})`);
    removed.push(server.name);
  }
  return removed;
}

const sleepUnref = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

// Runs in the background after the server starts. Returns { done, cancel }; done never rejects.
function startLegacyMcpCleanup(target, options = {}) {
  const log = options.log ?? (message => console.log(message));
  const warn = options.warn ?? (message => console.warn(message));
  const sleep = options.sleep ?? sleepUnref;
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const remove = options.remove ?? (() => removeLegacyMcpEntries(target));
  const pendingFile = options.pendingFile === undefined ? LEGACY_PENDING_FILE : options.pendingFile;
  let cancelled = false;
  async function run() {
    if (pendingFile) { try { fs.rmSync(pendingFile, { force: true }); } catch { /* not ours to fail on */ } }
    let last = '';
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (attempt) await sleep(delays[attempt - 1]);
      if (cancelled) return { status: 'cancelled', removed: [] };
      try {
        const removed = await remove();
        if (removed.length) log(`legacy MCP: removed ${removed.join(', ')} (protected Odoo MCP settings were removed in 0.1.15)`);
        return { status: 'done', removed };
      } catch (error) {
        last = String(error?.message || error).slice(0, 200);
        if (cancelled) return { status: 'cancelled', removed: [] };
      }
    }
    warn(`legacy MCP: could not check for entries left by the removed Odoo MCP settings (${last}); the next start tries again`);
    return { status: 'gave-up', removed: [] };
  }
  return { done: run(), cancel() { cancelled = true; } };
}

module.exports = { LEGACY_ENTRIES, LEGACY_PENDING_FILE, RETRY_DELAYS_MS, removeLegacyMcpEntries, startLegacyMcpCleanup };
