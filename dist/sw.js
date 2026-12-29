
const CACHE = 'sr-c4700d8e', FILES = ["./","./index.html","./assets/index-Bq_2Bcw5.js","./assets/index-CbXTGpCp.css"];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k =>
  Promise.all(k.filter(n => n.startsWith('sr-') && n !== CACHE).map(n => caches.delete(n))))));
self.addEventListener('fetch', e => {
  if (e.request.method === 'GET') e.respondWith(caches.match(e.request, { ignoreVary: true }).then(r => r || fetch(e.request)));
});
