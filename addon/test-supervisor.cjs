'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
// Every setting 0.1.15 removed, with made-up values: an upgraded installation can still have them in options.json.
const REMOVED_OPTIONS = Object.freeze({
  llm_gw_enabled: true, llm_gw_upstream: 'https://models.example.test/v1', llm_gw_max_tokens: 1234,
  apporo_odoo_mcp_url: 'https://mcp-a.example.test/private_fixture_a/mcp',
  woow_prod_odoo_mcp_url: 'https://mcp-b.example.test/private_fixture_b/mcp',
  signin_relay_url: 'https://relay.example.test/api/woowtechbot/signin-mail', signin_relay_token: 'fixture-relay-token',
  signin_access_client_id: 'fixture.access', signin_access_client_secret: 'fixture-access-secret',
  android_push_enabled: true, android_push_relay_url: 'https://push.example.test/v1/android-push',
  android_push_credential: 'fixture-push-credential',
});

test('Supervisor starts loopback hosting before the app with one in-memory token, and nothing for the removed settings', () => {
  const spawns = [], requests = [], ownership = [];
  const fakeFs = { readFileSync(file) {
    if (file === '/data/options.json') return JSON.stringify({ public_url: 'https://bot.example.test', ...REMOVED_OPTIONS });
    if (file === '/etc/passwd') return 'maus:x:1001:1001::/data:/bin/bash\n';
    throw new Error(`unexpected file ${file}`);
  },
  chownSync(path, uid, gid) { ownership.push({ kind: 'root', path, uid, gid }); },
  existsSync(path) { assert.equal(path, '/data/.woowtechbot-hosting'); return true; },
  lstatSync(path) { assert.equal(path, '/data/.woowtechbot-hosting'); return { isSymbolicLink: () => false, isDirectory: () => true }; } };
  const fakeSpawn = (command, args, options) => {
    const child = new EventEmitter();
    child.exitCode = null; child.signalCode = null; child.kill = () => {};
    spawns.push({ command, args, options, child });
    return child;
  };
  const fakeHttp = { get(request, callback) {
    requests.push(request);
    callback({ statusCode: 200, resume() {} });
    return { on() { return this; }, setTimeout() { return this; }, destroy() {} };
  } };
  const realRequire = require;
  const fakeRequire = id => {
    if (id === 'node:fs') return fakeFs;
    if (id === 'node:http') return fakeHttp;
    if (id === 'node:child_process') return { spawn: fakeSpawn, execFileSync(command, args) { ownership.push({ kind: 'tree', command, args: Array.from(args) }); } };
    if (id === './hosting-settings.cjs') return realRequire('./hosting-settings.cjs');
    return realRequire(id);
  };
  const fakeProcess = { execPath: '/usr/local/bin/node', env: { FIXTURE: '1' }, on() {}, exit() { throw new Error('unexpected process.exit'); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'supervisor.cjs'), 'utf8'), {
    require: fakeRequire, process: fakeProcess, console, setTimeout, clearTimeout,
  });
  assert.deepEqual(spawns.map(call => call.args[0]), ['/opt/omb-addon/hosting-relay.mjs', '/opt/omb-addon/launcher.cjs']);
  assert.deepEqual(ownership, [
    { kind: 'root', path: '/data', uid: 1001, gid: 1001 },
    { kind: 'tree', command: '/usr/bin/chown', args: ['-Rh', '1001:1001', '--', '/data/.woowtechbot-hosting'] },
  ]);
  assert.equal(spawns[0].options.uid, 1001);
  assert.equal(spawns[0].options.gid, 1001);
  assert.equal(spawns[0].options.env.WOOWTECHBOT_HOSTING_PUBLIC_URL, 'https://bot.example.test');
  assert.match(spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN, /^[0-9a-f]{64}$/);
  assert.equal(spawns[1].options.env.OMB_CLOUD_HOSTING_URL, 'http://127.0.0.1:8788/api/cloud/services/hosting/v1');
  assert.equal(spawns[1].options.env.OMB_CLOUD_HOSTING_TOKEN, spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN);
  assert.equal(spawns[1].options.env.WOOWTECHBOT_HOSTING_INTERNAL_URL, 'http://127.0.0.1:8788');
  assert.equal(Object.hasOwn(spawns[1].options.env, 'WOOWTECHBOT_MANAGED_MCP_JSON'), false);
  assert.deepEqual(JSON.parse(spawns[1].options.env.WOOWTECHBOT_OPTION_NOTICES), []);
  assert.equal(requests[0].host, '127.0.0.1');
  assert.equal(requests[0].port, 8788);
  assert.equal(requests[0].path, '/api/cloud/services/hosting/v1/apps');
  assert.equal(requests[0].headers.authorization, `Bearer ${spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN}`);
  assert.equal(requests.length, 1);
});

