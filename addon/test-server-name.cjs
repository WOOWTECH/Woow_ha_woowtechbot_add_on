'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { serverName } = require('./server-name.cjs');

test('names the server woowtechbot, as on PaaS, instead of the container hostname', () => {
  assert.equal(serverName({}), 'woowtechbot');
  assert.equal(serverName({ OMB_SERVER_NAME: '' }), 'woowtechbot');
  assert.equal(serverName({ OMB_SERVER_NAME: '  ' }), 'woowtechbot');
});

test('keeps a name the installation already passes in, such as the Podman edition', () => {
  assert.equal(serverName({ OMB_SERVER_NAME: 'woowtechbot-openclaw' }), 'woowtechbot-openclaw');
  assert.equal(serverName({ OMB_SERVER_NAME: ' Office bot ' }), 'Office bot');
});
