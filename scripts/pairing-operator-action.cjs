'use strict';

// This module runs only inside a disposable candidate, through a restricted
// operator transport. Its output is PRIVATE IPC, never a log or chat artifact.
async function action(input, dependencies) {
  const { Observer, sample, request, qrSvg, origin } = dependencies;
  const observer = new Observer(sample);
  const state = input.state || {};
  for (const key of ['armed', 'baseline', 'target']) observer[key] = state[key] || null;
  let pendingId = state.pendingId || null;
  let phase = state.phase || null;
  const pack = (evidence, display) => ({ evidence, display,
    state: { armed: observer.armed, baseline: observer.baseline, target: observer.target, pendingId, phase } });
  const removePending = async () => {
    if (pendingId) await request('DELETE', '/api/auth/pairing/' + encodeURIComponent(pendingId));
    pendingId = null;
  };
  if (input.command === 'probe') {
    const snapshot = await sample();
    return pack({ ok: true, phase: 'idle', counterAvailable: true,
      pendingCount: snapshot.pairings.length, sessionCount: snapshot.sessions.length, createsPairing: false });
  }
  if (input.command === 'stop') {
    await removePending(); observer.clear(); phase = null;
    return pack({ ok: true, phase: 'stopped', createsPairing: false });
  }
  if (['start-cancel', 'start-confirm'].includes(input.command)) {
    // Never replace a live observation silently.
    if (phase) return pack({ ok: false, reason: 'finish_or_stop_current_case' });
    await removePending();
    const armed = await observer.handle('arm');
    if (!armed.ok) return pack(armed);
    const invitation = await request('POST', '/api/auth/pairing', {
      label: 'HA phone', scopes: ['admin', 'client'], ttlMs: 300000,
    });
    pendingId = invitation.id;
    const baseline = await observer.handle('baseline');
    if (!baseline.ok) { await removePending(); return pack(baseline); }
    phase = input.command.slice(6);
    // HTTPS camera format matches the HA portal, and is not a browser action.
    const qr = origin + '/pair#code=' + encodeURIComponent(invitation.code);
    return pack(baseline, { origin, code: invitation.code, expiresAt: invitation.expiresAt, qrSvg: qrSvg(qr) });
  }
  if (['check-cancel', 'check-confirm'].includes(input.command)) {
    if (phase !== input.command.slice(6)) return pack({ ok: false, reason: 'wrong_case_phase' });
    const result = await observer.handle('after-' + phase);
    phase = null;
    return pack(result);
  }
  return pack({ ok: false, reason: 'unknown_command' });
}

module.exports = { action };
if (require.main === module) {
  (async () => {
    let raw = '';
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (raw.length > 1024 * 1024) throw Error('oversized_input');
    }
    const input = JSON.parse(raw);
    const { Observer, sampleLocal } = require('/opt/omb-addon/pairing-observer.cjs');
    const { qrSvg } = require('/opt/omb-addon/qr.cjs');
    const options = require('/data/options.json');
    const url = new URL(options.public_url);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('invalid_origin');
    const request = async (method, route, body) => {
      const response = await fetch('http://127.0.0.1:8799' + route, {
        method, headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000),
      });
      if (method === 'DELETE' && response.status === 404) return null;
      if (!response.ok) throw Error('backend_unavailable');
      return response.json();
    };
    process.stdout.write(JSON.stringify(await action(input, { Observer, sample: sampleLocal, request, qrSvg, origin: url.origin })));
  })().catch(() => { process.stderr.write('operator_action_unavailable\n'); process.exitCode = 1; });
}
