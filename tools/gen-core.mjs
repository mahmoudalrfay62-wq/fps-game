// gen-core.mjs — builds the service worker's CORE precache list from what the page
// actually imports. Hand-maintaining that list is what dropped rifle.js, rig.js, loco.js,
// motion.js and animated-rifle.glb out of the cache and broke the game offline.
//
// Run by tools/build.sh before stamping sw.js. Never edit CORE by hand.
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { dirname, resolve, relative, posix } from 'path';

const ROOT = resolve(process.argv[2] || '.');
const SW = resolve(ROOT, 'sw.js');

// import map from index.html: bare specifier -> real path
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
const map = {};
const im = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
if (im) Object.assign(map, JSON.parse(im[1]).imports || {});

const rel = p => './' + posix.normalize(relative(ROOT, p).split('\\').join('/'));

function resolveSpec(spec, fromFile) {
  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    return resolve(dirname(fromFile), spec);
  }
  if (map[spec]) return resolve(ROOT, map[spec]);
  // longest matching prefix (three/addons/ -> ./assets/lib/jsm/)
  let best = null;
  for (const k of Object.keys(map)) if (k.endsWith('/') && spec.startsWith(k) && (!best || k.length > best.length)) best = k;
  if (best) return resolve(ROOT, map[best] + spec.slice(best.length));
  return null;
}

const jsFiles = new Set();
const queue = [];
const seen = new Set();

// every module script the page loads
for (const m of html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)) queue.push(resolve(ROOT, m[1]));

const importRe = /(?:^|[^\w$])(?:import|export)\s+(?:[^'"();]*?\sfrom\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

while (queue.length) {
  const f = queue.shift();
  if (!f || seen.has(f) || !existsSync(f)) continue;
  seen.add(f);
  if (f.endsWith('.js') || f.endsWith('.mjs')) jsFiles.add(f);
  if (!/\.(js|mjs)$/.test(f)) continue;
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(importRe)) {
    const spec = m[1] || m[2];
    if (!spec) continue;
    const r = resolveSpec(spec, f);
    if (r) queue.push(r);
  }
}

// Assets: anything the code points at under ./assets/. Two shapes are used in this repo:
// a full path in one string, or a base ('const A = "./assets/"') plus a short relative one.
const assetRe = /['"]([A-Za-z0-9_@\-./]*\.(?:glb|gltf|bin|png|jpg|jpeg|webp|hdr|mp3|ogg|wav|json|css|wasm|js))['"]/g;
const bases = new Set();
const assets = new Set();
const allSources = [...jsFiles].map(f => [f, readFileSync(f, 'utf8')]);
for (const [, src] of allSources) {
  for (const m of src.matchAll(/=\s*['"](\.\/assets\/[^'"]*)['"]/g)) bases.add(m[1]);
  if (/'\.\/assets\/'/.test(src)) bases.add('./assets/');
}
const lazy = /models\/map-[A-Za-z0-9_-]+\.glb$/;   // maps load on demand, prefetched separately
for (const [, src] of allSources) {
  for (const m of src.matchAll(assetRe)) {
    const p = m[1];
    let cand = null;
    if (p.startsWith('./assets/')) cand = p;
    else if (!p.startsWith('.') && !p.startsWith('/')) {
      for (const b of bases) {
        const c = b.endsWith('/') ? b + p : b + '/' + p;
        if (existsSync(resolve(ROOT, c))) { cand = c; break; }
      }
    }
    if (!cand) continue;
    const abs = resolve(ROOT, cand);
    if (!existsSync(abs)) continue;
    const r = rel(abs);
    if (lazy.test(r)) continue;
    assets.add(r);
  }
}
for (const p of [resolve(ROOT, 'index.html'), resolve(ROOT, 'src/style.css')]) {
  if (existsSync(p)) assets.add(rel(p));
}
// every module in src/, imported or not: a file that is not imported yet is still one
// edit away from being imported, and a CORE that lags that edit breaks the offline game.
import { readdirSync } from 'fs';
for (const f of readdirSync(resolve(ROOT, 'src'))) {
  if (/\.(js|mjs|css)$/.test(f)) { jsFiles.add(resolve(ROOT, 'src', f)); }
}

const all = ['.', ...new Set([...assets].sort()), ...new Set([...jsFiles].map(rel).sort())];
const uniq = [...new Set(all)];

const lines = [];
let line = ' ';
for (const p of uniq) {
  const item = ` '${p}',`;
  if ((line + item).length > 96) { lines.push(line); line = ' '; }
  line += item;
}
if (line.trim()) lines.push(line);

const block = `const CORE = [\n${lines.join('\n').replace(/, /g, ', ').replace(/,([\s\S]*)$/, ',$1')}\n];`;
const sw = readFileSync(SW, 'utf8');
const out = sw.replace(/const CORE = \[[\s\S]*?\];/, block);
if (out === sw && !/const CORE = \[\n/.test(sw)) { console.error('gen-core: CORE block not found in sw.js'); process.exit(1); }
writeFileSync(SW, out);
console.log(`gen-core: ${uniq.length} entries (${jsFiles.size} modules, ${uniq.length - jsFiles.size - 1} assets)`);
