'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Observer } = require('./pairing-observer.cjs');
const { createPairingAudit } = require('./pairing-audit.cjs');

function fixture() {
  const state = { at: 1000, audit: createPairingAudit().snapshot(), pairings: [], sessions: [
    { id: 'PRIVATE_OLD_SESSION', createdAt: 100, expiresAt: 999999, scopes: ['client'] },
  ] };
  const observer = new Observer(async () => structuredClone(state));
  const baseline = async () => {
    assert.equal((await observer.handle('arm')).ok, true);
    state.at = 2000;
    state.pairings = [{ id: 'PRIVATE_PAIRING', createdAt: 1500, expiresAt: 90000, scopes: ['admin', 'client'] }];
    assert.equal((await observer.handle('baseline')).ok, true);
    state.at = 3000;
  };
  return { state, observer, baseline };
}

test('cancel jointly requires unchanged collections and zero ingress posts without disclosing IDs', async () => {
  const { state, observer, baseline } = fixture(); await baseline();
  state.sessions[0].expiresAt += 1000;
  const result = await observer.handle('after-cancel');
  assert.equal(result.ok, true);
  assert.equal(result.receivedExchangePosts, 0);
  assert.equal(result.appDynamicEvidenceRequired, true);
  assert.equal(result.pairedPositiveControlRequired, true);
  assert.equal(result.phoneTestProven, false);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
  assert.equal(observer.baseline, null);
});

test('successful confirmation is a positive control with exactly one received post and new session', async () => {
  const { state, observer, baseline } = fixture(); await baseline();
  state.audit.counts.public['/api/auth/pair']++;
  state.pairings = [];
  state.sessions.push({ id: 'PRIVATE_NEW_SESSION', createdAt: 2500, expiresAt: 999999, scopes: ['admin', 'client'] });
  const result = await observer.handle('after-confirm');
  assert.equal(result.ok, true);
  assert.equal(result.receivedExchangePosts, 1);
  assert.equal(result.phoneTestProven, false);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
});

for (const [label, mutate] of [
  ['rejected POST even if all state is unchanged', s => s.audit.counts.public['/api/pair']++],
  ['exchange and revoke hidden between snapshots', s => s.audit.counts.public['/api/auth/pair']++],
  ['same-count session replacement', s => { s.sessions[0].id = 'PRIVATE_REPLACEMENT'; }],
  ['existing session scope change', s => { s.sessions[0].scopes = ['admin']; }],
  ['pending pairing replacement', s => { s.pairings[0].id = 'PRIVATE_REPLACEMENT'; }],
  ['expired invitation', s => { s.at = 90001; }],
  ['server restart', s => { s.audit = createPairingAudit().snapshot(); }],
  ['missing counter', s => { delete s.audit; }],
]) test('cancel rejects ' + label, async () => {
  const { state, observer, baseline } = fixture(); await baseline(); mutate(state);
  const result = await observer.handle('after-cancel');
  assert.equal(result.ok, false);
  assert.equal(result.requiresFreshWindow, true);
  assert.equal(observer.baseline, null);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
});

test('baseline rejects ambiguous invitations, incorrect scopes and any early redemption', async () => {
  for (const mutate of [
    s => s.pairings.push({ ...s.pairings[0], id: 'PRIVATE_OTHER' }),
    s => { s.pairings[0].scopes = ['client']; },
    s => s.audit.counts.public['/api/pair']++,
  ]) {
    const { state, observer } = fixture();
    await observer.handle('arm');
    state.at = 2000;
    state.pairings = [{ id: 'PRIVATE_PAIRING', createdAt: 1500, expiresAt: 90000, scopes: ['admin', 'client'] }];
    mutate(state);
    assert.equal((await observer.handle('baseline')).ok, false);
  }
});

test('confirmation rejects multiple attempts and preserves every prior session', async () => {
  for (const mutate of [
    s => s.audit.counts.public['/api/pair']++,
    s => { s.sessions.shift(); },
    s => { s.sessions[0].scopes = ['admin']; },
    s => { s.sessions[1].createdAt = 1000; },
  ]) {
    const { state, observer, baseline } = fixture(); await baseline();
    state.audit.counts.public['/api/pair']++;
    state.pairings = [];
    state.sessions.push({ id: 'PRIVATE_NEW', createdAt: 2500, expiresAt: 999999, scopes: ['admin', 'client'] });
    mutate(state);
    assert.equal((await observer.handle('after-confirm')).ok, false);
  }
});

test('transport failures and invalid commands do not leak contents or keep a baseline', async () => {
  const { observer, baseline } = fixture(); await baseline();
  observer.sample = async () => { throw Error('PRIVATE_RESPONSE'); };
  const result = await observer.handle('after-cancel');
  assert.equal(result.reason, 'observation_unavailable');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/);
  assert.equal(observer.baseline, null);
  assert.equal((await observer.handle('PRIVATE_INPUT')).reason, 'unknown_command');
});
