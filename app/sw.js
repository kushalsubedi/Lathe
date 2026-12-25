// Keeps the app itself available when the network is slow. Music comes from the server, unless it was downloaded.
const NAME = 'lathe-4', SONGS = 'lathe-songs', FILES = ['/', 'style.css', 'app.js', 'ui.js', 'ring.js', 'add.js', 'foryou.js', 'wrapped.js', 'anek.woff2', 'icon-192.png', 'icon-512.png'];
addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME && n !== SONGS).map(n => caches.delete(n)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // Downloads are kept by song id, so the player, the ring and every format of a song share one copy.
  if (u.pathname === '/api/nd/stream') return e.respondWith(caches.open(SONGS).then(c => c.match('/offline/' + u.searchParams.get('id'))).then(hit => hit ? ranged(hit, e.request.headers.get('Range')) : fetch(e.request)));
  if (u.pathname === '/api/nd/getCoverArt') return e.respondWith(caches.open(SONGS).then(c => c.match(e.request)).then(hit => hit || fetch(e.request)));
  if (u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(NAME).then(c => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request)));
});
// Safari plays media only from answers to the byte ranges it asks for.
async function ranged(hit, range) {
  const blob = await hit.blob(), n = blob.size, type = hit.headers.get('Content-Type') || 'audio/mpeg', m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
  if (!m || (!m[1] && !m[2])) return new Response(blob, { headers: { 'Content-Type': type, 'Content-Length': n, 'Accept-Ranges': 'bytes' } });
  const from = m[1] ? +m[1] : Math.max(0, n - +m[2]), to = m[1] && m[2] ? Math.min(+m[2], n - 1) : n - 1;
  if (from >= n || from > to) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${n}` } });
  return new Response(blob.slice(from, to + 1), { status: 206, headers: { 'Content-Type': type, 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${n}`, 'Accept-Ranges': 'bytes' } });
}
