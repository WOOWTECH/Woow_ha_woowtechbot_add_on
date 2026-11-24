// Based on paas-odoo-ci woowtechbot/hermes-smoke.mjs (44aa1b1); HA adds the before/after-setup checks and a real turn.
// Run inside verify-image.sh's disposable fresh-HOME, network-none container as the application user.
// Synthetic only: a scripted loopback provider answers Hermes. It is NOT live-model, sign-in or phone acceptance.
// Never print CLI output, HTTP bodies, pairing codes or provider settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const base = 'http://127.0.0.1:8799';
const EXPECTED = { version: 'v0.22.5', commit: 'bf0203a7' };
const answer = `HERMES-SYNTHETIC-${randomUUID()}`;
const seconds = {};
let stage = 'runtime';
let mausTools = [];
let providerTurns = 0;

function hermes(...args) {
  const result = spawnSync('hermes', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'] });
  assert(!result.error && result.status === 0, `hermes ${args[0]} failed`);
  return result.stdout;
}
async function api(path, method = 'GET', body, status = 200) {
  const res = await fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(120000),
    headers: { origin: base, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  assert.equal(res.status, status, `${method} ${path.split('?')[0]}`);
  return res.json();
}
async function engine() {
  const { instances } = await api('/api/instances');
  const found = instances.filter((instance) => instance.driverKind === 'hermesAgent');
  assert.equal(found.length, 1);
  return { state: found[0].snapshot?.state, models: (found[0].models?.options || []).map((option) => option.id) };
}
async function timed(name, run) {
  const started = Date.now();
  const value = await run();
  seconds[name] = Math.round((Date.now() - started) / 100) / 10;
  return value;
}

const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.method === 'GET') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'synthetic-model', object: 'model', context_length: 128000 }] }));
    return;
  }
  const body = JSON.parse(raw || '{}');
  const names = (body.tools || []).map((tool) => tool.function?.name).filter(Boolean);
  if (names.length) { providerTurns += 1; mausTools = names; }
  const content = names.length ? answer : 'Synthetic auxiliary response.';
  if (!body.stream) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'synthetic-model',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [delta, reason] of [[{ role: 'assistant', content }, null], [{}, 'stop']]) {
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'synthetic-model',
      choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
  }
  res.end('data: [DONE]\n\n');
});

try {
  assert.equal(process.env.HOME, '/data');
  assert.notEqual(process.getuid(), 0);

  stage = 'version';
  const version = await timed('version', async () => hermes('--version'));
  assert(version.includes(`Hermes Agent ${EXPECTED.version}`) && version.includes(EXPECTED.commit));

  stage = 'install-layout';
  assert.equal(fs.statSync('/opt/hermes/.venv').uid, 0);
  assert.throws(() => fs.accessSync('/opt/hermes', fs.constants.W_OK));
  const facts = JSON.parse(fs.readFileSync('/opt/hermes/tools/facts.json', 'utf8'));
  assert(!facts.packages.chromium && facts.packages.python && facts.packages.uv);
  assert(!fs.readdirSync('/opt/hermes/tools').some((name) => name.startsWith('chromium')));
  assert(fs.existsSync('/opt/hermes/LICENSE'));

  stage = 'metrics-off';
  // Hermes' own usage statistics must stay off unless a person turns them on.
  for (const key of ['enabled', 'send']) assert.equal(hermes('config', 'get', `telemetry.shared_metrics.${key}`).trim(), 'false');

  stage = 'unconfigured';
  assert.equal(process.env.HERMES_ACP_MODELS_TIMEOUT_MS, '60000');
  await api('/api/instances/hermes/refresh-models', 'POST', {});
  assert.deepEqual(await engine(), { state: 'available', models: [] });

  stage = 'configure-loopback-provider';
  await new Promise((resolve, reject) => { provider.once('error', reject); provider.listen(0, '127.0.0.1', resolve); });
  for (const [key, value] of [['model.provider', 'custom'], ['model.base_url', `http://127.0.0.1:${provider.address().port}/v1`],
    ['model.api_key', 'synthetic-image-only'], ['model.default', 'synthetic-model']]) hermes('config', 'set', key, value);
  await timed('refresh', () => api('/api/instances/hermes/refresh-models', 'POST', {}));
  const configured = await engine();
  assert.equal(configured.state, 'available');
  assert(configured.models.includes('hermes-default'));

  stage = 'create-bot';
  const { bot } = await api('/api/bots', 'POST', { name: 'Synthetic Hermes', useDefaults: false,
    settings: { computer: 'off', browser: false, mcpServers: [] },
    modelSelection: { instanceId: 'hermes', model: 'hermes-default' }, requireAvailableModel: true }, 201);

  for (const turn of ['first', 'second']) {
    stage = `${turn}-turn`;
    await timed(`${turn}Turn`, async () => {
      const before = providerTurns;
      await api(`/api/bots/${bot.id}/messages`, 'POST', { threadId: bot.threadId, text: `Synthetic ${turn} message.` }, 202);
      const deadline = Date.now() + 180000;
      for (;;) {
        const { messages } = await api(`/api/threads/${bot.threadId}/messages?limit=100`);
        const asked = messages.findLastIndex((message) => message.role === 'user');
        const terminal = messages.slice(asked + 1).find((message) => message.turnTerminal);
        if (terminal && providerTurns > before) {
          assert.equal(terminal.turnSucceeded, true);
          assert(terminal.text.includes(answer));
          return;
        }
        assert(Date.now() < deadline, 'turn did not finish');
        await sleep(250);
      }
    });
  }

  stage = 'mausbot-tools';
  // Hermes reaches this server's own tools over MCP, as the other engines do.
  for (const tool of ['document_read', 'attach_file', 'publish_app']) {
    assert(mausTools.some((name) => name.endsWith(tool)), `${tool} missing from Hermes tools`);
  }
  console.log(JSON.stringify({ hermesSmoke: true, version: EXPECTED.version, commit: EXPECTED.commit, readOnlyInstall: true,
    browserPackage: false, usageMetricsOff: true, offeredBeforeSetup: 0, offeredAfterSetup: configured.models.length,
    turnsSucceeded: 2, toolsSeenByHermes: mausTools.length, fakeModel: true, liveModelAcceptance: false, seconds }));
} catch (error) {
  // Synthetic data and a loopback provider only; assertion text names the check, never a body.
  console.error(`hermes smoke FAILED: ${JSON.stringify({ stage, error: String(error?.message ?? error).slice(0, 300),
    providerTurns, tools: mausTools.length, mausTools: mausTools.filter((name) => /ogb|agents|maus/i.test(name)).slice(0, 60), seconds })}`);
  process.exitCode = 1;
} finally {
  provider.closeAllConnections();
  if (provider.listening) await new Promise((resolve) => provider.close(resolve));
}
