'use strict';
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const page = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>隔離配對驗收</title>
<link rel="stylesheet" href="/style.css"><main><h1>隔離配對驗收</h1>
<p>請使用 iPad 原生 App 掃描或輸入手動碼。此頁只供現場顯示；請勿截圖或貼入對話。</p>
<p id="status">讀取狀態中</p><div id="actions">
<button data-command="start-cancel">產生取消案例新碼</button><button data-command="check-cancel">App 已取消，核對後端</button>
<button data-command="start-confirm">產生確認案例新碼</button><button data-command="check-confirm">App 已確認，核對後端</button>
<button data-command="stop">結束並撤銷未使用碼</button></div>
<section id="display" hidden><p id="origin"></p><img id="qr" alt="現場配對 QR" width="320" height="320"><pre id="code"></pre><p id="expiry"></p></section>
<pre id="result"></pre></main><script src="/console.js"></script></html>`;
const script = `'use strict';
let timer;
function hide(){clearTimeout(timer);document.querySelector('#display').hidden=true;document.querySelector('#qr').removeAttribute('src');document.querySelector('#code').textContent='';}
async function status(){const s=await (await fetch('/status',{cache:'no-store'})).json();document.querySelector('#status').textContent=s.ready?'裝置與時段已確認，可開始指定案例':'準備模式：尚未開放產碼';return s;}
document.querySelectorAll('button').forEach(b=>b.addEventListener('click',async()=>{
 hide();const buttons=[...document.querySelectorAll('button')];buttons.forEach(x=>x.disabled=true);
 try{const r=await fetch('/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command:b.dataset.command})});const data=await r.json();document.querySelector('#result').textContent=JSON.stringify(data.evidence||data,null,2);
 if(data.display){const d=data.display;document.querySelector('#origin').textContent=d.origin;document.querySelector('#code').textContent=d.code;document.querySelector('#qr').src='data:image/svg+xml;base64,'+btoa(d.qrSvg);document.querySelector('#expiry').textContent='有效至 '+new Date(d.expiresAt).toLocaleTimeString();document.querySelector('#display').hidden=false;timer=setTimeout(hide,Math.max(0,d.expiresAt-Date.now()-5000));}}
 catch{document.querySelector('#result').textContent='連線中斷；請由 HA 線確認狀態，勿直接重試兌換。';}
 finally{buttons.forEach(x=>x.disabled=false);await status();}
}));addEventListener('pagehide',hide);status();`;

function createConsole({ invoke, now = Date.now, lifetimeMs = 30 * 60000 }) {
  if (!Number.isFinite(lifetimeMs) || lifetimeMs <= 0 || lifetimeMs > 30 * 60000) throw Error('invalid_lifetime');
  let ready = false, busy = false, state = null;
  const expiresAt = now() + lifetimeMs;
  const usable = () => ready && now() < expiresAt;
  const server = http.createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    const send = (code, value, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    };
    if (req.headers.host !== host || !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return send(403, { error: 'local_only' });
    if (req.url.includes('?') || req.url.includes('#')) return send(404, { error: 'not_found' });
    if (req.method === 'GET') {
      if (req.url === '/') return send(200, page, 'text/html');
      if (req.url === '/console.js') return send(200, script, 'text/javascript');
      if (req.url === '/style.css') return send(200, 'body{font:18px system-ui;margin:2rem;line-height:1.5}main{max-width:800px;margin:auto}button{font:inherit;padding:.6rem;margin:.3rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}#code{font-size:2rem}img{max-width:100%;height:auto}', 'text/css');
      if (req.url === '/status') return send(200, { ready: usable(), expiresAt, busy, createsPairing: false });
      return send(404, { error: 'not_found' });
    }
    if (req.method !== 'POST' || req.url !== '/action') return send(405, { error: 'method_not_allowed' });
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json' ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return send(403, { error: 'same_origin_required' });
    if (busy) return send(409, { error: 'operation_in_progress' });
    let raw = '';
    try {
      for await (const chunk of req) { raw += chunk; if (raw.length > 1024) return send(413, { error: 'body_too_large' }); }
      const { command } = JSON.parse(raw);
      if (!['start-cancel', 'start-confirm', 'check-cancel', 'check-confirm', 'stop'].includes(command)) return send(400, { error: 'invalid_command' });
      if (command !== 'stop' && !usable()) return send(423, { error: 'device_window_not_ready' });
      // Recheck after the asynchronous body read: concurrent requests cannot
      // both generate or replace an invitation.
      if (busy) return send(409, { error: 'operation_in_progress' });
      busy = true;
      try {
        const result = await invoke({ command, state });
        state = result.state || null;
        if (!usable() && command !== 'stop') {
          ready = false; await invoke({ command: 'stop', state }); state = null;
          return send(423, { error: 'window_expired' });
        }
        // The IPC state contains backend identities; never send it to the UI.
        return send(200, { evidence: result.evidence, ...(result.display ? { display: result.display } : {}) });
      } finally { busy = false; }
    } catch { ready = false; return send(502, { error: 'operator_transport_unavailable' }); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return { server, setReady(value) { ready = value === true; }, async close() {
    ready = false;
    try { if (state) await invoke({ command: 'stop', state }); } finally { state = null; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  } };
}

function transport(argv) {
  if (!Array.isArray(argv) || !argv.length || argv.some(v => typeof v !== 'string')) throw Error('invalid_transport');
  return input => new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
    let raw = '', overflow = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), 25000);
    child.stdout.on('data', bytes => { raw += bytes; if (raw.length > 1024 * 1024) { overflow = true; child.kill('SIGKILL'); } });
    child.on('error', () => { clearTimeout(timer); reject(Error('operator_transport_unavailable')); });
    child.stdin.on('error', () => {});
    child.on('close', code => { clearTimeout(timer); try { if (code || overflow) throw Error(); resolve(JSON.parse(raw)); } catch { reject(Error('operator_transport_unavailable')); } });
    child.stdin.end(JSON.stringify(input));
  });
}
module.exports = { createConsole, transport };
if (require.main === module) {
  (async () => {
    const configPath = path.resolve(process.argv[2] || '');
    const stat = fs.statSync(configPath);
    if (stat.mode & 0o077) throw Error('private_config_required');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const invoke = transport(config.transport);
    // Starting a display proves transport/counter availability without arming.
    const probe = await invoke({ command: 'probe' });
    if (!probe.evidence?.ok) throw Error('candidate_unavailable');
    const app = createConsole({ invoke });
    app.server.listen(18742, '127.0.0.1', () => process.stdout.write('Operator display: http://127.0.0.1:18742 (unarmed)\n'));
    const readline = require('node:readline').createInterface({ input: process.stdin });
    readline.on('line', line => { if (line.trim() === 'device-ready') app.setReady(true); if (line.trim() === 'stop') stop(); });
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; readline.close(); clearTimeout(timer); await app.close(); process.exit(0); };
    const timer = setTimeout(stop, 30 * 60000);
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  })().catch(() => { process.stderr.write('operator_console_unavailable\n'); process.exitCode = 1; });
}
