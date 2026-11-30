'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const ROUTES = Object.freeze(['/api/auth/pair', '/api/pair']);
const ENTRIES = Object.freeze(['public', 'ingress']);

function createPairingAudit() {
  const generation = randomUUID();
  const startedAt = Date.now();
  const counts = Object.fromEntries(ENTRIES.map(entry => [entry,
    Object.fromEntries(ROUTES.map(route => [route, 0]))]));
  let overflow = false;
  return {
    observe(req, entry) {
      if (req.method !== 'POST' || !ENTRIES.includes(entry)) return;
      let route;
      try { route = new URL(req.url, 'http://localhost').pathname; } catch { return; }
      if (!ROUTES.includes(route)) return;
      if (counts[entry][route] === Number.MAX_SAFE_INTEGER) overflow = true;
      else counts[entry][route]++;
    },
    snapshot() {
      return { schemaVersion: 1, generation, startedAt, observedAt: Date.now(), overflow,
        counts: structuredClone(counts) };
    },
  };
}

function createAuditServer(audit) {
  return http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    if (req.method !== 'GET' || req.url !== '/snapshot') {
      res.writeHead(404); res.end('{"error":"not_found"}'); return;
    }
    res.end(JSON.stringify(audit.snapshot()));
  });
}

function readSnapshot(socketPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath, path: '/snapshot', agent: false }, res => {
      let body = '';
      res.on('data', part => {
        body += part;
        if (body.length > 4096) req.destroy(new Error('invalid_snapshot'));
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw Error('snapshot_unavailable');
          const result = JSON.parse(body);
          validate(result);
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('snapshot_unavailable')));
    req.on('error', reject);
  });
}

function validate(value) {
  if (value?.schemaVersion !== 1 || typeof value.generation !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(value.generation) || value.overflow !== false ||
      !Number.isSafeInteger(value.startedAt) || !Number.isSafeInteger(value.observedAt)) {
    throw Error('invalid_snapshot');
  }
  for (const entry of ENTRIES) for (const route of ROUTES) {
    const count = value.counts?.[entry]?.[route];
    if (!Number.isSafeInteger(count) || count < 0) throw Error('invalid_snapshot');
  }
}

function compareSnapshots(before, after) {
  validate(before); validate(after);
  if (before.generation !== after.generation || before.startedAt !== after.startedAt ||
      after.observedAt < before.observedAt) throw Error('observation_interrupted');
  const byEntry = {};
  let total = 0;
  for (const entry of ENTRIES) {
    byEntry[entry] = {};
    for (const route of ROUTES) {
      const delta = after.counts[entry][route] - before.counts[entry][route];
      if (delta < 0) throw Error('counter_decreased');
      byEntry[entry][route] = delta;
      total += delta;
    }
  }
  if (!Number.isSafeInteger(total)) throw Error('counter_overflow');
  return { schemaVersion: 1, uninterrupted: true, receivedExchangePosts: total, byEntry,
    scope: 'ha_public_and_ingress_edges', provesAppDidNotSend: false };
}

async function localSnapshot() {
  const candidates = fs.readdirSync('/tmp', { withFileTypes: true })
    .filter(item => item.isDirectory() && item.name.startsWith('omb-edge-'))
    .map(item => path.join('/tmp', item.name, 'pairing-audit.sock'))
    .filter(file => { try { return fs.lstatSync(file).isSocket(); } catch { return false; } });
  if (candidates.length !== 1) throw Error('audit_socket_not_unique');
  return readSnapshot(candidates[0]);
}

module.exports = { createPairingAudit, createAuditServer, readSnapshot, compareSnapshots, localSnapshot };

if (require.main === module) {
  (async () => {
    if (process.argv[2] === 'snapshot' && process.argv.length === 3) {
      console.log(JSON.stringify(await localSnapshot()));
    } else if (process.argv[2] === 'compare' && process.argv.length === 5) {
      const [before, after] = process.argv.slice(3).map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
      console.log(JSON.stringify(compareSnapshots(before, after)));
    } else throw Error('usage: pairing-audit.cjs snapshot | compare BEFORE AFTER');
  })().catch(() => { console.error('pairing_audit_unavailable'); process.exitCode = 1; });
}
