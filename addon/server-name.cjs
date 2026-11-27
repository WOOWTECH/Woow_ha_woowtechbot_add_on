'use strict';

// The server's name in the sign-in page title and the phone apps, as on PaaS. Without it the app
// falls back to the container hostname (local-woowtechbot on HA). The Podman edition passes its
// own WTB_SERVER_NAME through as OMB_SERVER_NAME, which wins.
const DEFAULT_SERVER_NAME = 'woowtechbot';

function serverName(env) {
  return (env.OMB_SERVER_NAME || '').trim() || DEFAULT_SERVER_NAME;
}

module.exports = { DEFAULT_SERVER_NAME, serverName };
