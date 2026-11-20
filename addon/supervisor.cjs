'use strict';
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

const options = JSON.parse(fs.readFileSync('/data/options.json', 'utf8'));
const enabled = options.llm_gw_enabled === true;
let gateway, app, stopping = false, timer;
function stop(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  if (app) app.kill('SIGTERM');
  if (gateway) gateway.kill('SIGTERM');
  const deadline = setTimeout(() => { app?.kill('SIGKILL'); gateway?.kill('SIGKILL'); process.exit(code); }, 27000);
  deadline.unref();
  const check = () => { if ((!app || app.exitCode !== null || app.signalCode) && (!gateway || gateway.exitCode !== null || gateway.signalCode)) process.exit(code); };
  app?.once('exit', check); gateway?.once('exit', check); check();
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
function startApp() {
  if (stopping) return;
  app = spawn('node', ['/opt/omb-addon/launcher.cjs'], { stdio: 'inherit' });
  app.on('error', () => stop(1));
  app.on('exit', code => stop(code || 1));
}
if (!enabled) startApp();
else {
  if (typeof options.llm_gw_upstream !== 'string' || !options.llm_gw_upstream) throw new Error('llm_gw_upstream is required');
  const user = fs.readFileSync('/etc/passwd', 'utf8').split('\n').find(line => line.startsWith('maus:'));
  if (!user) throw new Error('upstream maus user not found');
  const [, , uid, gid] = user.split(':');
  gateway = spawn('node', ['/opt/omb-addon/llm-gw.mjs'], { stdio: 'inherit', uid: Number(uid), gid: Number(gid), env: { ...process.env, UPSTREAM_BASE: options.llm_gw_upstream, DEFAULT_MAX_TOKENS: String(options.llm_gw_max_tokens ?? 32000), PORT: '8092' } });
  gateway.on('error', () => stop(1));
  gateway.on('exit', () => stop(1));
  const end = Date.now() + 10000;
  function ready() {
    if (stopping) return;
    const req = http.get('http://127.0.0.1:8092/healthz', res => { res.resume(); if (res.statusCode === 200) startApp(); else retry(); });
    req.on('error', retry);
    req.setTimeout(500, () => req.destroy());
  }
  function retry() { if (Date.now() >= end) stop(1); else timer = setTimeout(ready, 100); }
  ready();
}
