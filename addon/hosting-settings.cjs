'use strict';
const { randomBytes } = require('node:crypto');

const HOSTING_PORT = 8788;
const HOSTING_API = `/api/cloud/services/hosting/v1`;

function hostingSettings(options, tokenFactory = () => randomBytes(32).toString('hex')) {
  const raw = options?.public_url;
  if (raw === undefined || raw === null || raw === '') return Object.freeze({ enabled: false });
  if (typeof raw !== 'string') throw new Error('public_url must be a string');
  let url;
  try { url = new URL(raw); } catch { throw new Error('public_url must be an http(s) origin without credentials, path, query or fragment'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || raw !== url.origin) {
    throw new Error('public_url must be an http(s) origin without credentials, path, query or fragment');
  }
  // A published app URL is handed to other devices and can contain active HTML.
  // Keep publication off for clear-text LAN origins; pairing still works there.
  if (url.protocol !== 'https:') return Object.freeze({ enabled: false });
  const token = tokenFactory();
  if (typeof token !== 'string' || token.length < 32) throw new Error('hosting token generator returned a weak token');
  const root = `http://127.0.0.1:${HOSTING_PORT}`;
  return Object.freeze({
    enabled: true,
    root,
    healthPath: `${HOSTING_API}/apps`,
    token,
    appEnv: Object.freeze({ OMB_CLOUD_HOSTING_URL: `${root}${HOSTING_API}`, OMB_CLOUD_HOSTING_TOKEN: token,
      WOOWTECHBOT_HOSTING_INTERNAL_URL: root }),
    relayEnv: Object.freeze({ WOOWTECHBOT_HOSTING_PORT: String(HOSTING_PORT),
      WOOWTECHBOT_HOSTING_DATA: '/data/.woowtechbot-hosting', WOOWTECHBOT_HOSTING_PUBLIC_URL: url.origin,
      WOOWTECHBOT_HOSTING_TOKEN: token }),
  });
}

module.exports = { HOSTING_API, HOSTING_PORT, hostingSettings };