test('Supervisor refuses a hosting data symlink before dropping privileges', () => {
  const fakeRequire = id => {
    if (id === 'node:fs') return {
      readFileSync(file) {
        if (file === '/data/options.json') return JSON.stringify({ public_url: 'https://bot.example.test' });
        if (file === '/etc/passwd') return 'maus:x:1001:1001::/data:/bin/bash\n';
        throw new Error(`unexpected file ${file}`);
      },
      chownSync() {}, existsSync: () => true,
      lstatSync: () => ({ isSymbolicLink: () => true, isDirectory: () => false }),
    };
    if (id === 'node:child_process') return { spawn() { throw new Error('must not spawn'); }, execFileSync() { throw new Error('must not chown'); } };
    if (id === './hosting-settings.cjs') return require('./hosting-settings.cjs');
    return require(id);
  };
  assert.throws(() => vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'supervisor.cjs'), 'utf8'), {
    require: fakeRequire, process: { env: {}, on() {}, exit() {} }, console, setTimeout, clearTimeout,
  }), /invalid woowtechbot hosting data directory/);
});

test('Supervisor hands server_name, turns_max_running and timezone to the launcher (settings parity)', () => {
  const run = (options, env) => {
    const spawns = [], warnings = [];
    const fakeFs = { readFileSync(file) {
      if (file === '/data/options.json') return JSON.stringify(options);
      if (file === '/etc/passwd') return 'maus:x:1001:1001::/data:/bin/bash\n';
      throw new Error(`unexpected file ${file}`);
    }, chownSync() {}, existsSync: () => false };
    const fakeSpawn = (command, args, spawnOptions) => {
      const child = new EventEmitter();
      child.exitCode = null; child.signalCode = null; child.kill = () => {};
      spawns.push({ args, env: spawnOptions.env });
      return child;
    };
    const fakeRequire = id => {
      if (id === 'node:fs') return fakeFs;
      if (id === 'node:child_process') return { spawn: fakeSpawn, execFileSync() { throw new Error('unexpected chown'); } };
      return require(id);
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'supervisor.cjs'), 'utf8'), {
      require: fakeRequire, process: { execPath: '/usr/local/bin/node', env, on() {}, exit() {} },
      console: { ...console, warn: message => warnings.push(message) }, setTimeout, clearTimeout,
    });
    assert.deepEqual(spawns.map(call => call.args[0]), ['/opt/omb-addon/launcher.cjs']);
    return { env: spawns[0].env, warnings };
  };
  const set = run({ server_name: 'Office bot', turns_max_running: 4, timezone: 'Asia/Taipei' },
    { TZ: 'Europe/London', SUPERVISOR_TOKEN: 'fixture' });
  assert.equal(set.env.OMB_SERVER_NAME, 'Office bot');
  assert.equal(set.env.OMB_TURNS_MAX_RUNNING, '4');
  assert.equal(set.env.TZ, 'Asia/Taipei');
  assert.equal(Object.hasOwn(set.env, 'SUPERVISOR_TOKEN'), false);
  assert.deepEqual(set.warnings, []);
  const unset = run({ server_name: '', timezone: '' }, { TZ: 'Europe/London' });
  assert.equal(Object.hasOwn(unset.env, 'OMB_SERVER_NAME'), false);
  assert.equal(Object.hasOwn(unset.env, 'OMB_TURNS_MAX_RUNNING'), false);
  assert.equal(unset.env.TZ, 'Europe/London');
  const edition = run({ server_name: 'option-name', timezone: 'Mars/Base' }, { OMB_SERVER_NAME: 'podman-name', TZ: 'UTC' });
  assert.equal(edition.env.OMB_SERVER_NAME, 'podman-name');
  assert.equal(edition.env.TZ, 'UTC');
  assert.equal(edition.warnings.length, 1);
  assert.match(edition.warnings[0], /^settings: timezone "Mars\/Base"/);
});

