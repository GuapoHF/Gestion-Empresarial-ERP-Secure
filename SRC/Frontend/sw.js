// Service worker de la app instalable.
// - Los datos (/api/*) SIEMPRE van al servidor: nunca se guardan en cache.
// - Las pantallas se piden primero a internet (asi cada actualizacion llega de inmediato);
//   la copia en cache solo se usa si no hay conexion. Los cambios hechos sin internet se guardan
//   en el equipo (offline-sync.js) y se envian solos al reconectar.
const CACHE = "gestion-erp-v1.5.0";
// Todas las pantallas y recursos: asi la app abre aunque no haya internet.
const SHELL = [
  "/admin.html",
  "/assets/app/apple-touch-icon.png",
  "/assets/app/favicon.png",
  "/assets/app/icon-192.png",
  "/assets/app/icon-512.png",
  "/assets/app/icon-maskable-512.png",
  "/assets/css/styles.css?v=12",
  "/assets/icons/admin.svg",
  "/assets/icons/back.svg",
  "/assets/icons/chevron-down.svg",
  "/assets/icons/complete.svg",
  "/assets/icons/compras.svg",
  "/assets/icons/config-calendar.svg",
  "/assets/icons/config-camera.svg",
  "/assets/icons/config-info.svg",
  "/assets/icons/config-warning.svg",
  "/assets/icons/contabilidad.svg",
  "/assets/icons/costos.svg",
  "/assets/icons/crumb.svg",
  "/assets/icons/dashboard.svg",
  "/assets/icons/eye.svg",
  "/assets/icons/form-breadcrumb.svg",
  "/assets/icons/form-cancel.svg",
  "/assets/icons/form-chevron.svg",
  "/assets/icons/form-info.svg",
  "/assets/icons/help.svg",
  "/assets/icons/info.svg",
  "/assets/icons/install.svg",
  "/assets/icons/inventarios.svg",
  "/assets/icons/inventory-delete.svg",
  "/assets/icons/inventory-edit.svg",
  "/assets/icons/inventory-filter.svg",
  "/assets/icons/inventory-nav-admin.svg",
  "/assets/icons/inventory-nav-compras.svg",
  "/assets/icons/inventory-nav-contabilidad.svg",
  "/assets/icons/inventory-nav-costos.svg",
  "/assets/icons/inventory-nav-dashboard.svg",
  "/assets/icons/inventory-nav-inventarios.svg",
  "/assets/icons/inventory-nav-ventas.svg",
  "/assets/icons/inventory-search.svg",
  "/assets/icons/login-alert.svg",
  "/assets/icons/login-eye.svg",
  "/assets/icons/logout.svg",
  "/assets/icons/mail.svg",
  "/assets/icons/open.svg",
  "/assets/icons/page-next.svg",
  "/assets/icons/page-prev.svg",
  "/assets/icons/pending.svg",
  "/assets/icons/processing.svg",
  "/assets/icons/reportes.svg",
  "/assets/icons/success.svg",
  "/assets/icons/ventas.svg",
  "/assets/js/accounting-reports.js",
  "/assets/js/admin.js",
  "/assets/js/auth.js",
  "/assets/js/bitacora.js",
  "/assets/js/catalogos.js",
  "/assets/js/configuracion.js",
  "/assets/js/descargar.js",
  "/assets/js/cuenta.js",
  "/assets/js/empleado.js",
  "/assets/js/empleados.js",
  "/assets/js/inventario-redirect.js",
  "/assets/js/inventory-comparison.js",
  "/assets/js/module-data.js",
  "/assets/js/module.js",
  "/assets/js/offline-sync.js",
  "/assets/js/permisos.js",
  "/assets/js/purchase.js",
  "/assets/js/pwa.js",
  "/assets/js/register.js",
  "/assets/js/sales-notes.js",
  "/assets/js/session.js",
  "/assets/js/user-db.js",
  "/assets/js/validation.js",
  "/bitacora.html",
  "/catalogos.html",
  "/configuracion.html",
  "/cuenta.html",
  "/dashboard.html",
  "/descargar.html",
  "/empleado.html",
  "/empleados.html",
  "/index.html",
  "/inventario.html",
  "/login.html",
  "/manifest.webmanifest",
  "/modulo.html",
  "/offline.html",
  "/permisos.html",
  "/recuperar.html",
  "/registrar-ingreso.html",
  "/reportes-contables.html",
  "/restablecer.html"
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
