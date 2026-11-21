'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

test('Supervisor starts loopback hosting and the optional model gateway before the app with one in-memory token', () => {
  const spawns = [], requests = [], ownership = [];
  const fakeFs = { readFileSync(file) {
    if (file === '/data/options.json') return JSON.stringify({ public_url: 'https://bot.example.test',
      llm_gw_enabled: true, llm_gw_upstream: 'https://models.example.test/v1', llm_gw_max_tokens: 32000 });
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
  const fakeProcess = { env: { FIXTURE: '1' }, on() {}, exit() { throw new Error('unexpected process.exit'); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'supervisor.cjs'), 'utf8'), {
    require: fakeRequire, process: fakeProcess, console, setTimeout, clearTimeout,
  });
  assert.deepEqual(spawns.map(call => call.args[0]), [
    '/opt/omb-addon/hosting-relay.mjs', '/opt/omb-addon/llm-gw.mjs', '/opt/omb-addon/launcher.cjs',
  ]);
  assert.deepEqual(ownership, [
    { kind: 'root', path: '/data', uid: 1001, gid: 1001 },
    { kind: 'tree', command: '/usr/bin/chown', args: ['-Rh', '1001:1001', '--', '/data/.woowtechbot-hosting'] },
  ]);
  assert.equal(spawns[0].options.uid, 1001);
  assert.equal(spawns[0].options.gid, 1001);
  assert.equal(spawns[0].options.env.WOOWTECHBOT_HOSTING_PUBLIC_URL, 'https://bot.example.test');
  assert.match(spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN, /^[0-9a-f]{64}$/);
  assert.equal(spawns[1].options.env.UPSTREAM_BASE, 'https://models.example.test/v1');
  assert.equal(spawns[2].options.env.OMB_CLOUD_HOSTING_URL, 'http://127.0.0.1:8788/api/cloud/services/hosting/v1');
  assert.equal(spawns[2].options.env.OMB_CLOUD_HOSTING_TOKEN, spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN);
  assert.equal(spawns[2].options.env.WOOWTECHBOT_HOSTING_INTERNAL_URL, 'http://127.0.0.1:8788');
  assert.equal(requests[0].host, '127.0.0.1');
  assert.equal(requests[0].port, 8788);
  assert.equal(requests[0].path, '/api/cloud/services/hosting/v1/apps');
  assert.equal(requests[0].headers.authorization, `Bearer ${spawns[0].options.env.WOOWTECHBOT_HOSTING_TOKEN}`);
  assert.equal(requests[1], 'http://127.0.0.1:8092/healthz');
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
