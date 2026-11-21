'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DEFINITIONS, odooMcpSettings, parseEndpoint } = require('./odoo-mcp-settings.cjs');

test('Odoo MCP settings keep private endpoints behind fixed loopback gateways', () => {
  const options = {
    apporo_odoo_mcp_url: 'https://apun-mcp-odoo.woowtech.io/private_fixture_a/mcp',
    woow_prod_odoo_mcp_url: 'https://woowtech-mcp-odoo.woowtech.io/private_fixture_b/mcp',
  };
  const settings = odooMcpSettings(options);
  assert.deepEqual(settings.gateways.map(({ option, name, port, host, label }) => ({ option, name, port, host, label })), DEFINITIONS);
  assert.deepEqual(settings.managed, [
    { name: 'ha_apporo_odoo_ro', url: 'http://127.0.0.1:8093/mcp', enabled: true },
    { name: 'ha_woow_prod_odoo_ro', url: 'http://127.0.0.1:8094/mcp', enabled: true },
  ]);
  assert.equal(JSON.stringify(settings.managed).includes('private_fixture'), false);
  assert.deepEqual(odooMcpSettings({}).managed.map(item => item.enabled), [false, false]);
});

test('Odoo MCP endpoints are exact HTTPS private routes on their assigned hosts', () => {
  const definition = DEFINITIONS[0];
  assert.equal(parseEndpoint('  https://apun-mcp-odoo.woowtech.io/private_abc-123_X/mcp  ', definition),
    'https://apun-mcp-odoo.woowtech.io/private_abc-123_X/mcp');
  for (const value of [
    'http://apun-mcp-odoo.woowtech.io/private_x/mcp',
    'https://user:password@apun-mcp-odoo.woowtech.io/private_x/mcp',
    'https://evil.example/private_x/mcp',
    'https://apun-mcp-odoo.woowtech.io/mcp',
    'https://apun-mcp-odoo.woowtech.io/private_x/mcp?token=x',
    'https://apun-mcp-odoo.woowtech.io/private_x/mcp#fragment',
    'not a URL',
  ]) assert.throws(() => parseEndpoint(value, definition), /invalid URL|dedicated HTTPS/);
});
