// Test branch only (test/arm64-runtime-20261227): opens the app through the simulated Supervisor's Ingress path in the
// image's own headless Chromium, pairs this browser with a code made inside the app container (read from a file), opens
// About from the account menu and saves its text, its links and a screenshot. Synthetic data; not a real Home Assistant.
// EXPECTED_EDITION / EXPECTED_CORE: About's first line must read "woowtechbot <edition> (core OpenMausBot <core>)"
// (zh-TW: "woowtechbot <edition>（核心 OpenMausBot <core>）"), and its GitHub link must open this add-on's repository.
// Usage (driver container on the simulated Supervisor network): node test-arm64-about.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://ha.test:8123';
const prefix = process.env.INGRESS_PREFIX;
const out = '/results';
const report = { scope: 'image Chromium, simulated Supervisor Ingress, synthetic data', result: 'FAIL', steps: [] };
const chrome = spawn('/opt/openmausbot-browser/chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--no-proxy-server', '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1', '--user-data-dir=/tmp/about-check',
  `--lang=${process.env.ABOUT_LOCALE || 'en-US'}`, '--host-resolver-rules=MAP ha.test 172.30.32.2', 'about:blank'], { stdio: 'ignore' });
const pending = new Map();
let ws, sequence = 0, sessionId;
const step = (name) => { report.steps.push(name); fs.writeFileSync(`${out}/about.json`, JSON.stringify(report, null, 2) + '\n'); };
const until = async (fn, timeout = 30000) => {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { const r = await fn(); if (r) return r; } catch (e) { last = e; } await delay(200); }
  throw last || new Error('timed out');
};
function cdp(method, params = {}, session = sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 45000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
  });
}
async function evaluate(expression) {
  const answer = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
  return answer.result.value;
}
// A real pointer click at the centre of the first visible element that matches, so menus that open on pointerdown open.
async function clickWhere(finder) {
  const box = await evaluate(`(()=>{const e=(${finder})();if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);
  if (!box) return false;
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: 'mouse' });
  }
  return true;
}
const byText = (selector, pattern) => `()=>Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(e=>e.getClientRects().length).find(e=>${pattern}.test((e.getAttribute('aria-label')||e.innerText||'').replace(/\\s+/g,' ').trim()))`;
const shot = async (file) => { const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${out}/${file}`, Buffer.from(data, 'base64')); };