// 0.1.9: every option is optional. Start with options.json {} or with half-filled features and
// check that the add-on still reaches the launcher, with the features off and their notices passed on.
function startSupervisor(options, env = {}) {
  const spawns = [], warnings = [], requests = [];
  const fakeFs = { readFileSync(file) {
    if (file === '/data/options.json') return JSON.stringify(options);
    if (file === '/etc/passwd') return 'maus:x:1001:1001::/data:/bin/bash\n';
    throw new Error(`unexpected file ${file}`);
  }, chownSync() {}, existsSync: () => false };
  const fakeSpawn = (command, args, spawnOptions) => {
    const child = new EventEmitter();
    child.exitCode = null; child.signalCode = null; child.kill = () => {};
    spawns.push({ args, env: spawnOptions.env });
    return child;
  };
  const fakeHttp = { get(request, callback) {
    requests.push(request);
    callback({ statusCode: 200, resume() {} });
    return { on() { return this; }, setTimeout() { return this; }, destroy() {} };
  } };
  const fakeRequire = id => {
    if (id === 'node:fs') return fakeFs;
    if (id === 'node:http') return fakeHttp;
    if (id === 'node:child_process') return { spawn: fakeSpawn, execFileSync() { throw new Error('unexpected chown'); } };
    return require(id);
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'supervisor.cjs'), 'utf8'), {
    require: fakeRequire, process: { execPath: '/usr/local/bin/node', env, on() {}, exit() { throw new Error('unexpected process.exit'); } },
    console: { ...console, warn: message => warnings.push(message) }, setTimeout, clearTimeout,
  });
  const launcher = spawns.find(call => call.args[0] === '/opt/omb-addon/launcher.cjs');
  return { spawns: spawns.map(call => call.args[0]), launcher, warnings, notices: JSON.parse(launcher.env.WOOWTECHBOT_OPTION_NOTICES) };
}

test('options.json {} and the shipped defaults both reach the launcher with nothing turned on', () => {
  const manifest = fs.readFileSync(path.join(__dirname, '..', 'config.yaml'), 'utf8');
  const defaults = {};
  for (const line of manifest.slice(manifest.indexOf('\noptions:\n') + 10, manifest.indexOf('\nschema:\n')).split('\n')) {
    const match = /^  ([a-z_]+): (.*)$/.exec(line);
    if (match) defaults[match[1]] = JSON.parse(match[2]);
  }
  assert.equal(defaults.ingress_origin, '');
  for (const options of [{}, defaults]) {
    const run = startSupervisor(options);
    assert.deepEqual(run.spawns, ['/opt/omb-addon/launcher.cjs']);
    assert.deepEqual(run.notices, []);
    assert.deepEqual(run.warnings, []);
    assert.equal(Object.hasOwn(run.launcher.env, 'OMB_CLOUD_HOSTING_TOKEN'), false);
  }
});

test('half-filled features stay off with one log line each; the add-on still starts and no value is logged', () => {
  const run = startSupervisor({
    public_url: 'https://bot.example.test/path?key=sk-secret',
    published_url: 'https://apps.published.test',
  });
  assert.deepEqual(run.spawns, ['/opt/omb-addon/launcher.cjs']);
  assert.deepEqual(run.notices.map(item => item.key).sort(), ['public_url', 'published_url'].sort());
  assert.equal(run.warnings.length, 2);
  for (const line of run.warnings) assert.match(line, /^settings: [a-z_]+ is off: /);
  const shown = JSON.stringify([run.warnings, run.notices]);
  for (const secret of ['sk-secret']) assert.equal(shown.includes(secret), false, secret);
});

// 0.1.15 removed twelve settings. An installation upgraded from an older version (or a Supervisor that still hands
// them over) starts exactly as with options.json {}: no gateway, no notice, no log line, no value anywhere.
test('settings removed in 0.1.15 are ignored: nothing extra starts, nothing is logged or passed on', () => {
  const run = startSupervisor({ ...REMOVED_OPTIONS });
  assert.deepEqual(run.spawns, ['/opt/omb-addon/launcher.cjs']);
  assert.deepEqual(run.notices, []);
  assert.deepEqual(run.warnings, []);
  const passed = JSON.stringify(run.launcher.env);
  for (const value of Object.values(REMOVED_OPTIONS).filter(value => typeof value === 'string')) {
    assert.equal(passed.includes(value), false, value);
  }
  assert.equal(Object.hasOwn(run.launcher.env, 'WOOWTECHBOT_MANAGED_MCP_JSON'), false);
});
