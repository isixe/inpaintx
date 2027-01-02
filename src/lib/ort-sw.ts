/*
 * Registers public/sw.js, which serves the oversized onnxruntime WASM builds
 * on hosts that cannot host them raw (see sw.js and astro.config.mjs).
 * Inference init paths await this helper so the worker is controlling fetches
 * before the ORT runtime requests its WASM assets.
 */

const REGISTER_TIMEOUT_MS = 5000;

let ready: Promise<boolean> | null = null;

/**
 * Registers the ORT service worker and resolves to true once it controls the
 * page. Resolves to false when unsupported (dev server, Electron) or when the
 * worker is not ready in time; inference then relies on raw assets.
 */
export function ensureOrtServiceWorker(): Promise<boolean> {
  ready ??= (async () => {
    if (!import.meta.env.PROD) return false;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
    if (/Electron/i.test(navigator.userAgent)) return false;
    try {
      const registration = await withTimeout(navigator.serviceWorker.register('/sw.js'));
      if (!registration) return false;
      await withTimeout(navigator.serviceWorker.ready);
      return true;
    } catch {
      return false;
    }
  })();
  return ready;
}

function withTimeout<T>(promise: Promise<T>): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), REGISTER_TIMEOUT_MS)),
  ]);
}
