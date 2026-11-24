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
let providerTurns = 0;
let searched = '';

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
  const messages = body.messages || [];
  const search = (body.tools || []).find((tool) => tool.function?.name === 'tool_search');
  const asked = JSON.stringify(messages.filter((message) => message.role === 'user').at(-1)?.content || '');
  // MausBot checks a new engine once with this message; it is not one of the turns below.
  const check = asked.includes('This is a connection check');
  let content = check ? 'OK' : search ? answer : 'Synthetic auxiliary response.';
  let call = null;
  if (search && !check) {
    providerTurns += 1;
    const last = messages.at(-1);
    if (last?.role === 'tool') searched += typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
    else {
      // Hermes keeps MCP tools behind its own tool_search; ask it for this server's tools.
      const [parameter] = search.function.parameters?.required || Object.keys(search.function.parameters?.properties || { query: 1 });
      call = { index: 0, id: `call-${providerTurns}`, type: 'function',
        function: { name: 'tool_search', arguments: JSON.stringify({ [parameter]: providerTurns < 3 ? 'attach_file' : 'document_read' }) } };
      content = null;
    }
  }
  if (!body.stream) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'synthetic-model',
      choices: [{ index: 0, message: { role: 'assistant', content: content ?? answer }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [delta, reason] of [[call ? { role: 'assistant', tool_calls: [call] } : { role: 'assistant', content }, null], [{}, call ? 'tool_calls' : 'stop']]) {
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

  stage = 'own-logins-only';
  // Synthetic Codex and Claude logins in the same HOME: Hermes must neither list nor touch them.
  const jwt = [{ alg: 'none' }, { exp: Math.floor(Date.now() / 1000) + 28800, 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture' } }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.x';
  const logins = {
    '/data/.claude/.credentials.json': { claudeAiOauth: { accessToken: `sk-ant-oat01-${'f'.repeat(80)}`, refreshToken: `sk-ant-ort01-${'f'.repeat(80)}`,
      expiresAt: Date.now() + 28800000, scopes: ['user:inference'], subscriptionType: 'pro' } },
    '/data/.codex/auth.json': { tokens: { access_token: jwt, refresh_token: `rt_${'f'.repeat(60)}`, id_token: jwt, account_id: 'fixture' },
      last_refresh: new Date().toISOString() },
  };
  for (const [path, login] of Object.entries(logins)) {
    assert(!fs.existsSync(path), 'a disposable HOME must not hold a login');
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, JSON.stringify(login), { mode: 0o600 });
  }
  // The machine-wide setting is root's, so neither a person nor a bot turns borrowing on from the workspace.
  assert.equal(fs.statSync('/etc/hermes/config.yaml').uid, 0);
  assert.throws(() => fs.accessSync('/etc/hermes/config.yaml', fs.constants.W_OK));
  assert.throws(() => fs.accessSync('/etc/hermes', fs.constants.W_OK));
  assert.equal(hermes('config', 'get', 'auth.adopt_external_logins').trim().split('\n').at(-1), 'false');
  const probe = spawnSync('/opt/hermes/.venv/bin/python', ['-c', `import json, site, sys
sys.path[:0] = ["/opt/hermes"]
site.addsitedir("/opt/hermes/.venv/lib/python3.14/site-packages")
from agent.anthropic_credentials import read_claude_code_credentials
from agent.credential_sources import adopt_external_logins_enabled
print(json.dumps([adopt_external_logins_enabled(), read_claude_code_credentials() is not None]))`],
  { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  // Without the managed setting this release answers [true, true] here.
  assert.deepEqual(JSON.parse(probe.stdout.trim().split('\n').at(-1)), [false, false], 'Hermes would borrow another engine login');
  for (const [path, login] of Object.entries(logins)) {
    assert.equal(fs.readFileSync(path, 'utf8'), JSON.stringify(login));
    fs.rmSync(path);
  }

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

  const gateways = [];
  for (const turn of ['first', 'second', 'third']) {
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
    // Upstream issue #6898: one Hermes process ending must not end the gateway the others share.
    const pid = JSON.parse(fs.readFileSync('/data/.hermes/gateway.pid', 'utf8')).pid;
    process.kill(pid, 0);
    gateways.push(pid);
    if (turn === 'second') await sleep(15000);
  }
  assert.equal(new Set(gateways).size, 1, 'the shared gateway was replaced between turns');

  stage = 'mausbot-tools';
  // Hermes reaches this server's own tools over MCP, as the other engines do.
  for (const tool of ['attach_file', 'document_read']) assert(searched.includes(tool), `${tool} not found through Hermes tool_search`);
  console.log(JSON.stringify({ hermesSmoke: true, version: EXPECTED.version, commit: EXPECTED.commit, readOnlyInstall: true,
    browserPackage: false, usageMetricsOff: true, ownLoginsOnly: true, offeredBeforeSetup: 0, offeredAfterSetup: configured.models.length,
    turnsSucceeded: 3, sharedGatewayKept: true, mausBotToolsFound: ['attach_file', 'document_read'], fakeModel: true, liveModelAcceptance: false, seconds }));
} catch (error) {
  // Synthetic data and a loopback provider only; assertion text names the check, never a body.
  console.error(`hermes smoke FAILED: ${JSON.stringify({ stage, error: String(error?.message ?? error).slice(0, 300),
    providerTurns, searchedChars: searched.length, seconds })}`);
  process.exitCode = 1;
} finally {
  provider.closeAllConnections();
  if (provider.listening) await new Promise((resolve) => provider.close(resolve));
}
