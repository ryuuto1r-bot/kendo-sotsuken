const BUILD_ID = new URL(self.location.href).searchParams.get('build') || 'development';
const CACHE_NAME = `kendo-virtual-coach-${BUILD_ID}`;
const APP_SHELL = [
  './',
  './index.html',
  './tape.html',
  './markerless.html',
  './research/',
  './research/index.html',
  './research/history.html',
  './research/apple-research.css',
  './research/research.css',
  './research/research.js',
  './research/demo-data.js',
  './manifest.webmanifest',
  './icon.svg',
  './assets/app-tailwind.css?v=163',
  './video-editor-runtime.js?v=20261005',
  './video-editor.css?v=20261207-ui4',
  './ui-simple.css?v=20261116-ui3',
  './vendor/fontawesome/css/all.min.css',
  './vendor/mp4box/mp4box.all.mjs',
  './vendor/mp4box/rolldown-runtime-w6R9maHv.mjs',
  './vendor/mp4box/styp-9TIZZDLN.mjs'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('kendo-virtual-coach-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.headers.has('range') || request.destination === 'video' || request.destination === 'audio') {
    event.respondWith(fetch(request));
    return;
  }

  if (request.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname.endsWith('/tape.html') || url.pathname.endsWith('/markerless.html') || url.pathname === '/' || url.pathname.endsWith('/research/') || url.pathname.endsWith('/research/index.html')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).then(response => {
        const copy = response.clone();
        if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        return response;
      }).catch(async () => {
        const direct = await caches.match(request, { ignoreSearch: true });
        if (direct) return direct;
        if (url.pathname.endsWith('/tape.html')) return caches.match('./tape.html');
        if (url.pathname.endsWith('/markerless.html')) return caches.match('./markerless.html');
        if (url.pathname.endsWith('/research/history.html')) return caches.match('./research/history.html');
        if (url.pathname.endsWith('/research/') || url.pathname.endsWith('/research/index.html')) return caches.match('./research/index.html');
        return caches.match('./index.html');
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        const copy = response.clone();
        if (response.ok) {
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      }).catch(() => {
        if (request.mode === 'navigate' && url.pathname.endsWith('/research/')) return caches.match('./research/index.html');
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
