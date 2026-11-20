const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mailSettings } = require('./mail-settings.cjs');
const url = 'https://mail.example.invalid/api/woowtechbot/signin-mail';
const token = 'wtb1.11111111-1111-4111-8111-111111111111.' + 'A'.repeat(43);
const haToken = 'wtbha1.22222222-2222-4222-8222-222222222222.' + 'A'.repeat(43);
test('unset relay preserves pairing-only operation', () => {
  assert.equal(mailSettings({}).enabled, false);
});
test('configured relay overrides SMTP without accepting sender or arbitrary message fields', () => {
  const result = mailSettings({ signin_relay_url: url, signin_relay_token: token }, { OMB_SIGNIN_SMTP_URL: 'smtp://fixture.invalid' });
  assert.equal(result.enabled, true);
  assert.equal(result.env.OMB_SIGNIN_RELAY_URL, url);
  assert.equal(result.env.OMB_SIGNIN_RELAY_TOKEN, token);
  assert.equal(result.env.OMB_SIGNIN_SMTP_URL, '');
});
test('HA-specific relay token is accepted and passed through unchanged', () => {
  const result = mailSettings({ signin_relay_url: url, signin_relay_token: haToken });
  assert.equal(result.enabled, true);
  assert.equal(result.env.OMB_SIGNIN_RELAY_TOKEN, haToken);
});
for (const bad of ['http://mail.example.invalid/api/woowtechbot/signin-mail', url+'?token=private', url+'#private', 'https://user:private@mail.example.invalid/api/woowtechbot/signin-mail', url+'/', 'not a URL']) {
  test('reject unsafe/mismatched relay endpoint: ' + bad.split(':')[0], () => {
    assert.throws(() => mailSettings({ signin_relay_url: bad, signin_relay_token: token }), error => !error.message.includes(bad) && !error.message.includes(token));
  });
}
test('partial settings fail without including the supplied secret', () => {
  for (const opts of [{ signin_relay_url: url }, { signin_relay_token: token }, { signin_relay_url: url, signin_relay_token: 'secret-value' }]) {
    assert.throws(() => mailSettings(opts), error => !error.message.includes('secret-value') && !error.message.includes(token));
  }
});
test('rejects other prefixes, malformed UUIDs, token lengths, and characters without leaking input', () => {
  const malformed = [
    'wtb2.' + token.slice('wtb1.'.length),
    'wtbother.' + token.slice('wtb1.'.length),
    token.replace('11111111', '1111111A'),
    token.replace('.' + 'A'.repeat(43), '.' + 'A'.repeat(42)),
    token.replace('.' + 'A'.repeat(43), '.' + 'A'.repeat(44)),
    token.replace(/A$/, '.'),
    haToken.replace('wtbha1.', 'WTBHA1.'),
  ];
  for (const badToken of malformed) {
    assert.throws(() => mailSettings({ signin_relay_url: url, signin_relay_token: badToken }), error =>
      error.message === 'signin relay: invalid dedicated token format' && !error.message.includes(badToken));
  }
});
