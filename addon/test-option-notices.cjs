'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decodeNotices, encodeNotices, logLine, mergeNotices, notice, publicNotices } = require('./option-notices.cjs');

test('notices round-trip through the environment, first one per key wins, the page gets feature and reason only', () => {
  const a = notice('published_url', '發布網站的獨立網址', '缺少 HTTPS 的手機可連線的服務網址', 'published_url needs an https public_url');
  const b = notice('published_url', '發布網站的獨立網址', 'later', 'later');
  const c = notice('public_url', '手機可連線的服務網址', '格式不對', 'public_url must be an http(s) origin');
  assert.deepEqual(mergeNotices([a], [b, c]), [a, c]);
  assert.deepEqual(decodeNotices(encodeNotices([a, c])), [a, c]);
  assert.deepEqual(publicNotices([a]), [{ feature: '發布網站的獨立網址', reason: '缺少 HTTPS 的手機可連線的服務網址' }]);
  assert.equal(logLine(a), 'settings: published_url is off: published_url needs an https public_url');
});

test('malformed notice lists are dropped instead of stopping the add-on', () => {
  for (const raw of [undefined, '', '{', '{}', '[1]', JSON.stringify([{ key: 'BAD KEY', feature: 'x', reason: 'y', log: 'z' }]),
    JSON.stringify([{ key: 'ok', feature: 'x', reason: 'line\nbreak', log: 'z' }])]) assert.deepEqual(decodeNotices(raw), []);
  assert.throws(() => notice('ok', '', 'reason', 'log'));
});
