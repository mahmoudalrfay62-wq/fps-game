// sw.js — the game has to open with no internet at all, because on a phone hotspot the
// guest loads it from this cache, not from the network.
// BUILD is rewritten by tools/build.sh on every build, so a new publish always gets a
// fresh cache and the old one is deleted on activate. Never ship this file with a stale BUILD.
const BUILD = '20261227-212805';
const CACHE = 'dust-fps-' + BUILD;
const CORE = ['./', './index.html', './src/style.css', './src/main.js', './src/world.js',
  './src/bots.js', './src/sfx.js', './src/net.js', './src/rtc.js', './src/tanks.js',
  // every module main.js imports has to be here too: on a hotspot with no network the page
  // loads from this cache, and a module that was never precached cannot be fetched at all
  './src/rifle.js', './src/rig.js', './src/loco.js', './src/motion.js',
  // the first-person viewmodel is loaded at boot in every mode, so it belongs in the precache
  './assets/models/animated-rifle.glb',
  './assets/lib/qr/qrcode.js', './assets/lib/qr/jsQR.js',
  // war mode: a phone that has never played online still needs the tanks and the flags cached
  './assets/models/tank-leopard.glb', './assets/models/tank-b.glb',
  './assets/tex/flags/egypt.png', './assets/tex/flags/argentina.png'];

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
