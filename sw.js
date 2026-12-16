/* Offline cache: after the first visit the app (incl. pose model and pro clips) works without network. */
const V = 'tennis-mini-v2';
const CORE = [
  './', 'index.html', 'app.css', 'manifest.webmanifest',
  'js/app.js', 'js/core.js', 'js/player.js', 'js/track.js', 'js/store.js', 'js/recorder.js', 'js/vid.js',
  'vendor/mediapipe/vision_bundle.mjs', 'vendor/mediapipe/pose_landmarker_full.task',
  'vendor/mediapipe/wasm/vision_wasm_internal.js', 'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js', 'vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'pros/pros.json',
];
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    await c.addAll(CORE);
    // pro clips + tracks listed in pros.json
    try {
      const list = (await (await fetch('pros/pros.json')).json()).clips;
      await c.addAll(list.flatMap((x) => ['pros/' + x.file, 'pros/' + x.track]));
    } catch (err) {}
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
    self.clients.claim();
  })());
});
/** Serve a byte range from a cached full response (iOS Safari plays <video> only with Range support). */
async function ranged(req, res) {
  const range = req.headers.get('range');
  if (!range || !res) return res;
  const buf = await res.arrayBuffer();
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  const size = buf.byteLength;
  let start = m[1] ? +m[1] : 0, end = m[2] ? +m[2] : size - 1;
  if (!m[1] && m[2]) { start = size - +m[2]; end = size - 1; }
  end = Math.min(end, size - 1);
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    headers: { 'Content-Type': res.headers.get('Content-Type') || 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' },
  });
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;
  e.respondWith((async () => {
    const url = new URL(req.url);
    const key = url.origin + url.pathname; // ignore query & Range for the cache key
    const c = await caches.open(V);
    let hit = await c.match(key);
    if (!hit) {
      try {
        const net = await fetch(req);
        // only full (200) responses can be cached
        if (net.ok && net.status === 200) c.put(key, net.clone());
        return net;
      } catch (err) {
        if (url.pathname.endsWith('/') || url.pathname.endsWith('.html')) return (await c.match(new URL('index.html', self.registration.scope).href)) || Response.error();
        return Response.error();
      }
    }
    return req.headers.get('range') ? ranged(req, hit) : hit;
  })());
});
