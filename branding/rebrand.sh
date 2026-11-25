#!/bin/sh
# woowtechbot rebrand of an OpenMausBot source tree: language catalogs, their source hashes, code copies of rebranded
# strings, shared/settings-places.ts and the app icons. Run it after the numbered patches (see series) and after
# `pnpm install` (it regenerates a file from TypeScript that imports lucide-react). Needs node 24. Idempotent.
# Usage: rebrand.sh <src-root>
set -eu
if [ "$#" -ne 1 ] || [ ! -f "$1/package.json" ]; then
  echo "usage: $0 <OpenMausBot source root>" >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
exec node "$here/rebrand/rebrand.mjs" "$(cd "$1" && pwd)"
