// sw.js — the game has to open with no internet at all, because on a phone hotspot the
// guest loads it from this cache, not from the network.
const CACHE = 'dust-fps-v1';
const CORE = ['./', './index.html', './src/style.css', './src/main.js', './src/world.js',
  './src/bots.js', './src/sfx.js', './src/net.js', './src/rtc.js', './assets/lib/qr/qrcode.js', './assets/lib/qr/jsQR.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin) return;
  e.respondWith(caches.match(req).then(hit => {
    if (hit) return hit;
    return fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    });
  }));
});
