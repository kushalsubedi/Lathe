// Keeps the app itself available when the network is slow. Music always comes from the server.
const NAME = 'lathe-3', FILES = ['/', 'style.css', 'app.js', 'ui.js', 'ring.js', 'add.js', 'foryou.js', 'wrapped.js', 'anek.woff2', 'icon-192.png', 'icon-512.png'];
addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME).map(n => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(NAME).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request)));
});
