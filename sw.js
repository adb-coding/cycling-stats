/*
 * VeloPulse Service Worker
 * App-shell caching so the PWA loads offline and is installable as an APK (TWA).
 * Bump CACHE_VERSION whenever you change cached files to force an update.
 */
const CACHE_VERSION = 'velopulse-v7';

// Local app shell (relative paths -> work under any hosting subpath)
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './js/app.js',
  './js/db.js',
  './js/gpx-parser.js',
  './js/power-estimator.js',
  './js/segment-matcher.js',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

// Third-party libs (cache opportunistically; cross-origin = opaque responses)
const CDN_ASSETS = [
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://cdn.jsdelivr.net/npm/chart.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      await cache.addAll(APP_SHELL);
      // CDN assets may fail offline during install; don't block on them.
      await Promise.allSettled(CDN_ASSETS.map((url) => cache.add(url)));
      self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // Navigation + our own app code (HTML/CSS/JS): network-first so updates always
  // apply, falling back to cache only when offline. Avoids serving stale builds.
  const isAppCode = sameOrigin && /\.(html|css|js|json)$/.test(url.pathname);
  if (request.mode === 'navigate' || isAppCode) {
    event.respondWith(
      fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match(request).then((c) => c || caches.match('./index.html')))
    );
    return;
  }

  // Everything else (libraries, map tiles, images): cache-first with network fill.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && (response.ok || response.type === 'opaque')) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
    })
  );
});
