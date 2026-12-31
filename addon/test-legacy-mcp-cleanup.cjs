'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { LEGACY_ENTRIES, removeLegacyMcpEntries, startLegacyMcpCleanup } = require('./legacy-mcp-cleanup.cjs');

const servers = [];
after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } });

async function fakeApp(entries, { deleteStatus = 200 } = {}) {
  const calls = [];
  const live = new Map(entries.map(entry => [entry.name, entry]));
  const server = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/mcp/servers') { res.end(JSON.stringify({ servers: [...live.values()] })); return; }
    const match = /^\/api\/mcp\/servers\/([^/]+)$/.exec(req.url);
    if (req.method === 'DELETE' && match) {
      res.statusCode = deleteStatus;
      if (deleteStatus === 200) live.delete(decodeURIComponent(match[1]));
      res.end('{}'); return;
    }
    res.statusCode = 404; res.end('{}');
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { target: { host: '127.0.0.1', port: server.address().port }, calls, live };
}

test('the two entries the removed Odoo MCP settings created are deleted; everything else is left alone', async () => {
  const app = await fakeApp([
    { name: 'ha_apporo_odoo_ro', url: 'http://127.0.0.1:8093/mcp', enabled: true },
    { name: 'ha_woow_prod_odoo_ro', url: 'http://127.0.0.1:8094/mcp', enabled: false },
    { name: 'my_odoo', url: 'https://odoo.example.test/mcp', enabled: true },
  ]);
  assert.deepEqual(await removeLegacyMcpEntries(app.target), ['ha_apporo_odoo_ro', 'ha_woow_prod_odoo_ro']);
  assert.deepEqual([...app.live.keys()], ['my_odoo']);
  assert.deepEqual(app.calls, ['GET /api/mcp/servers', 'DELETE /api/mcp/servers/ha_apporo_odoo_ro',
    'DELETE /api/mcp/servers/ha_woow_prod_odoo_ro']);
  assert.deepEqual(await removeLegacyMcpEntries(app.target), []);
});

test('an entry with the old name that the owner pointed elsewhere is kept', async () => {
  const app = await fakeApp([{ name: 'ha_apporo_odoo_ro', url: 'https://odoo.example.test/mcp', enabled: true }]);
  assert.deepEqual(await removeLegacyMcpEntries(app.target), []);
  assert.deepEqual(app.calls, ['GET /api/mcp/servers']);
  assert.equal(LEGACY_ENTRIES.size, 2);
});

test('a server that is not up yet is retried; a refusal never stops the add-on and the old marker file is removed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'woowbot-legacy-mcp-'));
  const pendingFile = path.join(dir, '.woowtechbot-managed-mcp-pending.json');
  fs.writeFileSync(pendingFile, '{"pending":["ha_apporo_odoo_ro"]}\n');
  let attempts = 0;
  const logs = [], warnings = [];
  const ok = startLegacyMcpCleanup(null, { pendingFile, sleep: async () => {}, retryDelaysMs: [1, 1, 1],
    log: message => logs.push(message), warn: message => warnings.push(message),
    remove: async () => { attempts += 1; if (attempts < 3) throw new Error('connect ECONNREFUSED 127.0.0.1:8799'); return ['ha_apporo_odoo_ro']; } });
  assert.deepEqual(await ok.done, { status: 'done', removed: ['ha_apporo_odoo_ro'] });
  assert.equal(attempts, 3);
  assert.equal(fs.existsSync(pendingFile), false);
  assert.match(logs[0], /^legacy MCP: removed ha_apporo_odoo_ro/);
  assert.deepEqual(warnings, []);

  const app = await fakeApp([{ name: 'ha_apporo_odoo_ro', url: 'http://127.0.0.1:8093/mcp', enabled: true }], { deleteStatus: 500 });
  const refused = startLegacyMcpCleanup(app.target, { pendingFile: null, sleep: async () => {}, retryDelaysMs: [1],
    log: message => logs.push(message), warn: message => warnings.push(message) });
  assert.deepEqual(await refused.done, { status: 'gave-up', removed: [] });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^legacy MCP: could not check .*the next start tries again$/);

  const cancelled = startLegacyMcpCleanup(null, { pendingFile: null, sleep: async () => {}, retryDelaysMs: [1],
    remove: async () => { cancelled.cancel(); throw new Error('ECONNREFUSED'); }, warn: () => {} });
  assert.deepEqual(await cancelled.done, { status: 'cancelled', removed: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});
