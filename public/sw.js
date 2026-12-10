const CACHE = 'rounds-shell-v16';
const SHELL = ['/', '/index.html', '/app.js', '/storage.js', '/styles.css', '/vendor/jsQR.js', '/manifest.webmanifest', '/icon.svg', '/fonts/big-shoulders-display-latin-800-normal.woff2', '/fonts/instrument-sans-latin-400-normal.woff2', '/fonts/instrument-sans-latin-600-normal.woff2', '/fonts/pacifico-latin-400-normal.woff2'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('rounds-shell-') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode !== 'navigate' && !SHELL.includes(url.pathname)) return;
  // The API and the Google and Apple sign-in round trips always go straight to the network.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(CACHE);
    return cache.match(request.mode === 'navigate' ? '/' : url.pathname);
  }));
});
