// Only content-addressed recognition assets are cache-first. HTML and application
// code keep their normal update behavior. No camera images or user data are stored.
const CACHE_NAME = 'growup-pose-assets-v1';
const MAX_ENTRIES = 12;
const assetRoot = new URL('assets/', self.registration.scope).href;
const recognitionAsset = /^(?:vision_wasm_(?:nosimd_)?internal-[\w-]+\.(?:js|wasm)|pose_landmarker_lite-[\w-]+\.task|pose-vendor-[\w-]+\.js)$/;
let writes = Promise.resolve();

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function persist(cache, request, response) {
  // Serialize writes and trimming so concurrent downloads cannot exceed the cap.
  writes = writes.catch(() => {}).then(async () => {
    await cache.put(request, response);
    const entries = await cache.keys();
    await Promise.all(entries.slice(0, Math.max(0, entries.length - MAX_ENTRIES))
      .map((entry) => cache.delete(entry)));
  }).catch(() => {}); // Quota/private-mode failures must not break recognition.
  return writes;
}

function canStore(response, pathname) {
  if (!response.ok || response.status !== 200) return false;
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  if (pathname.endsWith('.wasm')) return type === 'application/wasm';
  if (pathname.endsWith('.js')) return /^(?:application|text)\/(?:javascript|ecmascript)$/.test(type);
  // .task has no standard MIME mapping on many static hosts (including preview).
  return !type || type === 'application/octet-stream';
}

async function cachedAsset(event, url) {
  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if (cached) return cached;
  } catch {
    // CacheStorage can be unavailable even when Service Workers are supported.
  }
  const response = await fetch(event.request);
  if (cache && canStore(response, url.pathname)) {
    event.waitUntil(persist(cache, event.request, response.clone()));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || event.request.headers.has('range') || url.search) return;
  if (!url.href.startsWith(assetRoot) || !recognitionAsset.test(url.href.slice(assetRoot.length))) return;
  event.respondWith(cachedAsset(event, url));
});
