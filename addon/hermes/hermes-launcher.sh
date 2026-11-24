#!/bin/sh
# Hermes Agent as the woowtechbot image installs it: read-only under /opt/hermes, its state in $HERMES_HOME
# (default ~/.hermes on the /data volume). The tool store is the image's own; updates come with the image.
export HERMES_RUNTIME_DIR="${HERMES_RUNTIME_DIR:-/opt/hermes/tools}"
export HERMES_PYTHON="${HERMES_PYTHON:-/opt/hermes/.venv/bin/python}"
exec /opt/hermes/.venv/bin/hermes "$@"
