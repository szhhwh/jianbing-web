self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) client.postMessage("UPDATE_DOWNLOADING");
    try {
      await cache.addAll([...ASSETS].map((url) => new Request(url, { cache: "reload", credentials: "omit" })));
      await cache.put("/", new Response(APP_SHELL, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "APPLY_UPDATE") event.waitUntil(self.skipWaiting());
});

async function pruneUnusedShells(newClientId = "") {
  const keys = await caches.keys();
  const current = keys.indexOf(CACHE_NAME);
  if (current <= 0) return;
  // 缓存按创建顺序列出。后续构建可能已经开始预缓存。
  const obsolete = keys.slice(0, current).filter((key) => key.startsWith("jianbing-offline-"));
  if (!obsolete.length) return;
  // 旧窗口可能仍在读取旧构建动态加载的诗词资源。
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (windows.some((client) => client.id !== newClientId)) return;
  if (self.registration.installing || self.registration.waiting) return;
  await Promise.all(obsolete.map((key) => caches.delete(key)));
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await pruneUnusedShells();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  const navigation = request.mode === "navigate";
  const currentAsset = ASSETS.has(url.pathname);
  const versionedAsset = url.pathname.startsWith("/assets/");
  if (!navigation && !currentAsset && !versionedAsset) return;
  if (navigation) event.waitUntil(pruneUnusedShells(event.resultingClientId));
  event.respondWith((async () => {
    const cacheName = navigation || currentAsset ? CACHE_NAME : undefined;
    const cached = await caches.match(navigation ? "/" : url.pathname, { cacheName });
    return cached ?? fetch(request);
  })());
});
