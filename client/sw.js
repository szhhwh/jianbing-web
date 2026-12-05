self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll([...ASSETS].map((url) => new Request(url, { cache: "reload", credentials: "omit" })));
    await cache.put("/", new Response(APP_SHELL, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const obsolete = keys.filter((key) => key.startsWith("jianbing-offline-") && key !== CACHE_NAME);
    await Promise.all(obsolete.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  const navigation = request.mode === "navigate";
  if (!navigation && !ASSETS.has(url.pathname)) return;
  event.respondWith((async () => {
    const cached = await caches.match(navigation ? "/" : url.pathname, { cacheName: CACHE_NAME });
    return cached ?? fetch(request);
  })());
});
