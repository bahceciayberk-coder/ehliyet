/* Çevrimdışı çalışma: uygulama dosyaları + açılan fotoğraf/videolar telefona kaydedilir. */
const V = "6", SHELL = "shell-v" + V, MEDIA = "media-v1", CDN = "cdn-v1";
const SHELL_FILES = ["./", "index.html", "style.css?v=" + V, "app.js?v=" + V, "data/questions.json", "manifest.webmanifest",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => ![SHELL, MEDIA, CDN].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.includes("/media/")) e.respondWith(mediaFetch(e, req, url));
    else e.respondWith(staleWhileRevalidate(req));
    return;
  }
  if (url.hostname === "cdn.jsdelivr.net" || url.hostname.endsWith("projectnaptha.com")) e.respondWith(cacheFirst(req, CDN));
});

// Uygulama dosyaları: internet varsa en yenisini al ve kaydet; yoksa (veya 3 sn içinde gelmezse) kayıtlıyı ver.
async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  // no-cache: tarayıcının 10 dk'lık eski kopyasını değil, sunucudaki güncel dosyayı al.
  const net = fetch(req.url, { cache: "no-cache" }).then(r => { if (r.ok) cache.put(req, r.clone()); return r; }).catch(() => null);
  const timeout = new Promise(r => setTimeout(() => r(null), 3000));
  const first = await Promise.race([net, timeout]);
  if (first) return first;
  // Önce tam aynı sürüm; yeni sayfa eski kodla karışmasın diye başka sürüm ancak internet yoksa verilir.
  return (await cache.match(req)) || (await net) || (await cache.match(req, { ignoreSearch: true })) || new Response("Çevrimdışı", { status: 503 });
}
async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) cache.put(req, r.clone());
  return r;
}

// Fotoğraf/video: kayıtlıysa telefondan ver. Videolar parça parça (Range) istenir; kayıtlıdan parçayı kesip veririz.
async function mediaFetch(e, req, url) {
  const key = url.origin + url.pathname;
  const cache = await caches.open(MEDIA);
  const range = req.headers.get("range");
  const hit = await cache.match(key);
  if (hit) return range ? rangeFrom(hit, range) : hit;
  if (range) {
    // İlk izlemede videoyu internetten oynat, arkada tamamını kaydet.
    e.waitUntil(fetch(key).then(r => { if (r.ok && r.status === 200) return cache.put(key, r); }).catch(() => {}));
    return fetch(req);
  }
  const r = await fetch(req);
  if (r.ok && r.status === 200) cache.put(key, r.clone());
  return r;
}
async function rangeFrom(res, range) {
  const buf = await res.arrayBuffer();
  const size = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = 0, end = size - 1;
  if (m) {
    if (m[1] === "" && m[2] !== "") { start = Math.max(0, size - +m[2]); }
    else { start = +m[1] || 0; if (m[2] !== "") end = Math.min(+m[2], size - 1); }
  }
  if (start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": res.headers.get("Content-Type") || "video/mp4",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}
