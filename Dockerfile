ARG TOOLS_IMAGE
ARG APP_IMAGE
FROM ${APP_IMAGE} AS app
FROM ${TOOLS_IMAGE}
ARG BUILD_VERSION
USER root
RUN test -n "$BUILD_VERSION"
RUN apt-get update && apt-get install -y --no-install-recommends \
    espeak-ng=1.51+dfsg-10+deb12u2 espeak-ng-data=1.51+dfsg-10+deb12u2 libespeak-ng1=1.51+dfsg-10+deb12u2 && \
    rm -rf /var/lib/apt/lists/*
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
    test -f /app/dist-server/document-xlsx.py && \
    test -f /app/dist-server/file-render-documents.py && test -f /app/dist-server/file-render-video.py && \
    command -v espeak-ng && test -d /usr/lib/x86_64-linux-gnu/espeak-ng-data
RUN groupadd --system woow-mcp && \
    useradd --system --gid woow-mcp --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin woow-mcp
COPY addon/launcher.cjs addon/ingress-path.cjs addon/supervisor.cjs addon/llm-gw.mjs addon/child-env.cjs /opt/omb-addon/
COPY addon/hosting-settings.cjs addon/hosting-relay.mjs /opt/omb-addon/
COPY addon/auth-cache.cjs addon/publication-settings.cjs addon/published-edge.cjs /opt/omb-addon/
COPY addon/admin-email.cjs addon/ha-admin.cjs addon/pairing-portal.cjs addon/qr.cjs /opt/omb-addon/
COPY addon/mail-settings.cjs /opt/omb-addon/
COPY addon/android-push-settings.cjs addon/server-name.cjs /opt/omb-addon/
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
