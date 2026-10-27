/* 水库管理平台 PWA：离线壳缓存；正式入口为 /（React），旧 SPA 归档在 /legacy/；API 始终走网络。 */
const CACHE = "ros-shell-v7";
const CACHE_PREFIX = "ros-shell-";
const CONSOLE_PREFIX = "/console/";
const SHELL = [
  "/",
  "/index.html",
  "/legacy/",
  "/style.css",
  "/app.js",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/vendor/leaflet/leaflet.js",
  "/vendor/leaflet/leaflet.css",
  "/vendor/leaflet/images/marker-icon.png",
  "/vendor/leaflet/images/marker-icon-2x.png",
  "/vendor/leaflet/images/marker-shadow.png",
  "/geo/china-provinces.geojson",
  "/geo/local-context.geojson"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 业务数据必须实时；离线时直接失败，由页面提示，不返回旧预警。
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(request));
    return;
  }

  if (url.pathname.startsWith(CONSOLE_PREFIX)) {
    if (url.pathname.startsWith("/console/assets/") || url.pathname === "/console/" || url.pathname === "/console/index.html") {
      event.respondWith(
        caches.match(request).then((cached) => {
          const network = fetch(request).then((response) => {
            if (response.ok) void caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
            return response;
          });
          return cached || network.catch(() => new Response("离线状态下该控制台资源尚未缓存。", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
        }),
      );
    } else {
      event.respondWith(fetch(request));
    }
    return;
  }

  if (url.pathname.startsWith("/uploads/")) {
    event.respondWith(fetch(request));
    return;
  }

  const shellPaths = ["/", "/index.html", "/app.js", "/style.css", "/manifest.webmanifest"];
  if (request.mode === "navigate" || shellPaths.includes(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match("/index.html"))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        fetch(request).then((response) => {
          if (response.ok) caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
        }).catch(() => {});
        return cached;
      }
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});
