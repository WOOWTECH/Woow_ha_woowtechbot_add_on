ARG TOOLS_IMAGE
ARG APP_IMAGE
ARG HERMES_IMAGE
FROM ${APP_IMAGE} AS app
# Hermes Agent (Nous Research): the official image, pinned in source.lock.json.
# Its install is staged whole except the browser package; see hermes-payload.py.
FROM ${HERMES_IMAGE} AS hermes
USER root
COPY addon/hermes/hermes-payload.py /opt/woowtechbot-build/hermes-payload.py
RUN /opt/hermes/tools/python-3.14.9+20261021-linux-x64/bin/python3.14 -I /opt/woowtechbot-build/hermes-payload.py /opt/hermes /opt/hermes-payload
FROM ${TOOLS_IMAGE}
ARG BUILD_VERSION
USER root
RUN test -n "$BUILD_VERSION"
# The Hermes engine (`hermes acp`): read-only, outside /data. It comes before the
# application so a release that keeps the same Hermes reuses this large layer.
COPY --from=hermes /opt/hermes-payload /opt/hermes
COPY addon/hermes/hermes-launcher.sh /usr/local/bin/hermes
# Managed settings (root-owned): Hermes keeps to its own logins and never borrows Claude Code's or Codex's.
COPY addon/hermes/hermes-managed-config.yaml /etc/hermes/config.yaml
# The first run seeds a Hermes home; a tmpfs keeps that out of the image.
RUN --mount=type=tmpfs,target=/var/tmp/hermes-check chmod 0755 /usr/local/bin/hermes /etc/hermes && \
    chmod 0644 /etc/hermes/config.yaml && \
    HOME=/var/tmp/hermes-check HERMES_HOME=/var/tmp/hermes-check PYTHONDONTWRITEBYTECODE=1 hermes --version
# The heavy tools base can be reused across releases. Replace its application
# with the OSS build for this source.lock.json so patches always reach /app.
RUN rm -rf /app/dist-server /app/dist /app/skills
COPY --from=app --chown=maus:maus /app/dist-server /app/dist-server
COPY --from=app --chown=maus:maus /app/dist /app/dist
COPY --from=app --chown=maus:maus /app/skills /app/skills
# The PaaS document_read readers look for /opt/woowtechbot/conda; HA installs
# the same locked conda environment at /opt/omb-tools.
RUN mkdir -p /opt/woowtechbot && ln -s /opt/omb-tools /opt/woowtechbot/conda && \
    test -x /opt/woowtechbot/conda/bin/pdftotext && test -x /usr/bin/prlimit && \
    /opt/woowtechbot/conda/bin/python3 -I -c 'import openpyxl' && \
    test -f /app/dist-server/document-xlsx.py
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
# A first Hermes session took 18 s on a Celeron J6412 HA host; upstream's 15 s
# model-list limit would drop its whole catalog there.
ENV OMB_COMPOSIO_BROKER=off OMB_DISABLE_ANNOUNCEMENTS=1 DISABLE_AUTOUPDATER=1 \
    OMB_BROWSER_SANDBOX=0 HERMES_ACP_MODELS_TIMEOUT_MS=60000
LABEL io.hass.type="addon" io.hass.arch="amd64" io.hass.name="woowtechbot" \
      io.hass.version="${BUILD_VERSION}" org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.licenses="Apache-2.0"
CMD ["node", "/opt/omb-addon/supervisor.cjs"]
