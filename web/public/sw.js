// Design Curation service worker: keeps the app shell offline so the window opens
// even when the library server is down (the app then shows how to start it).
// Library data never goes through a cache: /api and /media always hit the server.
// The build (web/vite.config.ts) fills in BUILD and SHELL.

const BUILD = 'dev';
const SHELL = /* PRECACHE */ [];
const CACHE = `dc-shell-${BUILD}`;
const INDEX = '/index.html';

const isLibraryData = pathname =>
  pathname === '/api' || pathname.startsWith('/api/') || pathname === '/media' || pathname.startsWith('/media/');

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('dc-shell-') && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isLibraryData(url.pathname)) return;

  if (request.mode === 'navigate') {
    // Network first, so a rebuilt UI shows up on the next load; the cached shell when the server is down.
    event.respondWith(
      fetch(request).catch(() => caches.match(INDEX, { cacheName: CACHE }).then(hit => hit ?? Response.error())),
    );
    return;
  }

  if (SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then(hit => hit ?? fetch(request)));
  }
});
