'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanupTestBot } = require('./test-installed-engine-application.cjs');
const name = 'HA credential recovery aaaa1111-bbbb-2222-cccc-333333333333';

function fixture(bots, detailOverride) {
  let current = structuredClone(bots);
  const deleted = [];
  return { deleted, async api(method, path) {
    if (method === 'GET' && path === '/api/bots?messages=0') return { bots: structuredClone(current) };
    const id = decodeURIComponent(path.split('/')[3].split('?')[0]);
    if (method === 'GET') return { bot: detailOverride ?? current.find(bot => bot.id === id) };
    assert.equal(method, 'DELETE');
    deleted.push(id); current = current.filter(bot => bot.id !== id);
    return {};
  } };
}
const original = { id: 'original', name: 'Existing user bot' };
const temporary = { id: 'temporary', name };

test('synthetic: lost POST response recovers only the unique new test name', async () => {
  const f = fixture([original, temporary]);
  assert.equal(await cleanupTestBot(f.api, { name, originalIds: ['original'] }), true);
  assert.deepEqual(f.deleted, ['temporary']);
});
test('synthetic: normal cleanup rechecks identity before deleting', async () => {
  const f = fixture([original, temporary]);
  assert.equal(await cleanupTestBot(f.api, { id: 'temporary', name, originalIds: ['original'] }), true);
  assert.deepEqual(f.deleted, ['temporary']);
});
test('synthetic: known original ID can never be selected', async () => {
  const f = fixture([original, temporary]);
  await assert.rejects(cleanupTestBot(f.api, { id: 'original', name, originalIds: ['original'] }));
  assert.deepEqual(f.deleted, []);
});
test('synthetic: original bot with the same name is never deleted', async () => {
  const f = fixture([{ ...original, name }]);
  await assert.rejects(cleanupTestBot(f.api, { name, originalIds: ['original'] }));
  assert.deepEqual(f.deleted, []);
});
test('synthetic: changed name between listing and lookup prevents deletion', async () => {
  const f = fixture([original, temporary], { ...temporary, name: 'User renamed bot' });
  await assert.rejects(cleanupTestBot(f.api, { id: 'temporary', name, originalIds: ['original'] }));
  assert.deepEqual(f.deleted, []);
});
test('synthetic: ambiguous recovered names require manual cleanup', async () => {
  const f = fixture([original, temporary, { id: 'second', name }]);
  await assert.rejects(cleanupTestBot(f.api, { name, originalIds: ['original'] }));
  assert.deepEqual(f.deleted, []);
});
test('synthetic: failed creation with no committed bot leaves existing IDs intact', async () => {
  const f = fixture([original]);
  assert.equal(await cleanupTestBot(f.api, { name, originalIds: ['original'] }), true);
  assert.deepEqual(f.deleted, []);
});
test('synthetic: concurrent unrelated additions cannot be called an exact match', async () => {
  const f = fixture([original, temporary, { id: 'concurrent', name: 'Another user bot' }]);
  await assert.rejects(cleanupTestBot(f.api, { id: 'temporary', name, originalIds: ['original'] }));
  assert.deepEqual(f.deleted, ['temporary']);
});
