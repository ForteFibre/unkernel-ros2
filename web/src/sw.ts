/// <reference lib="webworker" />
// The page's service worker (served at /sw.js): a local cache of the distro
// image. The kernel reads the image with HTTP Range requests, which the
// browser's HTTP cache does not keep; this keeps every 256 KiB chunk it has
// fetched in Cache Storage, so a later visit reads them from the device.
// The image's URL carries its hash, so a chunk never goes stale; main.ts
// deletes the chunks of other images.
export {};
declare const self: ServiceWorkerGlobalScope;

const CACHE = "image-chunks-v1";
/** The SDK's fetch granularity (HttpBase's chunkSize). */
const CHUNK = 256 * 1024;

self.addEventListener("install", () => { void self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get("Range") ?? "");
  if (req.method !== "GET" || !range || !new URL(req.url).pathname.endsWith(".erofs")) return;
  e.respondWith(serve(req.url, Number(range[1]), Number(range[2])).catch(() => fetch(req)));
});

const chunkKey = (url: string, i: number) => `${url}?kwchunk=${i}`;
const sizeKey = (url: string) => `${url}?kwsize`;

async function serve(url: string, start: number, end: number): Promise<Response> {
  const cache = await caches.open(CACHE);
  let size = Number(await (await cache.match(sizeKey(url)))?.text()) || 0;
  if (size) end = Math.min(end, size - 1);
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const chunks: (Uint8Array | undefined)[] = [];
  for (let i = first; i <= last; i++) {
    const r = await cache.match(chunkKey(url, i));
    chunks.push(r ? new Uint8Array(await r.arrayBuffer()) : undefined);
  }
  // Fetch each run of missing chunks with one request, and keep its chunks.
  for (let i = 0; i < chunks.length; ) {
    if (chunks[i]) { i++; continue; }
    let j = i;
    while (j + 1 < chunks.length && !chunks[j + 1]) j++;
    const from = (first + i) * CHUNK, to = (first + j + 1) * CHUNK - 1;
    const res = await fetch(url, { headers: { Range: `bytes=${from}-${size ? Math.min(to, size - 1) : to}` }, mode: "cors", credentials: "omit" });
    if (res.status !== 206) throw new Error(`range: HTTP ${res.status}`);
    const total = Number(/\/(\d+)$/.exec(res.headers.get("Content-Range") ?? "")?.[1]);
    if (total && !size) { size = total; await cache.put(sizeKey(url), new Response(String(size))); }
    const bytes = new Uint8Array(await res.arrayBuffer());
    for (let k = i; k <= j; k++) {
      const c = bytes.subarray((k - i) * CHUNK, (k - i + 1) * CHUNK);
      if (!c.length) break;
      chunks[k] = c;
      await cache.put(chunkKey(url, first + k), new Response(c.slice()));
    }
    i = j + 1;
  }
  if (!size) throw new Error("image size unknown");
  end = Math.min(end, size - 1);
  // The requested slice of the chunks.
  const out = new Uint8Array(end - start + 1);
  let o = 0;
  for (let k = 0; k < chunks.length; k++) {
    const c = chunks[k]!;
    const base = (first + k) * CHUNK;
    const a = Math.max(start, base) - base, b = Math.min(end + 1, base + c.length) - base;
    if (b > a) { out.set(c.subarray(a, b), o); o += b - a; }
  }
  return new Response(out, {
    status: 206,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(out.length),
      "Accept-Ranges": "bytes",
    },
  });
}
