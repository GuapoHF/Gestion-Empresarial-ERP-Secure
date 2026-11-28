// Service worker de la app instalable.
// - Los datos (/api/*) SIEMPRE van al servidor: nunca se guardan en cache.
// - Las pantallas se piden primero a internet (asi cada actualizacion llega de inmediato);
//   la copia en cache solo se usa si no hay conexion.
const CACHE = "gestion-erp-v1.3.0";
const SHELL = [
  "/offline.html",
  "/login.html",
  "/dashboard.html",
  "/modulo.html",
  "/assets/css/styles.css?v=10",
  "/assets/app/icon-192.png",
  "/assets/app/favicon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: request.mode === "navigate" });
        if (cached) return cached;
        if (request.mode === "navigate") return caches.match("/offline.html");
        return Response.error();
      })
  );
});
