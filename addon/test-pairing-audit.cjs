'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createPairingAudit, createAuditServer, readSnapshot, compareSnapshots } = require('./pairing-audit.cjs');

test('counts both redemption paths, retries and both edges without reading credentials', () => {
  const audit = createPairingAudit(), before = audit.snapshot();
  for (const entry of ['public', 'ingress']) for (const url of ['/api/auth/pair', '/api/pair']) {
    const req = { method: 'POST', url: url + '?code=never-retain',
      get headers() { throw Error('credentials must not be read'); },
      get body() { throw Error('body must not be read'); } };
    audit.observe(req, entry); audit.observe(req, entry);
  }
  const after = audit.snapshot(), delta = compareSnapshots(before, after);
  assert.equal(delta.receivedExchangePosts, 8);
  assert.equal(delta.byEntry.ingress['/api/auth/pair'], 2);
  assert.equal(delta.provesAppDidNotSend, false);
  assert.doesNotMatch(JSON.stringify(after), /never-retain|code=|headers|body/);
});

test('reads, pairing creation and unrelated or malformed routes do not count', () => {
  const audit = createPairingAudit(), before = audit.snapshot();
  for (const [method, url] of [['GET','/api/auth/pair'], ['HEAD','/api/pair'],
    ['POST','/api/auth/pairing'], ['POST','/api/auth/pair/'], ['POST','/api/pair-similar'],
    ['POST','http://[invalid'], ['POST','/api/%70air']]) audit.observe({ method, url }, 'public');
  audit.observe({ method: 'POST', url: '/api/pair' }, '__proto__');
  assert.equal(compareSnapshots(before, audit.snapshot()).receivedExchangePosts, 0);
});

test('normalizes URL paths exactly as the server and handles absolute request targets', () => {
  const audit = createPairingAudit(), before = audit.snapshot();
  audit.observe({ method: 'POST', url: '/ignored/../api/auth/pair?secret=discard' }, 'public');
  audit.observe({ method: 'POST', url: 'http://example.invalid/api/pair' }, 'ingress');
  assert.equal(compareSnapshots(before, audit.snapshot()).receivedExchangePosts, 2);
});

test('snapshots cannot mutate counters and restart cannot establish zero posts', () => {
  const audit = createPairingAudit(), before = audit.snapshot();
  before.counts.public['/api/pair'] = 99;
  assert.equal(audit.snapshot().counts.public['/api/pair'], 0);
  assert.throws(() => compareSnapshots(audit.snapshot(), createPairingAudit().snapshot()), /interrupted/);
});

test('rejects counter regression, overflow, malformed snapshots and reversed clocks', () => {
  const audit = createPairingAudit(), before = audit.snapshot();
  for (const mutate of [
    after => { after.counts.public['/api/pair'] = -1; },
    after => { after.counts.public['/api/pair'] = 0.5; },
    after => { after.counts.public['/api/pair'] = Number.MAX_SAFE_INTEGER + 1; },
    after => { after.overflow = true; },
    after => { after.observedAt = before.observedAt - 1; },
  ]) {
    const after = structuredClone(before); mutate(after);
    assert.throws(() => compareSnapshots(before, after));
  }
  audit.observe({ method: 'POST', url: '/api/pair' }, 'public');
  assert.throws(() => compareSnapshots(audit.snapshot(), before));
});

test('private socket exposes read-only snapshots and never accepts a reset', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-audit-'));
  const socketPath = path.join(dir, 'audit.sock');
  const audit = createPairingAudit(), server = createAuditServer(audit);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
  fs.chmodSync(socketPath, 0o600);
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true }); });
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
  const before = await readSnapshot(socketPath);
  audit.observe({ method: 'POST', url: '/api/auth/pair' }, 'public');
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method: 'POST', path: '/reset', agent: false }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    }); req.on('error', reject); req.end();
  });
  assert.equal(status, 404);
  assert.equal(compareSnapshots(before, await readSnapshot(socketPath)).receivedExchangePosts, 1);
});

test('unavailable observation fails rather than returning a zero snapshot', async () => {
  await assert.rejects(readSnapshot('/tmp/nonexistent-pair-audit-fixture.sock'));
});
