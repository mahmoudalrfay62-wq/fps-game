// sw.js — the game has to open with no internet at all, because on a phone hotspot the
// guest loads it from this cache, not from the network.
// BUILD is rewritten by tools/build.sh on every build, so a new publish always gets a
// fresh cache and the old one is deleted on activate. Never ship this file with a stale BUILD.
const BUILD = '20261228-013726';
const CACHE = 'dust-fps-' + BUILD;
const CORE = [
  '.', './assets/audio/footstep_concrete_000.ogg', './assets/audio/footstep_concrete_001.ogg',
  './assets/audio/footstep_concrete_002.ogg', './assets/audio/impactBell_heavy_000.ogg',
  './assets/audio/impactPlank_medium_000.ogg', './assets/audio/impactSoft_medium_000.ogg',
  './assets/audio/shot1.ogg', './assets/audio/shot_4.ogg', './assets/audio/shot_7.ogg',
  './assets/audio/shot_9.ogg', './assets/env/studio-1k.hdr', './assets/lib/qr/jsQR.js',
  './assets/lib/qr/qrcode.js', './assets/models/ammo-box.glb',
  './assets/models/animated-rifle.glb', './assets/models/barrel-1.glb',
  './assets/models/barrel-3.glb', './assets/models/barrier-1.glb',
  './assets/models/barrier-2.glb', './assets/models/chainlink.glb',
  './assets/models/char-swat.glb', './assets/models/container-blue.glb',
  './assets/models/container-green.glb', './assets/models/container-red.glb',
  './assets/models/crate-old.glb', './assets/models/crate-wood.glb',
  './assets/models/fort-wall.glb', './assets/models/fp-rifle.glb',
  './assets/models/grenade.glb', './assets/models/gun-mpx.glb', './assets/models/gun-p320.glb',
  './assets/models/gun-precision.glb', './assets/models/iron-gate.glb',
  './assets/models/jerrycan.glb', './assets/models/pipes.glb',
  './assets/models/player-velikan.glb', './assets/models/prop-sandbag.glb',
  './assets/models/sniper-ph.glb', './assets/models/street-lamp.glb',
  './assets/models/tank-b.glb', './assets/models/tank-leopard.glb',
  './assets/models/wall-lamp.glb', './assets/models/weapons-pack.glb',
  './assets/sky/sky-1k.hdr', './assets/tex/asphalt_diffuse.jpg',
  './assets/tex/asphalt_nor_gl.jpg', './assets/tex/asphalt_rough.jpg',
  './assets/tex/concrete_diffuse.jpg', './assets/tex/concrete_nor_gl.jpg',
  './assets/tex/concrete_rough.jpg', './assets/tex/flags/argentina.png',
  './assets/tex/flags/egypt.png', './assets/tex/ground_diffuse.jpg',
  './assets/tex/ground_nor_gl.jpg', './assets/tex/ground_rough.jpg', './assets/ui/menu-bg.jpg',
  './assets/ui/particles/dust_01.png', './assets/ui/particles/flare_01.png',
  './assets/ui/particles/hitmark_01.png', './assets/ui/particles/hole_01.png',
  './assets/ui/particles/splash_ring.png', './index.html', './src/style.css',
  './assets/lib/jsm/libs/meshopt_decoder.module.js', './assets/lib/jsm/loaders/DRACOLoader.js',
  './assets/lib/jsm/loaders/GLTFLoader.js', './assets/lib/jsm/loaders/RGBELoader.js',
  './assets/lib/jsm/utils/BufferGeometryUtils.js', './assets/lib/jsm/utils/SkeletonUtils.js',
  './assets/lib/three-mesh-bvh.js', './assets/lib/three.module.js', './src/bots.js',
  './src/loco.js', './src/main.js', './src/motion.js', './src/net.js', './src/rifle.js',
  './src/rig.js', './src/rtc.js', './src/sfx.js', './src/spawns.js', './src/tanks.js',
  './src/world.js',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => Promise.allSettled(CORE.map(u => c.add(new Request(u, { cache: 'reload' })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// the shell (page + service worker) goes to the network first, so a new build lands
// immediately; every other asset stays cache-first so it works with no internet.
function isShell(req, u) {
  if (req.mode === 'navigate') return true;
  const p = u.pathname;
  // modules are code, not art: a stale cached module after a publish runs the old game,
  // so they go network-first with the cache as the offline fallback
  if (p.endsWith('.js') || p.endsWith('.mjs')) return true;
  return p.endsWith('/') || p.endsWith('/index.html') || p.endsWith('/sw.js');
}

function put(req, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
  }
  return res;
}

function netFirst(req) {
  const net = fetch(req, { cache: 'no-store' }).then(res => put(req, res));
  const slow = new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 3500));
  return Promise.race([net, slow]).catch(() =>
    caches.match(req, { ignoreSearch: true })
      .then(hit => hit || caches.match('./index.html'))
      .then(hit => hit || net)
  );
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin) return;
  if (isShell(req, u)) { e.respondWith(netFirst(req)); return; }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => put(req, res))));
});
