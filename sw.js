/* Maker Place service worker — caches the app shell for offline use. */
var CACHE = 'maker-place-v31';
var SHELL = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'icons/icon.svg',
  
  
  'vendor/jszip.min.js',
  'vendor/three.min.js',
  'vendor/STLLoader.js',
  'vendor/OBJLoader.js',
  'vendor/OrbitControls.js',
  'js/formula.js',
  'js/store.js',
  'js/sample.js',
  'js/viewer3d.js',
  'js/booxnote.js',
  'js/app.js'
];
self.addEventListener('install', function (e) {
  // No skipWaiting here: when an older worker is in control, this worker
  // stays in the "waiting" state so the app can offer the update with its
  // "A new version is ready" banner. The banner's Reload button posts
  // SKIP_WAITING (below) to activate immediately. On a first install
  // there is no incumbent, so the worker activates on its own.
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }));
});
self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // external: network only
  if (e.request.mode === 'navigate') {
    // Network-first for page loads: updates land on the next open while
    // online; the cache only answers when the network is unreachable.
    e.respondWith(
      fetch(e.request).then(function (resp) {
        var copy = resp.clone();
        caches.open(CACHE).then(function (c) { c.put('index.html', copy); });
        return resp;
      }).catch(function () { return caches.match('index.html'); })
    );
    return;
  }
  // Stale-while-revalidate for the shell files: serve the cache instantly,
  // but always refresh it from the network in the background, so a pushed
  // update is what the NEXT load serves instead of waiting on a cache bump.
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(function (hit) {
      var refresh = fetch(e.request).then(function (resp) {
        if (resp && resp.ok) {
          var copy = resp.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return resp;
      }).catch(function () { return hit || Response.error(); });
      return hit || refresh;
    })
  );
});
