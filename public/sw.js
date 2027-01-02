/*
 * Serves the oversized onnxruntime WASM builds for hosts that cannot host them
 * raw: Cloudflare Pages caps deploy files at 25 MiB, so its builds strip the
 * raw .wasm files from /ort/ and ship gzip copies in /wasm/ instead (see
 * astro.config.mjs). The ORT runtime always requests the plain .wasm paths, so
 * this worker fetches the gzip copy, decompresses it with DecompressionStream,
 * and answers with the plain bytes. Hosts that keep the raw files miss the
 * gzip copy and fall through untouched.
 */
const OVERSIZED_WASM = /\/ort\/ort-wasm-simd-threaded\.(?:jsep|asyncify)\.wasm$/;
const CACHE = 'ort-wasm-gz-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!OVERSIZED_WASM.test(url.pathname)) return;
  event.respondWith(serveDecompressedWasm(event.request, url));
});

async function serveDecompressedWasm(request, url) {
  const name = url.pathname.split('/').pop();
  try {
    const source = await fetchCompressed(`${url.origin}/wasm/${name}.gz`);
    const wasm = source.body.pipeThrough(new DecompressionStream('gzip'));
    return new Response(wasm, {
      status: 200,
      headers: { 'Content-Type': 'application/wasm' },
    });
  } catch {
    return fetch(request);
  }
}

async function fetchCompressed(url) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(url);
  if (cached) return cached;
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok || !response.body) throw new Error(`compressed wasm unavailable: ${url}`);
  await cache.put(url, response.clone());
  return response;
}
