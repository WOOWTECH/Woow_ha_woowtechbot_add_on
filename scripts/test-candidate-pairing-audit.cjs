'use strict';
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const auditPath = '/opt/omb-addon/pairing-audit.cjs';
const { compareSnapshots } = require(auditPath);
const { Observer, sampleLocal } = require('/opt/omb-addon/pairing-observer.cjs');
const report = { scope: 'network-none synthetic HA candidate', phoneTested: false, checks: {} };
const check = (name, value) => { report.checks[name] = Boolean(value); assert(value, name); };
const sample = () => JSON.parse(execFileSync(process.execPath, [auditPath, 'snapshot'], { encoding: 'utf8' }));
async function api(port, method, path, body) {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function invite() {
  const r = await api(8799, 'POST', '/api/auth/pairing', {
    scopes: ['admin', 'client'], label: 'Isolated audit fixture', ttlMs: 60000, tokenTtlMs: 60000,
  });
  assert(r.status >= 200 && r.status < 300, 'fixture_invitation_failed');
  return r.body;
}
(async () => {
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { ready = (await api(8799, 'GET', '/api/health')).status === 200; } catch {}
      if (ready) break;
      await delay(300);
    }
    check('server_ready', ready);
    const observer = new Observer(sampleLocal);
    check('observer_arms_without_creating_pairing', (await observer.handle('arm')).ok);
    const before = sample();
    let first = await invite();
    check('observer_baseline_with_new_invitation', (await observer.handle('baseline')).ok);
    const sessionsBefore = (await api(8799, 'GET', '/api/auth/sessions')).body.sessions.map(x => x.id).sort();
    await api(8080, 'GET', '/api/auth/session');
    const idle = sample();
    check('idle_and_owner_invitation_zero_received_posts', compareSnapshots(before, idle).receivedExchangePosts === 0);
    const pending = (await api(8799, 'GET', '/api/auth/pairing')).body.pairings;
    check('idle_invitation_still_pending', pending.some(x => x.id === first.id));
    check('idle_session_set_unchanged', JSON.stringify(sessionsBefore) === JSON.stringify(
      (await api(8799, 'GET', '/api/auth/sessions')).body.sessions.map(x => x.id).sort()));
    const cancel = await observer.handle('after-cancel');
    check('joint_observer_idle_zero_posts_and_sets_match', cancel.ok && cancel.receivedExchangePosts === 0 && cancel.backendSetsMatch);
    check('observer_still_requires_app_and_positive_control', cancel.appDynamicEvidenceRequired && cancel.pairedPositiveControlRequired && !cancel.phoneTestProven);
    check('observer_fresh_positive_control_arm', (await observer.handle('arm')).ok);
    first = await invite();
    check('observer_positive_control_baseline', (await observer.handle('baseline')).ok);
    const success = await api(8080, 'POST', '/api/auth/pair', { code: first.code, label: 'Synthetic audit' });
    check('actual_auth_pair_exchange_succeeded', success.status === 200 && typeof success.body?.token === 'string');
    const redeemed = sample();
    check('positive_control_exactly_one_received_post', compareSnapshots(idle, redeemed).receivedExchangePosts === 1);
    check('auth_pair_path_counted', compareSnapshots(idle, redeemed).byEntry.public['/api/auth/pair'] === 1);
    const confirm = await observer.handle('after-confirm');
    check('joint_observer_successful_positive_control', confirm.ok && confirm.receivedExchangePosts === 1 && confirm.backendSetsMatch);
    const reused = await api(8080, 'POST', '/api/auth/pair', { code: first.code });
    check('used_code_rejected', reused.status === 401);
    const afterReuse = sample();
    check('rejected_reuse_also_counted', compareSnapshots(redeemed, afterReuse).receivedExchangePosts === 1);
    const second = await invite();
    const alias = await api(8080, 'POST', '/api/pair', { code: second.code, label: 'Synthetic alias audit' });
    check('actual_alias_exchange_succeeded', alias.status === 200 && typeof alias.body?.token === 'string');
    const afterAlias = sample();
    check('alias_path_counted', compareSnapshots(afterReuse, afterAlias).byEntry.public['/api/pair'] === 1);
    const ingress = await api(8099, 'POST', '/api/auth/pair', { code: 'invalid-synthetic-fixture' });
    check('untrusted_ingress_rejected', ingress.status === 403);
    const final = sample();
    const delta = compareSnapshots(before, final);
    check('denied_ingress_also_counted', delta.byEntry.ingress['/api/auth/pair'] === 1);
    check('four_received_posts_total', delta.receivedExchangePosts === 4);
    const publicRead = await api(8080, 'GET', '/snapshot');
    check('audit_snapshot_not_public', publicRead.body?.schemaVersion !== 1);
    const auditSocket = fs.readdirSync('/tmp').filter(x => x.startsWith('omb-edge-'))
      .map(x => `/tmp/${x}/pairing-audit.sock`).find(x => fs.existsSync(x));
    check('private_socket_permissions', Boolean(auditSocket) && (fs.statSync(auditSocket).mode & 0o777) === 0o600);
    const encoded = JSON.stringify(final);
    check('snapshot_excludes_credentials', ![first.code, second.code, success.body.token, alias.body.token,
      success.body.session?.id].filter(Boolean).some(value => encoded.includes(value)));
    report.delta = delta;
    report.complete = true;
  } catch (error) {
    report.complete = false;
    report.failure = Object.entries(report.checks).find(([, value]) => !value)?.[0] || 'fixture_failed';
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync('/results/pairing-audit.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
})();
