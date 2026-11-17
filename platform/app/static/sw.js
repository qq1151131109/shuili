/* 水库管理平台 PWA：缓存 React 控制台壳；API 始终走网络，避免展示过期预警。 */
const CACHE = "ros-shell-v25";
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

/**
 * 取缓存。必须 ignoreVary：静态资源响应带 `Vary: Origin`，预缓存时是 SW 自己发的
 * 请求（不带 Origin），页面加载模块脚本时带 `Origin`，不忽略 Vary 就永远命不中，
 * 断网刷新会直接白屏（实测 ros-shell-v16 就是这样）。
 * 资源名带 hash、入口 HTML 网络优先，忽略 Vary 不会串版本。
 */
function matchCached(request) {
  return caches.match(request, { ignoreVary: true }).then((cached) => {
    if (cached) return cached;
    try {
      return caches.match(new URL(request.url).pathname, { ignoreVary: true });
    } catch {
      return undefined;
    }
  });
}

async function precache() {
  const cache = await caches.open(CACHE);
  await Promise.all(SHELL.map((url) => cache.add(url).catch(() => null)));
  // 构建产物的文件名带 hash，安装时从 index.html 解析并预缓存，保证断网二次打开可用。
  try {
    const response = await fetch("/console/index.html", { cache: "no-store" });
    if (!response.ok) return;
    const html = await response.text();
    // 用最新入口覆盖 SHELL 里可能来自 HTTP 缓存的旧 HTML，两个入口键都指向同一份。
    const entry = new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    await cache.put("/console/index.html", entry.clone());
    await cache.put("/console/", entry);
    const assets = new Set([...html.matchAll(/(?:src|href)="(\/console\/assets\/[^"]+)"/g)].map((match) => match[1]));
    // 入口 HTML 不含懒加载页面。按构建清单缓存所有 JS/CSS，离线冷启动才能加载巡检及其依赖。
    const manifestResponse = await fetch("/console/.vite/manifest.json", { cache: "no-store" });
    if (manifestResponse.ok) {
      const manifest = await manifestResponse.json();
      for (const chunk of Object.values(manifest)) {
        for (const file of [chunk.file, ...(chunk.css || []), ...(chunk.assets || [])]) {
          if (typeof file === "string" && file.startsWith("assets/")) assets.add(`/console/${file}`);
        }
      }
    }
    await Promise.all([...assets].map((url) => cache.add(url)));
  } catch {
    // 首次安装网络失败时保留运行期缓存策略，不阻塞安装。
  }
  // 三维孪生同源产物：未构建时 503，忽略即可；构建后断网也能打开场景。
  try {
    const response = await fetch("/twin-app/", { cache: "no-store" });
    if (!response.ok) return;
    const html = await response.clone().text();
    await cache.put("/twin-app/", response);
    const assets = [...html.matchAll(/(?:src|href)="(\/twin-app\/assets\/[^"]+)"/g)].map((match) => match[1]);
    await Promise.all(assets.map((url) => cache.add(url).catch(() => null)));
  } catch {
    // 三维产物可选；失败不影响控制台离线壳。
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
    if (url.pathname.startsWith("/console/assets/")) {
      // 带 hash 的构建产物可以长缓存；新版本会使用新文件名。
      event.respondWith(
        matchCached(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then(async (response) => {
            if (response.ok) {
              const cache = await caches.open(CACHE);
              await cache.put(request, response.clone());
            }
            return response;
          }).catch(() => new Response("离线状态下该控制台资源尚未缓存。", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }));
        }),
      );
    } else if (url.pathname === "/console/" || url.pathname === "/console/index.html") {
      // 入口 HTML 必须网络优先且绕过 HTTP 缓存，否则新构建会被旧缓存长期挡住。
      event.respondWith(
        fetch(request, { cache: "no-store" })
          .then((response) => {
            if (response.ok) void caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
            return response;
          })
          .catch(() => matchCached(request).then((cached) => cached || matchCached("/index.html"))),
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
  const isTwinNav = url.pathname === "/twin-app/" || url.pathname === "/twin-app/index.html";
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
        .catch(async () => {
          const cached = await matchCached(request);
          if (cached) return cached;
          if (isTwinNav) {
            const twin = await matchCached("/twin-app/");
            if (twin) return twin;
          }
          const shell = await matchCached("/index.html");
          return shell || new Response("离线状态下该页面尚未缓存。", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        }),
    );
    return;
  }

  event.respondWith(
    matchCached(request).then((cached) => {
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
