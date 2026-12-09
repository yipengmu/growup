// Registration downloads only the small worker, never the recognition resources.
// A blocked worker must not hold up camera startup; HTTP caching remains available.
export function preparePoseCache({
  serviceWorker = globalThis.navigator?.serviceWorker,
  workerUrl = new URL(`${import.meta.env.BASE_URL}pose-cache-sw.js`, globalThis.location.href).href,
  timeoutMs = 1500,
} = {}) {
  if (!serviceWorker) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      serviceWorker.removeEventListener('controllerchange', checkController);
      resolve(ready);
    };
    const checkController = () => {
      if (serviceWorker.controller?.scriptURL === workerUrl) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    serviceWorker.addEventListener('controllerchange', checkController);
    // Register even if already controlled, so worker fixes can be installed.
    Promise.resolve().then(() => serviceWorker.register(workerUrl, { updateViaCache: 'none' }))
      .then(checkController, () => finish(false));
  });
}
