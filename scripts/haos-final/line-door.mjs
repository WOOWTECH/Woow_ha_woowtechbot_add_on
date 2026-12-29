// Test branch only (test/haos-final-image-20261228): the 0.1.10 LINE channel inside the installed add-on, no LINE account.
// Runs in the add-on container (steps.sh line). Through the add-on's own 8080 edge, which sends /hooks/ to the webhook
// receiver's socket: POST /hooks/line/<unknown 32-hex address> with no x-line-signature answers 404 "Unknown LINE channel"
// (patch 0039 server/host/line-host.ts: an unknown address is refused before the signature is read); GET answers 405.
// A short address (not 20-64 word characters) is no LINE address and must not get the LINE answer. The server bundle
// carries the door's answers, the app bundle the LINE card's translation keys and the zh-TW "no public https" line.
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const base = 'http://127.0.0.1:8080';
const call = async (method, path, body) => {
  try {
    const r = await fetch(base + path, { method, body, headers: body ? { 'content-type': 'application/json' } : {}, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, error: json?.error ?? null, body_head: text.slice(0, 160) };
  } catch (error) { return { status: 0, error: String(error).slice(0, 160) }; }
};
const address = randomBytes(16).toString('hex');
const unknown = await call('POST', `/hooks/line/${address}`, '{"destination":"Uhaos","events":[]}');
const get = await call('GET', `/hooks/line/${address}`);
const short = await call('POST', '/hooks/line/abc', '{}');

function find(root, needles) {
  const found = Object.fromEntries(needles.map(n => [n, false]));
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name); const s = statSync(p);
      if (s.isDirectory()) { walk(p); continue; }
      if (!/\.(m?js|cjs|json)$/.test(name) || s.size > 64 * 1024 * 1024) continue;
      const text = readFileSync(p, 'utf8');
      for (const n of needles) if (!found[n] && text.includes(n)) found[n] = p.slice(root.length + 1);
    }
  };
  try { walk(root); } catch (error) { return { error: String(error).slice(0, 160), found }; }
  return { found };
}
const zh = '這台伺服器沒有公開的 https 網址';
const zhEscaped = JSON.stringify(zh).slice(1, -1).replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const server = find('/app/dist-server', ['Unknown LINE channel', 'LINE deliveries are POST requests', 'x-line-signature']);
const app = find('/app/dist', ['botLine.issue.address', 'botLine.title', zh, zhEscaped]);

const checks = {
  unknown_address_404: unknown.status === 404 && unknown.error === 'Unknown LINE channel',
  get_405: get.status === 405 && get.error === 'LINE deliveries are POST requests',
  short_address_not_line: short.status !== 0 && short.error !== 'Unknown LINE channel',
  server_bundle_has_line_door: Object.values(server.found).every(Boolean),
  app_bundle_has_line_card: Boolean(app.found['botLine.issue.address'] && app.found['botLine.title']),
  app_bundle_has_zh_line: Boolean(app.found[zh] || app.found[zhEscaped]),
};
const result = Object.values(checks).every(v => v === true) ? 'PASS' : 'FAIL';
console.log(JSON.stringify({ result, checks, responses: { unknown, get, short }, server, app }, null, 1));
process.exit(result === 'PASS' ? 0 : 1);
