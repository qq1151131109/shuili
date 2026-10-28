/* 水库管理平台 PWA：缓存 React 控制台壳；API 始终走网络，避免展示过期预警。 */
const CACHE = "ros-shell-v11";
const CACHE_PREFIX = "ros-shell-";
const CONSOLE_PREFIX = "/console/";
const SHELL = [
  "/",
  "/index.html",
  "/console/",
  "/console/index.html",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/geo/local-context.geojson",
  "/geo/basemaps.json",
  "/geo/qingshan-basemap.geojson"
];

async function precache() {
  const cache = await caches.open(CACHE);
  await Promise.all(SHELL.map((url) => cache.add(url).catch(() => null)));
  // 构建产物的文件名带 hash，安装时从 index.html 解析并预缓存，保证断网二次打开可用。
  try {
    const response = await fetch("/console/index.html", { cache: "no-store" });
    if (!response.ok) return;
    const html = await response.text();
    const assets = [...html.matchAll(/(?:src|href)="(\/console\/assets\/[^"]+)"/g)].map((match) => match[1]);
    await Promise.all(assets.map((url) => cache.add(url).catch(() => null)));
  } catch {
    // 首次安装网络失败时保留运行期缓存策略，不阻塞安装。
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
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

  const shellPaths = ["/", "/index.html", "/manifest.webmanifest"];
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
