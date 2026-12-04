/* ─────────────────────────────────────────────────────────────
   RadioTools – CartWall  |  Service Worker
   Stratégie : Network-First
   • Online  → toujours récupéré depuis le serveur (fresh)
               + mise à jour silencieuse du cache
   • Offline → fallback sur le cache
   ───────────────────────────────────────────────────────────── */

// Version de l'app : doit correspondre à APP_VERSION (js/app.js) et aux
// ?v= de index.html. Changer cette valeur purge l'ancien cache.
const VERSION = '3.0';
const CACHE = `cartwall-v${VERSION}`;
// Chemins relatifs à l'emplacement de sw.js : l'app fonctionne aussi
// dans un sous-dossier (ex. https://exemple.be/cartwall/).
const SHELL = [
  './',
  './index.html',
  `./style.css?v=${VERSION}`,
  `./manifest.json?v=${VERSION}`,
  './favicon.png',
  './rt_logo_head.png',
  `./js/app.js?v=${VERSION}`
];

// ── Install : pré-cache le shell ────────────────────────────
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

// ── Activate : purge les anciens caches ────────────────────
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── Fetch : Network-First ───────────────────────────────────
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  // Ne pas intercepter les ressources externes (PeerJS CDN, fonts, etc.)
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    // Force le contournement du cache HTTP du navigateur
    fetch(new Request(e.request, { cache: 'no-cache' }))
      .then(response => {
        if (response.ok) {
          // Met à jour le cache avec la version fraîche
          const clone = response.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(e.request)) // Offline : fallback cache
  );
});
