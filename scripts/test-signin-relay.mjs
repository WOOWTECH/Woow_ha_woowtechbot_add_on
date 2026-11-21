import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const source = process.env.OMB_RELAY_SOURCE;
assert(source, 'OMB_RELAY_SOURCE must name the prepared OSS tree');
const { createSignInRelay, signInRelayUrl } = await import(pathToFileURL(path.resolve(source, 'server/sign-in-relay.ts')));
test('external plaintext and credential-bearing relay URLs are refused', () => {
  for (const url of ['http://example.invalid/send', 'https://user:secret@example.invalid/send', 'file:///tmp/mail']) assert.throws(() => signInRelayUrl(url));
  assert.equal(signInRelayUrl('https://example.invalid/send').protocol, 'https:');
});
test('missing token fails before a network call', async () => {
  let called = false;
  const relay = createSignInRelay({ url: 'https://example.invalid/send', fetchImpl: async () => { called = true; } });
  await assert.rejects(relay.send('fixture@example.invalid'));
  assert.equal(called, false);
});
test('Cloudflare Access headers stay separate from the Odoo bearer and accept non-hex secrets', async () => {
  let headers;
  const relay = createSignInRelay({
    url: 'https://example.invalid/send', token: 'odoo-relay-token',
    accessClientId: '0123456789abcdef.access',
    accessClientSecret: 'v2_CF-service-token.secret_with-mixed-format~2026',
    fetchImpl: async (_url, init) => { headers = new Headers(init.headers); return new Response('{}'); },
  });
  assert.equal(await relay.send('fixture@example.invalid'), 'sent');
  assert.equal(headers.get('authorization'), 'Bearer odoo-relay-token');
  assert.equal(headers.get('cf-access-client-id'), '0123456789abcdef.access');
  assert.equal(headers.get('cf-access-client-secret'), 'v2_CF-service-token.secret_with-mixed-format~2026');
});
test('an incomplete or unsafe Cloudflare Access pair fails before a network call', async () => {
  let calls = 0;
  const base = { url: 'https://example.invalid/send', token: 'odoo-relay-token', fetchImpl: async () => { calls++; return new Response('{}'); } };
  for (const options of [
    { ...base, accessClientId: 'id-only' },
    { ...base, accessClientSecret: 'secret-only' },
    { ...base, accessClientId: 'id\r\nX-Evil: yes', accessClientSecret: 'safe' },
    { ...base, accessClientId: 'safe', accessClientSecret: 'secret\nX-Evil: yes' },
    { ...base, accessClientId: '\rid', accessClientSecret: 'safe' },
    { ...base, accessClientId: 'safe', accessClientSecret: 'secret\n' },
    { ...base, accessClientId: 'i'.repeat(513), accessClientSecret: 'safe' },
    { ...base, accessClientId: 'safe', accessClientSecret: 's'.repeat(2049) },
  ]) await assert.rejects(createSignInRelay(options).send('fixture@example.invalid'));
  assert.equal(calls, 0);
});
test('actual HTTP relay validates bearer/body, throttles resends and consumes codes once', async () => {
  let body, calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer synthetic-test-token');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks); assert.equal(Number(req.headers['content-length']), bytes.length);
    body = JSON.parse(bytes); calls++; res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const relay = createSignInRelay({ url: `http://127.0.0.1:${server.address().port}/send`, token: 'synthetic-test-token',
      accessClientId: 'redirect-test.access', accessClientSecret: 'redirect-test-secret' });
    const email = 'fixture@example.invalid';
    assert.equal(await relay.send(email), 'sent'); assert.match(body.code, /^\d{8}$/);
    assert.equal(await relay.send(email), 'tooSoon'); assert.equal(calls, 1);
    assert.equal(relay.check(email, body.code), 'ok'); assert.equal(relay.check(email, body.code), 'wrong');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('real redirects never receive the bearer or Cloudflare Access credentials', async () => {
  let targetRequests = 0;
  const server = createServer((req, res) => {
    if (req.url === '/target') { targetRequests++; res.end('{}'); }
    else { res.writeHead(307, { location: '/target' }); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const relay = createSignInRelay({ url: `http://127.0.0.1:${server.address().port}/send`, token: 'synthetic-test-token',
      accessClientId: 'redirect-test.access', accessClientSecret: 'redirect-test-secret' });
    await assert.rejects(relay.send('fixture@example.invalid'));
    assert.equal(targetRequests, 0);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
