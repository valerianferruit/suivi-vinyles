// Cache de l'application pour un démarrage rapide (les données passent toujours par le réseau).
const CACHE = "sv-1.3.0";
const ASSETS = ["./", "index.html", "styles.css", "config.js", "js/app.js", "js/store.js", "js/lookup.js", "js/discogs.js", "js/scan.js", "js/version.js", "js/prices.js", "js/stats.js", "manifest.webmanifest", "icon.svg"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Réseau d'abord, cache en secours (hors ligne).
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