try {
  assert(prefix && prefix.startsWith('/api/hassio_ingress/'), 'INGRESS_PREFIX missing');
  const code = JSON.parse(fs.readFileSync('/code/code.json', 'utf8')).code;
  const version = await until(async () => (await fetch('http://127.0.0.1:9222/json/version')).json());
  report.browser = version.Browser;
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', (event) => {
    const item = JSON.parse(event.data);
    if (!item.id) return;
    const wait = pending.get(item.id); if (!wait) return;
    clearTimeout(wait.timer); pending.delete(item.id);
    item.error ? wait.reject(new Error(item.error.message)) : wait.resolve(item.result);
  });
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
  ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }, null));
  for (const domain of ['Page', 'Runtime', 'Network']) await cdp(`${domain}.enable`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
  const locale = process.env.ABOUT_LOCALE || 'en-US';
  report.locale = locale;
  const { userAgent } = await cdp('Browser.getVersion', {}, null);
  await cdp('Network.setUserAgentOverride', { userAgent: userAgent.replace('HeadlessChrome', 'Chrome'), acceptLanguage: locale });
  await cdp('Emulation.setLocaleOverride', { locale });
  // About's links are buttons that open a new window: record the address instead of leaving the page.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `window.__opened=[];window.open=function(u){window.__opened.push(String(u));return null};
    const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.target==='_blank'||/^https?:/.test(this.href)&&new URL(this.href).origin!==location.origin){window.__opened.push(this.href);return}return click.call(this)};
    document.addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href]');if(a&&(a.target==='_blank'||new URL(a.href).origin!==location.origin)){window.__opened.push(a.href);e.preventDefault()}},true);` });
  // The app opened directly at its Ingress path (as Home Assistant's panel frame loads it).
  await cdp('Page.navigate', { url: `${origin}${prefix}/` });
  await until(() => evaluate('document.readyState==="complete"'));
  step('opened-ingress');
  const paired = await evaluate(`fetch(${JSON.stringify(prefix + '/api/auth/pair')},{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({code:${JSON.stringify(code)},cookie:true,label:'arm64 about check'})}).then(r=>r.status)`);
  report.pairStatus = paired;
  assert.equal(paired, 200, `pair answered ${paired}`);
  step('paired');
  await cdp('Page.navigate', { url: `${origin}${prefix}/` });
  await until(() => evaluate(`Boolean(document.querySelector('[data-sidebar-account]'))`), 90000);
  await delay(1500);
  step('app-shell');
  await shot('app-shell.png');
  const about = /^(About woowtechbot|關於 woowtechbot)$/;
  const help = /^(Help|說明)$/;
  const settings = /^(Settings|設定)$/;
  async function openAbout() {
  let openedBy = null;
  for (let attempt = 1; attempt <= 3 && !openedBy; attempt++) {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    if (!(await clickWhere(`()=>document.querySelector('[data-sidebar-account]')?.closest('button')`))) { await delay(1500); continue; }
    await delay(500);
    if (await until(() => clickWhere(byText('[role=menuitem],button', help)), 5000).catch(() => false)) {
      await delay(500);
      if (await until(() => clickWhere(byText('[role=menuitem],button,a', about)), 5000).catch(() => false)) { openedBy = 'account menu > Help > About'; break; }
    }
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await clickWhere(`()=>document.querySelector('[data-sidebar-account]')?.closest('button')`);
    await delay(500);
    if (await until(() => clickWhere(byText('[role=menuitem],button', settings)), 5000).catch(() => false)) {
      await delay(1000);
      if (await until(() => clickWhere(byText('button,a,[role=menuitem]', about)), 8000).catch(() => false)) { openedBy = 'account menu > Settings > About'; break; }
    }
    await delay(1500);
  }
  return openedBy;
  }
  const openedBy = await openAbout();
  report.openedBy = openedBy;
  if (!openedBy) {
    report.visible = await evaluate(`Array.from(document.querySelectorAll('button,[role=menuitem],a')).filter(e=>e.getClientRects().length).map(e=>(e.getAttribute('aria-label')||e.innerText||'').replace(/\\s+/g,' ').trim().slice(0,60)).filter(Boolean).slice(0,120)`);
    throw new Error('About was not found in the account menu');
  }
  const dialog = await until(() => evaluate(`(()=>{const d=document.querySelector('[role=dialog][aria-labelledby="about-dialog-title"]')||Array.from(document.querySelectorAll('[role=dialog]')).find(e=>e.getClientRects().length);if(!d)return null;return {title:(document.querySelector('#about-dialog-title')?.innerText||'').trim(),text:d.innerText.replace(/\\n+/g,'\\n').trim(),links:Array.from(d.querySelectorAll('a[href]')).map(a=>({text:(a.innerText||a.getAttribute('aria-label')||'').trim().slice(0,80),href:a.href}))}})()`), 10000);
  report.about = dialog;
  await delay(600);
  await shot('about.png');
  step('about');
  const dialogOpen = `Boolean(document.querySelector('[role=dialog][aria-labelledby="about-dialog-title"]'))`;
  const linkNames = await evaluate(`Array.from(document.querySelectorAll('[role=dialog][aria-labelledby="about-dialog-title"] button,[role=dialog][aria-labelledby="about-dialog-title"] a')).map(e=>(e.innerText||'').trim()).filter(t=>t&&!/^(Close|關閉)$/.test(t))`);
  report.linkTargets = [];
  for (const name of linkNames) {
    if (!(await evaluate(dialogOpen))) { if (!(await openAbout())) break; await delay(500); }
    await evaluate('window.__opened.length=0, true');
    const clicked = await clickWhere(`()=>Array.from(document.querySelectorAll('[role=dialog][aria-labelledby="about-dialog-title"] button,[role=dialog][aria-labelledby="about-dialog-title"] a')).find(e=>(e.innerText||'').trim()===${JSON.stringify(name)})`);
    await delay(700);
    const opened = await evaluate('window.__opened.slice()');
    report.linkTargets.push({ name, clicked, opened, dialogStillOpen: await evaluate(dialogOpen) });
  }
  step('links');
  const edition = process.env.EXPECTED_EDITION, core = process.env.EXPECTED_CORE;
  assert(edition && core, 'EXPECTED_EDITION and EXPECTED_CORE are required');
  const expectedLine = locale.startsWith('zh') ? `woowtechbot ${edition}（核心 OpenMausBot ${core}）` : `woowtechbot ${edition} (core OpenMausBot ${core})`;
  report.expectedEditionLine = expectedLine;
  const target = (name) => report.linkTargets.find(l => l.name === name)?.opened ?? [];
  const addonRepo = 'https://github.com/WOOWTECH/Woow_ha_woowtechbot_add_on';
  report.checks = {
    editionLine: dialog.text.split('\n').some(line => line.trim() === expectedLine || line.trim().startsWith(`${expectedLine} · `)),
    coreVersion0_1_219: dialog.text.includes(core),
    githubLinkOpensAddonRepository: target('GitHub').length > 0 && target('GitHub').every(u => u.replace(/\/$/, '') === addonRepo),
    openMausBotLinkOpensUpstream: target('OpenMausBot').length > 0 && target('OpenMausBot').every(u => /^https:\/\/github\.com\/milind-soni\/OpenMausBot\/?$/.test(u)),
    builtOnOpenMausBotKept: /OpenMausBot/.test(dialog.text) && /Apache License 2\.0/.test(dialog.text),
    addonRepositoryLink: report.linkTargets.some(l => l.opened.some(u => u.startsWith('https://github.com/WOOWTECH/Woow_ha_woowtechbot_add_on'))),
    noRawGithubusercontent: !report.linkTargets.some(l => l.opened.some(u => /raw\.githubusercontent\.com/.test(u))),
  };
  report.result = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  if (report.result !== 'PASS') process.exitCode = 1;
} catch (error) {
  report.error = String(error?.message || error).slice(0, 600);
  try { await shot('about-failure.png'); } catch {}
  process.exitCode = 1;
} finally {
  // Unpair this browser again.
  try { await evaluate(`fetch(${JSON.stringify((prefix || '') + '/api/auth/logout')},{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`); } catch {}
  fs.writeFileSync(`${out}/about.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  ws?.close(); chrome.kill('SIGTERM');
  for (const wait of pending.values()) clearTimeout(wait.timer);
}
