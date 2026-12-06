/* Mybudget — service worker : l'app s'ouvre même sans réseau.
   Pense à changer VERSION à chaque mise en ligne pour rafraîchir le cache. */
const VERSION = "mybudget-v13";
const ASSETS = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "favicon.svg",
  "manifest.webmanifest",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/maskable-512.png",
];
// Au-delà, on sert la copie locale : un réseau mobile faible ne bloque pas l'ouverture
const NETWORK_TIMEOUT = 3000;

self.addEventListener("install", (event) => {
  // « no-cache » : on redemande au serveur, jamais une vieille copie du cache du navigateur
  // (l'ancien hébergement marquait les .js/.css comme valables « à vie »)
  const fresh = ASSETS.map((u) => new Request(u, { cache: "no-cache" }));
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/** Copie en cache, sans le « ?… » de l'adresse : une seule copie par fichier. */
const fromCache = (request) =>
  caches.match(request, { ignoreSearch: true })
    .then((hit) => hit || (request.mode === "navigate" ? caches.match("index.html") : undefined));

// Réseau d'abord (pour avoir la dernière version), cache si hors ligne ou trop lent
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // Connexion : toujours le réseau, jamais de copie (session, page de connexion)
  // Données du compte : toujours le réseau, jamais une copie (ni celle d'un autre compte)
  if (/\/(login|logout|session)$/.test(url.pathname) || url.pathname.includes("/api/")) return;

  // Pages : telles quelles (redirections vers la connexion) ; fichiers : toujours revalidés auprès du serveur
  const network = (request.mode === "navigate" ? fetch(request) : fetch(request, { cache: "no-cache" })).then((response) => {
    // Pas de copie d'une redirection (ex. vers la connexion) à la place du vrai fichier
    if (response.ok && response.type === "basic" && !response.redirected) {
      const copy = response.clone();
      caches.open(VERSION).then((cache) => cache.put(url.origin + url.pathname, copy));
    }
    return response;
  });

  event.respondWith(new Promise((resolve, reject) => {
    let done = false;
    const finish = (r) => { if (!done && r) { done = true; resolve(r); } };
    // Trop lent : la copie locale si elle existe, sinon on continue d'attendre le réseau
    const timer = setTimeout(() => fromCache(request).then(finish), NETWORK_TIMEOUT);
    network
      .then((r) => { clearTimeout(timer); finish(r); })
      .catch(() => {
        clearTimeout(timer);
        fromCache(request).then((hit) => (hit ? finish(hit) : !done && reject(new Error("hors ligne"))));
      });
  }));
});
