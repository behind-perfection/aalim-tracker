/* Service worker for Aalim's Class 10 Command Centre.
   Keep CACHE in step with APP_VERSION in index.html: bump both together
   whenever you publish a new version, so phones pick up the update. */
const CACHE = "aalim-tracker-v99";
const LIBS = "aalim-libs"; // PDF reader engine, kept across app updates
const ASSETS = [
  "./",
  "index.html",
  "cloud-config.js",
  "econ.js",
  "max.js",
  "supabase-2.119.0.js",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
  "chemlab.html",
  "labstore.js",
  "labreg.js",
  "labui.js",
  "labphysx.js",
  "labiox.js",
  "labchemx.js",
  "labviews.js",
  "chemcore.js",
  "physcore.js",
  "biocore.js",
  "lq-boot.js",
  "lifequest.css",
  "lq-store.js",
  "lq-adapter.js",
  "lq-mapper.js",
  "lq-character.js",
  "lq-world.js",
  "lq-render.js",
  "lq-ui.js",
  "lifequest.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS).catch(() => Promise.all(ASSETS.map((a) => cache.add(a).catch(() => {})))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== LIBS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      // Tell every open tab a new version just took over, so it can offer
      // (or apply) a reload instead of silently running the old code.
      .then(() => self.clients.matchAll({ type: "window" }).then((cs) =>
        cs.forEach((c) => c.postMessage({ type: "aalim-sw-activated", cache: CACHE }))))
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname === "cdnjs.cloudflare.com" && (url.pathname.includes("/pdf.js/") || url.pathname.includes("/jszip/"))) {
    event.respondWith(caches.open(LIBS).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.origin !== self.location.origin) return; // leave other sites alone

  // Always try the latest public Supabase configuration first; use the cached copy offline.
  if (url.pathname.endsWith("/cloud-config.js")) {
    event.respondWith(fetch(new Request(req, { cache: "no-cache" })).then((res) => {
      if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone())).catch(() => {});
      return res;
    }).catch(() => caches.match(req)));
    return;
  }

  // Pages: try the network first so updates show up, fall back to the cached copy when offline.
  // chemlab.html is also a "navigate" request (it loads inside an iframe), so it gets its own cache key.
  if (req.mode === "navigate") {
    const key = url.pathname.endsWith("chemlab.html") ? "chemlab.html" : "index.html";
    event.respondWith(
      // no-cache: revalidate with the server so a stale hosting/CDN HTTP cache
      // can never hand out an old index.html and re-poison the app cache.
      fetch(new Request(req, { cache: "no-cache" }))
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(key).then((r) => r || caches.match("./")))
    );
    return;
  }

  // Everything else (manifest, icons): cache first, refresh in the background.
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const fresh = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
      return cached || fresh;
    })
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => (cs.length ? cs[0].focus() : self.clients.openWindow("./"))));
});
