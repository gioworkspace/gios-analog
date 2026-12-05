// Offline support: cache every file on first visit, serve from cache afterwards.
const CACHE = 'dv3ccd-v23';
const FILES = ['./', 'index.html', 'app.js', 'shaders.js', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'fonts/orbitron-900.woff2', 'fonts/michroma.woff2', 'fonts/sharetechmono.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
