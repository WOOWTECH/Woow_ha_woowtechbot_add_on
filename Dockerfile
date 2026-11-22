ARG TOOLS_IMAGE
FROM ${TOOLS_IMAGE}
ARG BUILD_VERSION
USER root
RUN test -n "$BUILD_VERSION"
RUN groupadd --system woow-mcp && \
    useradd --system --gid woow-mcp --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin woow-mcp
COPY addon/launcher.cjs addon/ingress-path.cjs addon/supervisor.cjs addon/llm-gw.mjs /opt/omb-addon/
COPY addon/hosting-settings.cjs addon/hosting-relay.mjs /opt/omb-addon/
COPY addon/auth-cache.cjs addon/publication-settings.cjs addon/published-edge.cjs /opt/omb-addon/
COPY addon/admin-email.cjs addon/ha-admin.cjs addon/pairing-portal.cjs addon/qr.cjs /opt/omb-addon/
COPY addon/mail-settings.cjs /opt/omb-addon/
COPY addon/managed-mcp.cjs addon/odoo-mcp-settings.cjs addon/odoo-mcp-readonly.mjs /opt/omb-addon/
COPY addon/pairing-ui /opt/omb-addon/pairing-ui
COPY addon/vendor /opt/omb-addon/vendor
COPY LICENSE NOTICE CHANGES.md /usr/share/doc/woowtechbot/
# HA's container cannot create Chrome's nested user namespaces. The app still
# drops to maus; Docker/Supervisor provide the isolation boundary for Chromium.
ENV OMB_COMPOSIO_BROKER=off OMB_DISABLE_ANNOUNCEMENTS=1 DISABLE_AUTOUPDATER=1 \
    OMB_BROWSER_SANDBOX=0
LABEL io.hass.type="addon" io.hass.arch="amd64" io.hass.name="woowtechbot" \
      io.hass.version="${BUILD_VERSION}" org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.licenses="Apache-2.0"
CMD ["node", "/opt/omb-addon/supervisor.cjs"]
