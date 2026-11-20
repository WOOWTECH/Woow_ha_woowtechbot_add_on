ARG TOOLS_IMAGE
FROM ${TOOLS_IMAGE}
USER root
COPY addon/launcher.cjs addon/ingress-path.cjs addon/supervisor.cjs addon/llm-gw.mjs /opt/omb-addon/
COPY LICENSE NOTICE CHANGES.md /usr/share/doc/woowtechbot/
ENV OMB_COMPOSIO_BROKER=off OMB_DISABLE_ANNOUNCEMENTS=1 DISABLE_AUTOUPDATER=1
LABEL io.hass.type="addon" io.hass.arch="amd64" io.hass.name="woowtechbot" \
      org.opencontainers.image.licenses="Apache-2.0"
CMD ["node", "/opt/omb-addon/supervisor.cjs"]
