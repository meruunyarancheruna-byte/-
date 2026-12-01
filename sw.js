'use strict';
// Offline support. Online, every file is fetched fresh from the network (so updates show up
// at once) and a copy is kept; offline, the kept copy is used. Firebase traffic is not touched.
const CACHE = 'cardtable-v1';
const LIBS = 'https://www.gstatic.com/firebasejs/';   // versioned URLs: safe to keep

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html'])).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(networkFirst(req, url));
  } else if (req.url.startsWith(LIBS)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => keep(req, res))));
  }
});

async function networkFirst(req, url) {
  // A page with ?play=… or ?watch=… is the same page: keep one copy of it.
  const key = req.mode === 'navigate' ? new Request(new URL('./', self.location).href) : req;
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    return keep(key, res);
  } catch (err) {
    const hit = await caches.match(key, { ignoreSearch: url.pathname.endsWith('.html') || req.mode === 'navigate' });
    if (hit) return hit;
    throw err;
  }
}

function keep(key, res) {
  if (res && res.ok) {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {});
  }
  return res;
}
