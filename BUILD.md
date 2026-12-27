# Build

The game is a static site: `index.html`, `sw.js`, `src/`, `assets/`. There is no bundler and no
framework. This folder ships the two scripts that produce the archive so anyone can reproduce it.

## Command

    sh tools/build.sh [output.zip]

It does four things, in this order:

1. `node tools/gen-core.mjs .` rewrites the `CORE` list in `sw.js` from the import graph of the
   page: every module the page actually loads, every file those modules point at, and every
   module in `src/` whether or not it is imported yet. That list used to be hand-written and it
   silently lost `rifle.js`, `rig.js`, `loco.js`, `motion.js` and `animated-rifle.glb`, which
   broke the game offline for anyone loading it from the service worker cache. Never edit `CORE`
   by hand; run the generator.
2. Copies the runtime files into a temp folder and deletes `assets/models/map-desert.glb`.
   That model is glb-only and 4.09 MB, it does not fit the ceiling, and it is already compressed
   as far as it goes, so the desert map is not offered.
3. Stamps `const BUILD = '<timestamp>'` into `sw.js`, which changes the cache name and drops
   every older cache on activate.
4. Zips the folder and **fails the build if the archive is over the ceiling**.

## Size ceiling

**21,000,000 bytes.** Not 18 MB, not 18 MiB. Enforced by `tools/build.sh`, which exits non-zero
and prints the overage rather than writing a zip that would be rejected.

## What is in the archive

Every visible asset is a downloaded, authored file with its URL and licence recorded in
`SOURCES.md` and `assets/manifest.json`. No procedural art, no generated images, no placeholders.

The two city maps (`map-tokyo.glb`, `map-highway.glb`) are not precached by the service worker.
They load the first time that map is chosen and are fetched into the cache in the background once
the menu is up, so a guest on a hotspot still gets every map without a first-load download of
every map.

## Compression

Models are meshopt or draco compressed, textures are webp, both decoded in the browser by the
vendored decoders under `assets/lib/jsm/libs/`. `map-highway.glb` uses draco
(`KHR_draco_mesh_compression`); everything else uses meshopt (`EXT_meshopt_compression`). If a
model fails to decode the game loses that map, so any change to these files has to be checked by
loading the map in the browser, not by trusting the file size.
