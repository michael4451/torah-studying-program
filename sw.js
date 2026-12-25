/* Service worker: lets the app open and work with no internet connection.
   - The app itself (page, icons, manifest, and the memorization screen in shinun/) is kept in the "tb-app-<version>" cache.
   - The texts are kept in the "tb-data" cache. Their file names change whenever their content changes,
     so a stored copy is always correct. The page fills this cache (each siman opened, or "download all").
   VERSION is set by build-web.js. */
const VERSION = "4a042ad0c70d";
const APP_CACHE = "tb-app-" + VERSION;
const DATA_CACHE = "tb-data";
const APP_FILES = ["./", "./index.html", "./manifest.webmanifest", "./icons/icon-180.png", "./icons/icon-192.png", "./icons/icon-512.png", "./data/index.json", "./drafts.json",
  "./shinun/index.html", "./shinun/app.js", "./shinun/catalog.js", "./shinun/styles.css",
  "./library/index.html", "./library/app.js", "./library/catalog.js", "./library/styles.css",
  "./library/fonts/Mekorot-Vilna.ttf", "./library/fonts/Mekorot-Vilna-Bold.ttf", "./library/fonts/Noto-Rashi.ttf"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(APP_CACHE).then(c => c.addAll(APP_FILES.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("tb-app-") && k !== APP_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// fetch with a time limit, so a weak connection (on a train) falls back to the stored copy quickly
function fetchWithin(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    // "no-cache": always ask the server, never the browser's own short-term copy (that delayed updates)
    fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then(r => { clearTimeout(t); resolve(r); }, err => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const p = url.pathname;
  if (p.includes("/api/")) return;          // the sync server: always the network, never stored

  // texts and exam questions: stored copy first (their names change with their content)
  if (/\/data\/(P-\d+\/|exams\.)/.test(p)) {
    e.respondWith(caches.open(DATA_CACHE).then(async c => {
      const hit = await c.match(req);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok) c.put(req, r.clone());
      return r;
    }));
    return;
  }

  // fonts never change: stored copy first
  if (p.includes("/library/fonts/")) { e.respondWith(caches.match(req).then(hit => hit || fetch(req))); return; }

  // the page and the list of texts: the newest version when online, the stored one otherwise
  e.respondWith((async () => {
    const c = await caches.open(APP_CACHE);
    // a page is stored under its own name ("…/" is "…/index.html"), so SAP and the memorization page never replace each other
    const key = req.mode === "navigate" ? new URL(p.endsWith("/") ? p + "index.html" : p, location.origin).href : req;
    try {
      const r = await fetchWithin(req, 4000);
      if (r.ok) {
        // store it again only if it changed (same ETag / date = the copy we already have)
        const old = await c.match(key, { ignoreSearch: true }), tag = x => x && (x.headers.get("etag") || x.headers.get("last-modified"));
        if (!old || !tag(r) || tag(old) !== tag(r)) await c.put(key, r.clone());
      }
      return r;
    } catch {
      const hit = await c.match(key, { ignoreSearch: true });
      if (hit) return hit;
      throw new Error("offline and not stored: " + p);
    }
  })());
});
