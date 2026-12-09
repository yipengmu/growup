import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { preparePoseCache } from '../src/pose-cache.js';

const workerSource = await readFile(new URL('../public/pose-cache-sw.js', import.meta.url), 'utf8');
const origin = 'https://growup.test';
const model = '/assets/pose_landmarker_lite-first.task';
const binary = '/assets/vision_wasm_internal-first.wasm';
const workerUrl = `${origin}/pose-cache-sw.js`;

function worker({ storageFailure = false, writeFailure = false } = {}) {
  const handlers = new Map();
  const entries = new Map();
  const requests = [];
  let offline = false;
  let networkResponse;
  const cache = {
    match: async (request) => entries.get(request.url)?.clone(),
    put: async (request, response) => {
      if (writeFailure) throw new Error('quota exceeded');
      entries.set(request.url, response.clone());
    },
    keys: async () => [...entries.keys()].map((url) => new Request(url)),
    delete: async (request) => entries.delete(request.url),
  };
  vm.runInNewContext(workerSource, {
    URL,
    self: {
      registration: { scope: `${origin}/` },
      addEventListener: (type, handler) => handlers.set(type, handler),
      skipWaiting: async () => {}, clients: { claim: async () => {} },
    },
    caches: { open: async () => {
      if (storageFailure) throw new Error('storage blocked');
      return cache;
    } },
    fetch: async (request) => {
      requests.push(request.url);
      if (offline) throw new Error('offline');
      return networkResponse?.clone() ?? new Response('recognition bytes', {
        headers: { 'content-type': request.url.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' },
      });
    },
  });
  return {
    entries, requests,
    setOffline: () => { offline = true; },
    respondWith: (response) => { networkResponse = response; },
    async get(path, init) {
      let response;
      const work = [];
      handlers.get('fetch')({
        request: new Request(new URL(path, origin), init),
        respondWith: (pending) => { response = pending; },
        waitUntil: (pending) => { work.push(pending); },
      });
      if (!response) return undefined;
      const result = await response;
      await Promise.all(work);
      return result;
    },
  };
}

test('recognition model and WASM are downloaded once and reused offline', async () => {
  const sw = worker();
  for (const path of [model, binary]) assert.equal(await (await sw.get(path)).text(), 'recognition bytes');
  sw.setOffline();
  for (const path of [model, binary]) assert.equal(await (await sw.get(path)).text(), 'recognition bytes');
  assert.equal(sw.requests.length, 2);
});

test('content changes use a new cache key and never return the previous version', async () => {
  const sw = worker();
  await sw.get(model);
  sw.respondWith(new Response('updated model', { headers: { 'content-type': 'application/octet-stream' } }));
  assert.equal(await (await sw.get('/assets/pose_landmarker_lite-second.task')).text(), 'updated model');
  assert.equal(await (await sw.get(model)).text(), 'recognition bytes');
  assert.equal(sw.requests.length, 2);
});

test('unavailable or full storage falls back to successful network responses', async () => {
  for (const options of [{ storageFailure: true }, { writeFailure: true }]) {
    const sw = worker(options);
    assert.equal((await sw.get(model)).status, 200);
    assert.equal((await sw.get(model)).status, 200);
    assert.equal(sw.entries.size, 0);
    assert.equal(sw.requests.length, 2);
  }
});

test('failed downloads and HTML fallback responses are not cached', async () => {
  for (const response of [
    new Response('missing', { status: 404 }),
    new Response('<html>fallback</html>', { headers: { 'content-type': 'text/html' } }),
  ]) {
    const sw = worker();
    sw.respondWith(response);
    await sw.get(model);
    assert.equal(sw.entries.size, 0);
  }
  const sw = worker();
  sw.setOffline();
  await assert.rejects(sw.get(model), /offline/);
  assert.equal(sw.entries.size, 0);
});

test('model responses without a MIME mapping are cached on static hosts', async () => {
  const sw = worker();
  sw.respondWith(new Response(new Uint8Array([1, 2, 3])));
  await sw.get(model);
  sw.setOffline();
  assert.deepEqual(new Uint8Array(await (await sw.get(model)).arrayBuffer()), new Uint8Array([1, 2, 3]));
  assert.equal(sw.requests.length, 1);
});

test('worker caches vendor and both WASM loaders, and ignores unrelated requests', async () => {
  const sw = worker();
  sw.respondWith(new Response('script', { headers: { 'content-type': 'text/javascript; charset=utf-8' } }));
  for (const path of [
    '/assets/pose-vendor-abc.js', '/assets/vision_wasm_internal-abc.js',
    '/assets/vision_wasm_nosimd_internal-abc.js',
  ]) await sw.get(path);
  assert.equal(sw.entries.size, 3);
  for (const path of [
    '/', '/assets/index-abc.js', '/assets/three-vendor-abc.js', '/assets/fruit-music-abc.mp3',
    '/mediapipe/models/pose_landmarker_lite.task', `${model}?reload=1`, `https://other.test${model}`,
  ]) assert.equal(await sw.get(path), undefined);
  assert.equal(await sw.get(model, { method: 'POST' }), undefined);
  assert.equal(await sw.get(model, { headers: { range: 'bytes=0-10' } }), undefined);
  assert.equal(sw.requests.length, 3);
});

test('old resource versions are bounded even with concurrent downloads', async () => {
  const sw = worker();
  await Promise.all(Array.from({ length: 16 }, (_, i) => sw.get(`/assets/pose_landmarker_lite-version${i}.task`)));
  assert.equal(sw.entries.size, 12);
  assert.equal(sw.entries.has(`${origin}/assets/pose_landmarker_lite-version0.task`), false);
  assert.equal(sw.entries.has(`${origin}/assets/pose_landmarker_lite-version15.task`), true);
});

function serviceWorker() {
  const events = new EventTarget();
  events.register = async () => ({});
  return events;
}

test('registration waits for control before the first recognition download', async () => {
  const sw = serviceWorker();
  const ready = preparePoseCache({ serviceWorker: sw, workerUrl });
  sw.controller = { scriptURL: workerUrl };
  sw.dispatchEvent(new Event('controllerchange'));
  assert.equal(await ready, true);
});

test('existing controller still checks for worker updates', async () => {
  const sw = serviceWorker();
  sw.controller = { scriptURL: workerUrl };
  let registrations = 0;
  sw.register = async (url, options) => {
    assert.equal(url, workerUrl);
    assert.equal(options.updateViaCache, 'none');
    registrations++;
  };
  assert.equal(await preparePoseCache({ serviceWorker: sw, workerUrl }), true);
  assert.equal(registrations, 1);
});

test('unsupported, rejected or slow registration cannot block startup', async () => {
  assert.equal(await preparePoseCache({ serviceWorker: null, workerUrl }), false);
  const rejected = serviceWorker();
  rejected.register = async () => { throw new Error('blocked'); };
  assert.equal(await preparePoseCache({ serviceWorker: rejected, workerUrl }), false);
  const slow = serviceWorker();
  slow.register = () => new Promise(() => {});
  assert.equal(await preparePoseCache({ serviceWorker: slow, workerUrl, timeoutMs: 10 }), false);
});
