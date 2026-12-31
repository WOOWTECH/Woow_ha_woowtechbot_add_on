'use strict';
// 0.1.9: every add-on option is optional. Start the real launcher (as test-proxy.cjs does, with
// mock Unix-socket servers instead of the app) with options.json {} and with half-filled
// features, and check that it starts, serves HA Ingress with the automatic HA address and the
// pairing page, and leaves each incomplete feature off with one log line.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const PREFIX = '/api/hassio_ingress/test-token';

async function startLauncher(options, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'woowbot-options-'));
  const servers = [];
  const logs = [];
  let appEnv;
  function fakeSpawn(_cmd, _args, opts) {
    appEnv = opts.env;
    const child = new EventEmitter();
    child.kill = () => {};
    for (const socket of [opts.env.OMB_TUNNEL_SOCKET, opts.env.OMB_WEBHOOK_SOCKET]) {
      const server = http.createServer((req, res) => {
        if (req.url === '/') {
          res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' });
          res.end('<!doctype html>'); return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ url: req.url, headers: req.headers }));
      });
      server.listen(socket);
      servers.push(server);
    }
    return child;
  }
  let source = fs.readFileSync(path.join(__dirname, 'launcher.cjs'), 'utf8');
  const replacements = [
    ["const { startLegacyMcpCleanup } = require('./legacy-mcp-cleanup.cjs');",
      'const startLegacyMcpCleanup = target => { legacyCleanup.push(target); return { done: Promise.resolve(), cancel() {} }; };'],
    ["const { spawn, execFileSync } = require('node:child_process');", 'const spawn = fakeSpawn; const execFileSync = () => { throw new Error("unexpected ownership repair"); };'],
    ["JSON.parse(fs.readFileSync('/data/options.json', 'utf8'))", 'JSON.parse(testOptions)'],
    ["fs.readFileSync('/etc/passwd', 'utf8')", "'maus:x:1000:1000::/data:/bin/sh'"],
    ["  fs.chownSync('/data', Number(uid), Number(gid));", ''],
    ["const statePath = '/data/.openmausbot';", 'const statePath = testRoot + "/state";'],
    ["fs.mkdtempSync('/tmp/omb-edge-')", "fs.mkdtempSync(testRoot + '/edge-')"],
    ['  fs.chownSync(run, Number(uid), Number(gid));', ''],
    ['  process.setgid(Number(gid));', ''], ['  process.setuid(Number(uid));', ''],
    ["  edge.listen(8080, '0.0.0.0');", "  globalThis.testEdge = edge; edge.listen(0, '127.0.0.1');"],
    ["  ingress.listen(8099, '0.0.0.0');", "  globalThis.testIngress = ingress; ingress.listen(0, '127.0.0.1');"],
  ];
  for (const [from, to] of replacements) {
    assert.ok(source.includes(from), `launcher.cjs changed: ${from}`);
    source = source.replace(from, to);
  }
  source = source.replaceAll('172.30.32.2', '127.0.0.2');
  let exited = null;
  const fakeProcess = { env: { PATH: process.env.PATH, ...env }, on() {}, exit(code) { exited = code; }, exitCode: 0 };
  const record = level => (...parts) => logs.push(`${level} ${parts.join(' ')}`);
  const legacyCleanup = [];
  const ctx = { require, process: fakeProcess, URL, setTimeout, fakeSpawn, testRoot: root, testOptions: JSON.stringify(options), legacyCleanup,
    console: { log: record('log'), warn: record('warn'), error: record('error') } };
  vm.runInNewContext(source, ctx);
  assert.equal(exited, null, `launcher exited: ${logs.join(' | ')}`);
  assert.ok(ctx.testEdge && ctx.testIngress, `launcher did not start: ${logs.join(' | ')}`);
  await Promise.all([ctx.testEdge, ctx.testIngress, ...servers].map(s => s.listening ? Promise.resolve() : new Promise(r => s.once('listening', r))));
  const ingress = (route, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', localAddress: '127.0.0.2', port: ctx.testIngress.address().port, path: route, method,
      headers: { host: 'ha.local:8123', 'x-ingress-path': PREFIX, ...headers } }, res => {
      let body = ''; res.on('data', d => body += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
  return {
    appEnv, logs, ingress, legacyCleanup,
    close() {
      for (const s of [ctx.testEdge, ctx.testIngress]) { s.closeAllConnections(); s.close(); }
      for (const s of servers) s.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('options.json {}: the add-on starts, HA Ingress uses the automatic HA address, the pairing page loads', async () => {
  const run = await startLauncher({});
  try {
    assert.equal(run.appEnv.OMB_PUBLIC_URL, '');
    assert.equal(run.appEnv.OMB_OPENAI_COMPAT_MAX_TOKENS, '32000');
    assert.equal(run.appEnv.WOOWTECH_ANDROID_PUSH, '0');
    assert.equal(Object.hasOwn(run.appEnv, 'OMB_SIGNIN_RELAY_URL'), false);
    assert.equal(Object.hasOwn(run.appEnv, 'WOOWTECHBOT_OPTION_NOTICES'), false);
    assert.deepEqual(run.logs.filter(line => line.startsWith('warn') || line.startsWith('error')), []);
    assert.ok(run.logs.includes('log settings: ingress_origin is empty; the HA address is taken from each Ingress request'));

    const api = await run.ingress('/api/check');
    assert.equal(api.status, 200);
    const forwarded = JSON.parse(api.body).headers;
    assert.equal(forwarded['x-forwarded-host'], 'ha.local:8123');
    assert.equal(forwarded['x-forwarded-proto'], 'http');
    const viaHttps = JSON.parse((await run.ingress('/api/check', { origin: 'https://ha.local:8123' })).body).headers;
    assert.equal(viaHttps['x-forwarded-proto'], 'https');
    assert.equal((await run.ingress('/api/check', { origin: 'https://evil.test' })).status, 403);
    assert.equal((await run.ingress('/api/check', { 'x-ingress-path': '/fake' })).status, 403);

    const page = await run.ingress('/');
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-security-policy'], "frame-ancestors 'self'");
    assert.equal(page.headers['x-frame-options'], undefined);

    const portal = await run.ingress('/_woowtechbot/');
    assert.equal(portal.status, 200);
    assert.match(portal.headers['content-security-policy'], /frame-ancestors 'self'$/);
    assert.match(portal.body, /未啟用的選用功能/);
    const status = await run.ingress('/_woowtechbot/api/status', { 'x-woow-action': 'pairing' });
    assert.equal(status.status, 401);
  } finally { run.close(); }
});

test('the shipped defaults start the same way', async () => {
  const manifest = fs.readFileSync(path.join(__dirname, '..', 'config.yaml'), 'utf8');
  const defaults = {};
  for (const line of manifest.slice(manifest.indexOf('\noptions:\n') + 10, manifest.indexOf('\nschema:\n')).split('\n')) {
    const match = /^  ([a-z_]+): (.*)$/.exec(line);
    if (match) defaults[match[1]] = JSON.parse(match[2]);
  }
  const run = await startLauncher(defaults);
  try {
    assert.deepEqual(run.logs.filter(line => line.startsWith('warn') || line.startsWith('error')), []);
    assert.equal((await run.ingress('/api/check')).status, 200);
  } finally { run.close(); }
});

test('switched on but half-filled: the add-on starts, each feature is off with one line, no value is logged', async () => {
  const inherited = JSON.stringify([{ key: 'public_url', feature: '手機可連線的服務網址', reason: 'r', log: 'logged by supervisor.cjs' }]);
  const secrets = ['sk-secret-token', 'not-an-email-secret'];
  const run = await startLauncher({
    public_url: 'https://bot.example.test/path?key=sk-secret-token',
    ingress_origin: 'https://ha.local:8123/',
    first_admin_email: 'not-an-email-secret',
  }, { WOOWTECHBOT_OPTION_NOTICES: inherited });
  try {
    const warned = run.logs.filter(line => line.startsWith('warn'));
    assert.deepEqual(warned.map(line => /^warn settings: ([a-z_]+) is off: /.exec(line)?.[1]).sort(),
      ['first_admin_email', 'ingress_origin']);
    for (const secret of secrets) assert.equal(run.logs.join('\n').includes(secret), false, secret);
    assert.equal(run.appEnv.OMB_PUBLIC_URL, '');
    assert.equal(run.appEnv.WOOWTECH_ANDROID_PUSH, '0');
    assert.equal(Object.hasOwn(run.appEnv, 'WOOWTECHBOT_OPTION_NOTICES'), false);
    // A malformed ingress_origin falls back to the automatic HA address.
    assert.equal((await run.ingress('/api/check')).status, 200);
  } finally { run.close(); }
});

// 0.1.15 removed twelve settings (model gateway, protected Odoo MCP, company sign-in mail, Android Direct push). An
// upgraded installation can still have them in options.json: the launcher starts as with {}, logs nothing about them,
// keeps the 32000 default output limit for direct model connections and turns neither sign-in mail nor Android Direct
// push on, not even from variables already in its own environment.
test('settings removed in 0.1.15 are ignored; direct model connections keep the 32000 output limit', async () => {
  const removed = {
    llm_gw_enabled: true, llm_gw_upstream: 'https://models.example.test/v1', llm_gw_max_tokens: 1234,
    apporo_odoo_mcp_url: 'https://mcp-a.example.test/private_fixture_a/mcp',
    woow_prod_odoo_mcp_url: 'https://mcp-b.example.test/private_fixture_b/mcp',
    signin_relay_url: 'https://relay.example.test/api/woowtechbot/signin-mail',
    signin_relay_token: 'wtbha1.11111111-1111-4111-8111-111111111111.' + 'A'.repeat(43),
    signin_access_client_id: 'fixture.access', signin_access_client_secret: 'fixture-access-secret',
    android_push_enabled: true, android_push_relay_url: 'https://push.example.test/v1/android-push',
    android_push_credential: 'B'.repeat(48),
  };
  const inheritedFeatureEnv = {
    WOOWTECHBOT_MANAGED_MCP_JSON: '[{"name":"x","url":"http://127.0.0.1:8093/mcp","enabled":true}]',
    OMB_SIGNIN_RELAY_URL: 'https://relay-env.example.test/api/woowtechbot/signin-mail', OMB_SIGNIN_RELAY_TOKEN: 'env-token',
    OMB_SIGNIN_ACCESS_CLIENT_ID: 'env.access', OMB_SIGNIN_ACCESS_CLIENT_SECRET: 'env-secret',
    OMB_SIGNIN_SMTP_URL: 'smtp://mail.example.test', OMB_SIGNIN_SMTP_FROM: 'bot@example.test',
    WOOWTECH_ANDROID_PUSH: '1', WOOWTECH_ANDROID_PUSH_RELAY: 'https://push-env.example.test/v1/android-push',
    WOOWTECH_ANDROID_PUSH_CREDENTIAL: 'C'.repeat(48),
  };
  const run = await startLauncher({ ingress_origin: 'https://ha.local:8123', ...removed }, inheritedFeatureEnv);
  try {
    assert.deepEqual(run.logs.filter(line => line.startsWith('warn') || line.startsWith('error')), []);
    assert.equal(run.appEnv.OMB_OPENAI_COMPAT_MAX_TOKENS, '32000');
    assert.equal(run.appEnv.WOOWTECH_ANDROID_PUSH, '0');
    // The clean-up of entries left by the removed Odoo MCP settings runs against the fixed loopback owner API.
    assert.equal(JSON.stringify(run.legacyCleanup), JSON.stringify([{ host: '127.0.0.1', port: 8799 }]));
    for (const name of Object.keys(inheritedFeatureEnv).filter(name => name !== 'WOOWTECH_ANDROID_PUSH')) {
      assert.equal(Object.hasOwn(run.appEnv, name), false, name);
    }
    const passed = JSON.stringify(run.appEnv) + run.logs.join('\n');
    for (const value of Object.values(removed).filter(value => typeof value === 'string')) {
      assert.equal(passed.includes(value), false, value);
    }
    // Email sign-in codes are not offered (no mail service is configured any more): sign in by pairing.
    const email = await run.ingress('/api/auth/email/start', { origin: 'https://ha.local:8123' }, 'POST');
    assert.equal(email.status, 503);
    assert.match(JSON.parse(email.body).error, /一次性配對/);
    assert.equal((await run.ingress('/api/check', { origin: 'https://ha.local:8123' })).status, 200);
  } finally { run.close(); }
});
