#!/bin/sh
# Build the shippable zip.
#   1. regenerates the service worker CORE list from what the page actually imports
#   2. drops the desert model (see BUILD.md)
#   3. stamps sw.js with a fresh BUILD token so old caches are dropped on activate
#   4. refuses to write a zip over the size ceiling
set -e
cd "$(dirname "$0")/.."
CEILING=21000000
TOKEN=$(date +%Y%m%d-%H%M%S)
OUT=${1:-fps-build.zip}
TMP=$(mktemp -d)

node tools/gen-core.mjs .

cp -r index.html sw.js src assets SOURCES.md BUILD.md "$TMP"/
mkdir -p "$TMP"/tools
cp tools/build.sh tools/gen-core.mjs tools/bake-spawns.mjs "$TMP"/tools/

# the desert map is glb-only, 4.09 MB, and already compressed as far as it goes: it does not
# fit the ceiling, so it is not in the archive and not in the picker.
rm -f "$TMP"/assets/models/map-desert.glb
rm -rf "$TMP"/assets/raw

# bake the per-map spawns into src/spawns.js (skipped when it is newer than the sources)
[ -n "$SKIP_BAKE" ] || node tools/bake-spawns.mjs "$TMP" --force

# the bake added a file, so the CORE list is regenerated before the stamp
node tools/gen-core.mjs "$TMP"

sed -i "s/^const BUILD = '.*';/const BUILD = '$TOKEN';/" "$TMP"/sw.js
grep -q "const BUILD = '$TOKEN';" "$TMP"/sw.js || { echo "stamp failed"; exit 1; }
rm -f "$OUT"
(cd "$TMP" && zip -qr - . ) > "$OUT"
rm -rf "$TMP"

BYTES=$(wc -c < "$OUT")
echo "built $OUT token=$TOKEN bytes=$BYTES ceiling=$CEILING"
if [ "$BYTES" -gt "$CEILING" ]; then
  echo "OVER CEILING by $((BYTES - CEILING)) bytes - not shippable"
  exit 2
fi
