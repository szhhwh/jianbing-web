const CACHE_PREFIX = "jianbing-offline-";
// 修改断网页后递增版本，以便浏览器更新预存的页面。
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const OFFLINE_PAGE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.add(new Request(OFFLINE_PAGE, { cache: "reload" }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const obsolete = keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    await Promise.all(obsolete.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  event.respondWith((async () => {
    try {
      return await fetch(request);
    } catch {
      const page = await caches.match(OFFLINE_PAGE, { cacheName: CACHE_NAME });
      if (!page) return Response.error();
      // 静态托管可能规范化断网页地址。返回新的文档以保留用户打开的地址。
      return new Response(page.body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
  })());
});
