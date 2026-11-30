'use strict';
const { compareSnapshots, localSnapshot } = require('./pairing-audit.cjs');
const { isDeepStrictEqual: equal } = require('node:util');
const readline = require('node:readline');

class ObservationError extends Error {}
const reject = reason => { throw new ObservationError(reason); };
const byId = rows => new Map(rows.map(row => [row.id, row]));
const stableSessions = rows => rows.map(({ expiresAt, ...row }) => row);

class Observer {
  constructor(sample) { this.sample = sample; this.clear(); }
  clear() { this.armed = this.baseline = this.target = null; }
  async handle(command) {
    try {
      if (!['arm', 'baseline', 'after-cancel', 'after-confirm'].includes(command)) reject('unknown_command');
      const current = await this.sample();
      compareSnapshots(current.audit, current.audit);
      if (command === 'arm') {
        this.clear(); this.armed = current;
        return { ok: true, phase: 'armed', createsPairing: false, counterAvailable: true };
      }
      if (command === 'baseline') {
        if (!this.armed) reject('not_armed');
        if (compareSnapshots(this.armed.audit, current.audit).receivedExchangePosts !== 0) reject('exchange_before_baseline');
        const previous = byId(this.armed.pairings), now = byId(current.pairings);
        const added = current.pairings.filter(row => !previous.has(row.id));
        if (added.length !== 1 || [...previous].some(([id, row]) => !equal(row, now.get(id)))) reject('ambiguous_pairing_change');
        if (!equal(stableSessions(current.sessions), stableSessions(this.armed.sessions))) reject('sessions_changed_before_baseline');
        const target = added[0];
        if (!equal(target.scopes, ['admin', 'client']) || target.createdAt < this.armed.at) reject('not_a_new_ha_portal_pairing');
        if (target.expiresAt - current.at < 15000) reject('insufficient_pairing_lifetime');
        this.baseline = current; this.target = target;
        return { ok: true, phase: 'baseline', uniqueNewClientPairing: true, scopeMatchesHaPortal: true };
      }
      if (!this.baseline) reject('no_baseline');
      if (current.at < this.baseline.at || current.at >= Math.min(this.target.expiresAt - 5000, this.baseline.at + 300000)) reject('expired_or_outside_observation_window');
      const delta = compareSnapshots(this.baseline.audit, current.audit);
      if (command === 'after-cancel') {
        if (delta.receivedExchangePosts !== 0) reject('received_post_during_cancel');
        if (!equal(stableSessions(current.sessions), stableSessions(this.baseline.sessions)) || !equal(current.pairings, this.baseline.pairings)) reject('backend_changed_during_cancel');
      } else {
        if (delta.receivedExchangePosts !== 1) reject('positive_control_not_single_post');
        const previous = byId(this.baseline.sessions), now = byId(current.sessions);
        const added = current.sessions.filter(row => !previous.has(row.id));
        if (added.length !== 1 || [...previous.keys()].some(id => !now.has(id))) reject('ambiguous_session_change');
        for (const [id, row] of previous) {
          if (!equal(stableSessions([row]), stableSessions([now.get(id)]))) reject('previous_session_changed');
        }
        if (!equal(current.pairings, this.baseline.pairings.filter(row => row.id !== this.target.id))) reject('unexpected_pending_change');
        if (!equal(added[0].scopes, this.target.scopes) || added[0].createdAt < this.baseline.at || added[0].createdAt > current.at) reject('unexpected_new_session');
      }
      this.clear();
      return { ok: true, phase: command, receivedExchangePosts: delta.receivedExchangePosts,
        backendSetsMatch: true, scope: delta.scope, appDynamicEvidenceRequired: true,
        pairedPositiveControlRequired: command === 'after-cancel', phoneTestProven: false };
    } catch (error) {
      this.clear();
      return { ok: false, reason: error instanceof ObservationError ? error.message : 'observation_unavailable', requiresFreshWindow: true };
    }
  }
}

async function readRows(route, key) {
  const response = await fetch('http://127.0.0.1:8799' + route, { signal: AbortSignal.timeout(8000) });
  if (response.status !== 200) throw Error('unavailable');
  const rows = (await response.json())[key];
  if (!Array.isArray(rows)) throw Error('invalid_shape');
  const result = rows.map(row => {
    if (typeof row.id !== 'string' || !Number.isFinite(row.createdAt) || !Number.isFinite(row.expiresAt) ||
        !Array.isArray(row.scopes) || !row.scopes.every(scope => typeof scope === 'string')) throw Error('invalid_shape');
    return { id: row.id, createdAt: row.createdAt, expiresAt: row.expiresAt, scopes: [...row.scopes].sort() };
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (byId(result).size !== result.length) throw Error('duplicate_identity');
  return result;
}

async function sampleLocal() {
  const auditBefore = await localSnapshot();
  const read = async () => ({ sessions: await readRows('/api/auth/sessions', 'sessions'),
    pairings: await readRows('/api/auth/pairing', 'pairings') });
  const first = await read(), second = await read();
  const audit = await localSnapshot();
  if (compareSnapshots(auditBefore, audit).receivedExchangePosts !== 0 ||
      !equal(stableSessions(first.sessions), stableSessions(second.sessions)) || !equal(first.pairings, second.pairings)) {
    reject('unstable_snapshot');
  }
  return { ...second, audit, at: Date.now() };
}

module.exports = { Observer, sampleLocal };
if (require.main === module) {
  (async () => {
    const observer = new Observer(sampleLocal);
    const input = readline.createInterface({ input: process.stdin });
    const timer = setTimeout(() => { observer.clear(); input.close(); process.stdin.destroy(); }, 30 * 60000);
    console.log(JSON.stringify({ ready: true, armed: false, maxLifetimeSeconds: 1800 }));
    try {
      for await (const line of input) {
        if (line.trim() === 'stop') break;
        console.log(JSON.stringify(await observer.handle(line.trim())));
      }
    } finally { clearTimeout(timer); observer.clear(); input.close(); process.stdin.destroy(); }
  })().catch(() => { console.error('observer_unavailable'); process.exitCode = 1; });
}
