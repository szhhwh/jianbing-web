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

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // 提前接管时，旧页面可能还要读取构建时绑定的离线诗词资源。
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.length === 0) {
      const keys = await caches.keys();
      const obsolete = keys.filter((key) => key.startsWith("jianbing-offline-") && key !== CACHE_NAME);
      await Promise.all(obsolete.map((key) => caches.delete(key)));
    }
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
  event.respondWith((async () => {
    const cacheName = navigation || currentAsset ? CACHE_NAME : undefined;
    const cached = await caches.match(navigation ? "/" : url.pathname, { cacheName });
    return cached ?? fetch(request);
  })());
});
