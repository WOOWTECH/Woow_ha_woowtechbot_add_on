'use strict';

// Run inside the authorized HA add-on as maus. Only a newly created test bot is
// touched; the server's settings and pre-existing bots are never changed.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
let stage = 'validate_phase';
let requestStage = '';

async function cleanupTestBot(api, { id, name, originalIds }) {
  assert.match(name, /^HA credential recovery [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(!id || !originalIds.includes(id), 'cleanup cannot select an original bot');
  const current = (await api('GET', '/api/bots?messages=0')).bots;
  assert.ok(Array.isArray(current));
  const matches = current.filter(bot => bot.name === name);
  assert.ok(matches.length <= 1, 'ambiguous test identity requires manual cleanup');
  const target = id ? current.find(bot => bot.id === id) : matches[0];
  if (target) {
    assert.ok(!originalIds.includes(target.id), 'cleanup cannot select an original bot');
    assert.equal(target.name, name, 'cleanup may only delete its own test bot');
    const path = `/api/bots/${encodeURIComponent(target.id)}`;
    const confirmed = (await api('GET', `${path}?messages=0`)).bot;
    assert.equal(confirmed?.id, target.id);
    assert.equal(confirmed?.name, name, 'test identity changed before deletion');
    await api('DELETE', path);
  }
  const after = (await api('GET', '/api/bots?messages=0')).bots.map(bot => bot.id).sort();
  assert.deepEqual(after, originalIds, 'pre-existing bot identities must be preserved');
  return true;
}

async function run() {
  const phase = process.argv[2];
  if (!['before-restart', 'after-restart', 'after-restore'].includes(phase)) {
    throw new Error('expected a named recovery phase');
  }
  const base = 'http://127.0.0.1:8799';
  async function api(method, path, body) {
    requestStage = `${method} ${path.includes('/api/bots/') ? '/api/bots/:test-id' : path}`;
    const response = await fetch(base + path, {
      method,
      signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', connection: 'close' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let value = {};
    if (text && method !== 'DELETE') value = JSON.parse(text);
    assert.ok(response.ok, `local application request failed (${response.status})`);
    return value;
  }

  stage = 'existing_bots';
  const original = (await api('GET', '/api/bots?messages=0')).bots;
  assert.ok(Array.isArray(original));
  assert.equal(original.some(bot => bot.busy || bot.waitingForTeammates), false,
    'defer recovery acceptance while an existing bot is working');
  const originalIds = original.map(bot => bot.id).sort();
  const name = `HA credential recovery ${randomUUID()}`;
  const marker = `HA_CLAUDE_OK_${randomUUID().replaceAll('-', '')}`;
  let id, passed = false, cleaned = false, exitCode = null, error = 'not_run';
  try {
    stage = 'create_test_bot';
    const made = await api('POST', '/api/bots', {
      name, useDefaults: false, helperModel: false, computer: 'off',
      approvalMode: 'ask', browser: false, composio: false, mcpServers: [],
      toolScope: { allow: [] },
      modelSelection: { instanceId: 'claude', model: 'claude-haiku-5-5' },
    });
    id = made.bot?.id;
    assert.ok(id && !originalIds.includes(id), 'test bot must be new');
    stage = 'application_turn';
    const commandArgs = [
      'run', id, `Reply with exactly ${marker}. Do not use tools or change anything.`,
      '--timeout', '90s', '--on-timeout', 'stop', '--json', '--url', base,
    ];
    const commandOptions = {
      env: { HOME: '/data', PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' },
      cwd: '/tmp', encoding: 'utf8', timeout: 110000, maxBuffer: 4 * 1024 * 1024,
    };
    const response = await new Promise(resolve => {
      execFile('openmausbot', commandArgs, commandOptions, (error, stdout, stderr) => {
        resolve({ status: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          error, stdout, stderr });
      });
    });
    exitCode = response.status;
    let result;
    try { result = JSON.parse(response.stdout); } catch {}
    passed = response.status === 0 && result?.reply?.text?.trim() === marker;
    const raw = `${response.stdout || ''}\n${response.stderr || ''}`;
    error = passed ? 'none' : /usage.limit.reached|hit your.*limit|quota/i.test(raw)
      ? 'provider_usage_limit' : /invalid.credentials|unauthorized|401/i.test(raw)
        ? 'invalid_credentials' : response.error?.code === 'ETIMEDOUT'
          ? 'timeout' : response.status === 0 ? 'unexpected_reply' : 'application_turn_failed';
  } finally {
    stage = 'cleanup_test_bot';
    cleaned = await cleanupTestBot(api, { id, name, originalIds });
  }
  console.log(JSON.stringify({
    scope: 'real installed HA application with its existing Claude subscription',
    phase, engine: 'claude', model: 'claude-haiku-5-5', exit_code: exitCode,
    live_reply_exact: passed, tool_allow_list_requested: [], tool_event_history_checked: false,
    existing_bot_ids_preserved: cleaned,
    test_bot_removed: cleaned, error_class: error,
  }));
  if (!passed) process.exitCode = 1;
}

module.exports = { cleanupTestBot };
if (require.main === module || process.argv[1] === '-') run().catch(error => {
  console.error(JSON.stringify({ result: 'FAIL', stage,
    request_stage: requestStage, error_name: error?.name || 'unknown',
    error_class: error?.code === 'ERR_ASSERTION' ? 'assertion' : 'harness_request',
    local_http_status: /local application request failed \((\d+)\)/.exec(error?.message || '')?.[1] || null }));
  process.exitCode = 1;
});
