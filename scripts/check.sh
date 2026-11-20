#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$root"
export OMB_TEST_SOURCE="${1:?supply unmodified pinned OSS source}"
test -f "$OMB_TEST_SOURCE/package.json"
node --check addon/launcher.cjs
node --check addon/supervisor.cjs
node addon/test-proxy.cjs
node --test addon/test-ingress-path.cjs addon/test-gateway.mjs frontend/test-transform.mjs
node --experimental-strip-types --test frontend/test-runtime.mjs
python3 -m unittest discover -s patches -p 'test_*.py'
python3 -m py_compile scripts/prepare-source.py
bash -n scripts/build.sh
bash -n scripts/verify-image.sh
bash -n scripts/test-candidate-browser.sh
bash -n scripts/test-candidate-lifecycle.sh
node --check scripts/test-candidate-browser.mjs
node --check scripts/test-candidate-lifecycle.mjs
node --check scripts/fixtures/simulated-supervisor.mjs
for test in toolchain/tests/*.sh; do bash -n "$test"; done
