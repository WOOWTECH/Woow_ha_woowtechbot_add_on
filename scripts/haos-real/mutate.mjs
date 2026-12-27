// Test branch only: inside the add-on container (loopback API). `change` makes a change after the Supervisor backup
// (a new bot and a different profile text); `check BOT_ID` confirms the restore took both back.
const base = 'http://127.0.0.1:8799';
const CHANGED = 'changed after the Supervisor backup';
async function j(method, path, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status}`);
  return t ? JSON.parse(t) : {};
}
const mode = process.argv[2] || 'change';
if (mode === 'change') {
  const { bot } = await j('POST', '/api/bots', { name: `After backup ${Date.now()}` });
  await j('PATCH', '/api/config', { profile: { aboutMe: CHANGED } });
  const cfg = await j('GET', '/api/config');
  console.log(JSON.stringify({ ok: cfg.profile?.aboutMe === CHANGED, botId: bot.id }));
} else {
  const id = process.argv[3];
  const { bots } = await j('GET', '/api/bots');
  const cfg = await j('GET', '/api/config');
  const result = { afterBackupBotGone: !bots.some(b => b.id === id), profileBackToBackupValue: cfg.profile?.aboutMe !== CHANGED, bots: bots.length };
  result.ok = result.afterBackupBotGone && result.profileBackToBackupValue;
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
