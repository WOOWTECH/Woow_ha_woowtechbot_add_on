'use strict';

function mailSettings(options, inherited = {}) {
  const rawUrl = options.signin_relay_url ?? inherited.OMB_SIGNIN_RELAY_URL ?? '';
  const rawToken = options.signin_relay_token ?? inherited.OMB_SIGNIN_RELAY_TOKEN ?? '';
  if (typeof rawUrl !== 'string' || typeof rawToken !== 'string') throw new Error('signin relay: settings must be text');
  const url = rawUrl.trim(), token = rawToken.trim();
  if (!url && !token) return { enabled: Boolean(inherited.OMB_SIGNIN_SMTP_URL?.trim()), env: {
    OMB_SIGNIN_RELAY_URL: '', OMB_SIGNIN_RELAY_TOKEN: '',
  } };
  if (!url || !token) throw new Error('signin relay: supply both the service URL and its dedicated token');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('signin relay: invalid service URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname !== '/api/woowtechbot/signin-mail') throw new Error('signin relay: use the HTTPS sign-in mail endpoint without credentials or query');
  const tokenPattern = /^(?:wtb1|wtbha1)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/;
  if (!tokenPattern.test(token)) {
    throw new Error('signin relay: invalid dedicated token format');
  }
  return { enabled: true, env: {
    OMB_SIGNIN_RELAY_URL: parsed.href, OMB_SIGNIN_RELAY_TOKEN: token,
    OMB_SIGNIN_SMTP_URL: '', OMB_SIGNIN_SMTP_FROM: '',
  } };
}
module.exports = { mailSettings };
