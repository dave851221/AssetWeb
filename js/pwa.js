// The installable-app half of the shell: service worker registration, the
// "a new version is ready" signal, and the install prompt.
//
// Everything here is optional by construction. A browser without service
// workers, a blocked registration, an iOS Safari with no install prompt - each
// of those leaves the site working exactly as it did before it was an app.

const params = new URLSearchParams(location.search);

/** Running as an installed app rather than in a browser tab. */
export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches
  || /** @type {any} */ (navigator).standalone === true;

/**
 * iPhone or iPad, including an iPad that reports itself as a Mac.
 *
 * Needed because iOS has no install prompt at all: the only way in is Safari's
 * share sheet, so the page has to say so in words.
 */
export const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/**
 * Register the worker in sw.js and report when a newer version has been cached.
 *
 * Not on localhost unless `?sw=1`. The dev server exists to defeat caching -
 * a worker serving yesterday's modules is exactly the bug ops/web_serve.py was
 * written to prevent - so a worker left over from a `?sw=1` session is removed
 * on the next plain local load.
 *
 * @param {() => void} onUpdate called once a new version is ready to load
 */
export function registerWorker(onUpdate) {
  if (!("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (local && !params.has("sw")) {
    sw.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
    return;
  }

  // A page that was not controlled at load came from the network, so it is
  // already the newest code - the first install's announcement is not news.
  const controlled = Boolean(sw.controller);
  sw.addEventListener("message", (ev) => {
    if (ev.data?.type === "update-ready" && controlled) onUpdate();
  });

  sw.register("sw.js", { updateViaCache: "none" }).catch((err) => {
    console.warn("service worker 註冊失敗", err);
  });

  // Revalidate only after the page has fully loaded: the worker must not swap
  // generations while this page's modules are still arriving. Then again
  // whenever the app comes back to the foreground after a while - an installed
  // app is resumed far more often than it is launched.
  const KEY = "aw.swCheck";
  const check = () => {
    try {
      const last = Number(localStorage.getItem(KEY) || 0);
      if (Date.now() - last < 30 * 60 * 1000) return;
      localStorage.setItem(KEY, String(Date.now()));
    } catch { /* storage off: just check */ }
    sw.controller?.postMessage({ type: "check" });
  };
  if (document.readyState === "complete") setTimeout(check, 2000);
  else window.addEventListener("load", () => setTimeout(check, 2000), { once: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
}

/** @type {any} */
let deferred = null;
/** @type {Set<(can: boolean) => void>} */
const listeners = new Set();

window.addEventListener("beforeinstallprompt", (ev) => {
  // Held rather than shown: Chrome's own mini-bar would cover the bottom tab
  // strip on a phone. The ⋯ menu offers the same prompt instead.
  ev.preventDefault();
  deferred = ev;
  listeners.forEach((fn) => fn(true));
});
window.addEventListener("appinstalled", () => {
  deferred = null;
  listeners.forEach((fn) => fn(false));
});

/** @param {(can: boolean) => void} fn told whenever installability changes */
export function onInstallable(fn) {
  listeners.add(fn);
  fn(Boolean(deferred));
}

/** Show the browser's install dialog. Resolves true if the user accepted. */
export async function promptInstall() {
  if (!deferred) return false;
  const ev = deferred;
  deferred = null;
  ev.prompt();
  const choice = await ev.userChoice.catch(() => null);
  listeners.forEach((fn) => fn(false));
  return choice?.outcome === "accepted";
}
