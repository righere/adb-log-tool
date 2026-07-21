import { createTauriTransport } from "./tauri.js";
import { createWebSocketTransport } from "./websocket.js";

/**
 * Detect the Tauri runtime and return its `{ invoke, listen }` handle, or null.
 *
 * `window.__TAURI__` is injected during page load and may not be present when
 * this module first evaluates, so callers should also use `whenTauriReady` to
 * cover late injection instead of relying on a single check.
 */
export function getTauri() {
  const t = (typeof window !== "undefined" && window.__TAURI__) || null;
  if (!t) return null;
  const invoke =
    t.core && typeof t.core.invoke === "function"
      ? t.core.invoke.bind(t.core)
      : typeof t.invoke === "function"
      ? t.invoke.bind(t)
      : null;
  const listen =
    t.event && typeof t.event.listen === "function"
      ? t.event.listen.bind(t.event)
      : typeof t.listen === "function"
      ? t.listen.bind(t)
      : null;
  return invoke && listen ? { invoke, listen } : null;
}

/**
 * Poll briefly for late `__TAURI__` injection. Calls `cb(tauri|null)` once,
 * with the handle if it appears within ~5s, else null.
 */
export function whenTauriReady(cb) {
  const now = getTauri();
  if (now) {
    cb(now);
    return;
  }
  let tries = 0;
  const iv = setInterval(() => {
    const t = getTauri();
    if (t) {
      clearInterval(iv);
      cb(t);
    } else if (++tries > 50) {
      clearInterval(iv);
      cb(null);
    }
  }, 100);
}

/** Build the transport for the current environment. */
export function createTransport(tauri) {
  return tauri ? createTauriTransport(tauri) : createWebSocketTransport();
}
