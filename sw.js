// App-shell cache so the board and forms open without a connection after the first visit.
// Firestore traffic is never intercepted; the Firebase SDK handles offline data itself.
const CACHE = 'eb-v100';
const SHELL = ['./', './index.html', './app.js', './preview.js', './firebase-config.js', './manifest.webmanifest', './icon.svg', './logo.png', './logo-steph.png'];
const CDN = ['www.gstatic.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
// A new version downloads every file fresh (not from the browser's 10-minute cache) and replaces the old set whole.
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // Saved copy first, so the app opens at once even on weak signal; a fresh copy is fetched alongside and saved
    // for next time. A new version arrives with a new sw.js (it downloads the whole set) and shows on the next open.
    const fresh = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); } return r; });
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fresh.catch(() => caches.match('./index.html'))));
    e.waitUntil(fresh.catch(() => {}));
  } else if (CDN.includes(url.hostname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); return r; })));
  }
});
