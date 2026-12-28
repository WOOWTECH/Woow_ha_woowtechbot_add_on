// Test branch only: waits (inside the add-on container) until the app answers /api/health and prints it.
import { setTimeout as sleep } from 'node:timers/promises';
const limit = Date.now() + Number(process.env.HEALTH_WAIT_S || 300) * 1000;
let last = 'no answer';
while (Date.now() < limit) {
  try {
    const r = await fetch('http://127.0.0.1:8799/api/health', { signal: AbortSignal.timeout(3000) });
    const text = await r.text();
    if (r.ok) { console.log(text); process.exit(0); }
    last = `status ${r.status}`;
  } catch (e) { last = String(e?.cause?.code || e?.message || e); }
  await sleep(1000);
}
console.log(JSON.stringify({ healthy: false, last }));
process.exit(1);
