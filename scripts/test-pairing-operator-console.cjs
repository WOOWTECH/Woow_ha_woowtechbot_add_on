'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createConsole } = require('./pairing-operator-console.cjs');
const { action } = require('./pairing-operator-action.cjs');
const { Observer } = require('../addon/pairing-observer.cjs');
const { createPairingAudit } = require('../addon/pairing-audit.cjs');

async function fixture(t, extra = {}) {
  const calls = [];
  const app = createConsole({ invoke: async data => { calls.push(data); return {
    state: { pendingId: 'PRIVATE_ID' }, evidence: { ok: true, phoneTestProven: false },
    ...(data.command.startsWith('start') ? { display: { code: 'DISPLAY_ONLY', qrSvg: '<svg/>', expiresAt: Date.now() + 60000 } } : {}),
  }; }, ...extra });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const port = app.server.address().port, origin = 'http://127.0.0.1:' + port;
  const request = (method, route, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: route,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers } }, res => {
      let text = ''; res.on('data', chunk => { text += chunk; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  return { app, request, calls };
}

test('opening display/status never arms or mints; commands require readiness', async t => {
  const { request, calls } = await fixture(t);
  for (const route of ['/', '/console.js', '/status']) {
    const result = await request('GET', route);
    assert.equal(result.status, 200); assert.equal(result.headers['cache-control'], 'no-store');
    assert.doesNotMatch(result.text, /PRIVATE_ID|DISPLAY_ONLY/);
  }
  assert.equal((await request('POST', '/action', { command: 'start-cancel' })).status, 423);
  assert.equal(calls.length, 0);
});

test('rejects DNS rebinding, cross origin, queries and form posts before transport', async t => {
  const { app, request, calls } = await fixture(t); app.setReady(true);
  for (const headers of [{ Host: 'evil.example' }, { Origin: 'https://evil.example' },
    { Origin: '' }, { 'Content-Type': 'text/plain' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await request('POST', '/action', { command: 'start-cancel' }, headers)).status, 403);
  }
  assert.equal((await request('POST', '/action?code=NEVER_LOG', { command: 'start-cancel' })).status, 404);
  assert.equal(calls.length, 0);
});

test('display is only in explicit action response; identities stay in IPC state', async t => {
  const { app, request, calls } = await fixture(t); app.setReady(true);
  const start = await request('POST', '/action', { command: 'start-cancel' });
  assert.equal(start.status, 200); assert.match(start.text, /DISPLAY_ONLY/); assert.doesNotMatch(start.text, /PRIVATE_ID|"state"/);
  assert.doesNotMatch((await request('GET', '/status')).text, /DISPLAY_ONLY|PRIVATE_ID/);
  const check = await request('POST', '/action', { command: 'check-cancel' });
  assert.doesNotMatch(check.text, /DISPLAY_ONLY|PRIVATE_ID/);
  assert.equal(calls[1].state.pendingId, 'PRIVATE_ID');
});

test('transport errors fail closed without leaking exceptions or allowing more invitations', async t => {
  const { app, request } = await fixture(t, { invoke: async () => { throw Error('SECRET_TOKEN'); } }); app.setReady(true);
  const result = await request('POST', '/action', { command: 'start-cancel' });
  assert.equal(result.status, 502); assert.doesNotMatch(result.text, /SECRET_TOKEN/);
  assert.equal((await request('POST', '/action', { command: 'start-cancel' })).status, 423);
});

test('expired windows reject starts and enforce at most thirty minutes', async t => {
  let now = 1000;
  const { app, request, calls } = await fixture(t, { now: () => now, lifetimeMs: 100 }); app.setReady(true); now = 1100;
  assert.equal((await request('POST', '/action', { command: 'start-confirm' })).status, 423);
  assert.equal(calls.length, 0);
  assert.throws(() => createConsole({ lifetimeMs: 1800001 }), /invalid_lifetime/);
});

test('serializes overlapping requests, including their asynchronous body reads', async t => {
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const { app, request } = await fixture(t, { invoke: async () => { await blocked; return { evidence: { ok: true } }; } }); app.setReady(true);
  const first = request('POST', '/action', { command: 'start-cancel' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await request('POST', '/action', { command: 'start-confirm' })).status, 409);
  unblock(); assert.equal((await first).status, 200);
});

test('operator runtime uses full observer: fresh cancel, new confirmation and no identities in public result', async () => {
  const audit = createPairingAudit();
  let clock = Date.now(), index = 0;
  const rows = { sessions: [], pairings: [] };
  const deps = { Observer, sample: async () => ({ ...structuredClone(rows), at: clock++, audit: audit.snapshot() }),
    origin: 'https://fixture.invalid', qrSvg: text => '<svg>' + text + '</svg>',
    request: async (method, route) => {
      if (method === 'DELETE') { rows.pairings = rows.pairings.filter(x => !route.endsWith(x.id)); return {}; }
      const item = { id: 'PRIVATE_' + ++index, code: 'DISPLAY_' + index, scopes: ['admin', 'client'], createdAt: clock++, expiresAt: clock + 300000 };
      const { code, ...row } = item; rows.pairings.push(row); return item;
    } };
  let result = await action({ command: 'probe' }, deps);
  assert.equal(rows.pairings.length, 0);
  result = await action({ command: 'start-cancel' }, deps);
  assert.equal(result.evidence.ok, true); assert.equal(result.display.code, 'DISPLAY_1');
  assert.match(result.display.qrSvg, /https:\/\/fixture.invalid\/pair#code=DISPLAY_1/);
  const repeat = await action({ command: 'start-confirm', state: result.state }, deps);
  assert.equal(repeat.evidence.ok, false); assert.equal(index, 1);
  result = await action({ command: 'check-cancel', state: result.state }, deps);
  assert.equal(result.evidence.receivedExchangePosts, 0);
  result = await action({ command: 'start-confirm', state: result.state }, deps);
  assert.equal(result.display.code, 'DISPLAY_2'); assert.equal(rows.pairings.length, 1);
  rows.pairings = [];
  rows.sessions.push({ id: 'PRIVATE_NEW_SESSION', scopes: ['admin', 'client'], createdAt: clock, expiresAt: clock + 300000 });
  // The audit API counts actual method/path; model a client confirmation here.
  audit.observe({ method: 'POST', url: '/api/auth/pair' }, 'public');
  result = await action({ command: 'check-confirm', state: result.state }, deps);
  assert.equal(result.evidence.ok, true); assert.equal(result.evidence.receivedExchangePosts, 1);
  assert.equal(result.evidence.phoneTestProven, false);
  assert.doesNotMatch(JSON.stringify(result.evidence), /PRIVATE_|DISPLAY_/);
});
