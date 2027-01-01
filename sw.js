// The service worker: an offline app shell that updates itself.
//
// What it caches is the PROGRAM - html, css, the modules, the two vendored
// libraries, the icons. Never the data: the parsed workbook already lives in
// localStorage (store.js), the xlsx bytes come from Drive with a token, and
// quotes come from FinMind. Every cross-origin request passes straight through,
// and same-origin files are cached only by extension, so dev-data.xlsx - real
// account data on a developer's machine - can never land in here.
//
// ## Why not a version number
//
// The usual shape is "bump CACHE_VERSION on every deploy". This project has no
// build step, so that number would be bumped by hand, which means it would be
// forgotten, which means a phone would keep running last month's code with no
// way to tell. So the shell revalidates itself instead: after a page has
// loaded, it asks this worker to re-fetch every cached file (`no-cache`, so an
// unchanged file costs a 304) and compare bytes. Any difference builds a whole
// new generation of the cache from that one consistent set of responses, and
// the page is told a new version is ready.
//
// ## Never a mixture of two versions
//
// README's warning about `python -m http.server` is the failure this has to
// avoid: half the modules from one deploy and half from the next, surfacing as
// "Cannot read properties of undefined" in a file that is correct on disk. So:
//
//   - a generation is built complete and only then becomes current - nothing
//     is ever updated file by file in place;
//   - each page is pinned to the generation that served its HTML, so a swap
//     that lands while its modules are still loading does not reach it;
//   - the update check only runs once a page has finished loading.
//
// The new generation takes effect on the next load, which the page offers as
// a 重新載入 button rather than doing it under the reader.

const PREFIX = "aw-shell-";

/**
 * Everything the app needs to start offline. A file missing here still works
 * online - it is cached the first time it is fetched - so this list is about
 * the very first offline launch, not about correctness.
 */
const SHELL = [
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "vendor/xlsx.full.min.js",
  "vendor/echarts.min.js",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/favicon-32.png",
  "icons/apple-touch-icon.png",
  "js/auth.js",
  "js/boot.js",
  "js/charts.js",
  "js/config.js",
  "js/drive.js",
  "js/exposure.js",
  "js/fifo.js",
  "js/flows.js",
  "js/income.js",
  "js/market.js",
  "js/model.js",
  "js/period.js",
  "js/pwa.js",
  "js/salary.js",
  "js/selftest.js",
  "js/store.js",
  "js/types.js",
  "js/util.js",
  "js/parse/adjustments.js",
  "js/parse/broker.js",
  "js/parse/cells.js",
  "js/parse/history.js",
  "js/parse/manual.js",
  "js/parse/salary.js",
  "js/parse/trades.js",
  "js/parse/workbook.js",
  "js/views/assets.js",
  "js/views/behavior.js",
  "js/views/overview.js",
  "js/views/parts.js",
  "js/views/pnl.js",
  "js/views/positions.js",
  "js/views/salary.js",
  "js/views/selftest.js",
  "js/views/trades.js",
];

/** Same-origin files that may be cached. Anything else - .xlsx above all - is not. */
const CACHEABLE = /\.(?:html|js|css|png|svg|webmanifest)$/;

const SCOPE = new URL(self.registration.scope).pathname;

/** clientId -> the generation that served that page's HTML. */
const pinned = new Map();

// ----------------------------------------------------------- generations ---

/** The newest generation's cache name, or null before the first install. */
async function latest() {
  const names = (await caches.keys()).filter((n) => n.startsWith(PREFIX)).sort();
  return names.length ? names[names.length - 1] : null;
}

/** A name that sorts after every earlier one. */
const nextName = () => PREFIX + String(Date.now()).padStart(15, "0");

/** Keep the current generation and drop the rest. */
async function prune(keep) {
  for (const n of await caches.keys()) {
    if (n.startsWith(PREFIX) && n !== keep) await caches.delete(n);
  }
}

/**
 * Fetch the whole shell fresh and store it as a new generation.
 *
 * All or nothing: if any file fails the install fails, and whatever worker and
 * generation were running before keep running - better last week's complete
 * app than this week's broken one.
 */
async function build() {
  const responses = await Promise.all(SHELL.map(async (path) => {
    const res = await fetch(path, { cache: "reload" });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return [path, res];
  }));
  const name = nextName();
  const cache = await caches.open(name);
  await Promise.all(responses.map(([path, res]) => cache.put(path, res)));
  return name;
}

/** Byte equality - a deploy that changes one character must count. */
function same(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/**
 * Revalidate every cached file. Returns true when a new generation was built.
 *
 * Offline or a server hiccup ends the check quietly with nothing changed: the
 * running generation is complete and keeps working, and the next check will
 * try again.
 */
async function check() {
  const current = await latest();
  if (!current) return false;
  const cache = await caches.open(current);
  const keys = await cache.keys();

  let fresh;
  try {
    fresh = await Promise.all(keys.map(async (req) => {
      const res = await fetch(req.url, { cache: "no-cache" });
      return { req, res };
    }));
  } catch {
    return false;
  }
  // 404 means the file was deleted upstream; it simply does not carry over.
  if (fresh.some(({ res }) => !res.ok && res.status !== 404)) return false;

  let changed = false;
  /** @type {{req: Request, res: Response}[]} */
  const keepers = [];
  for (const { req, res } of fresh) {
    if (res.status === 404) { changed = true; continue; }
    const old = await cache.match(req);
    const [a, b] = await Promise.all([
      res.clone().arrayBuffer(), old ? old.arrayBuffer() : Promise.resolve(null),
    ]);
    if (!b || !same(a, b)) changed = true;
    keepers.push({ req, res });
  }
  if (!changed) return false;

  const name = nextName();
  const next = await caches.open(name);
  await Promise.all(keepers.map(({ req, res }) => next.put(req, res)));
  await prune(name);
  return true;
}

async function broadcast(msg) {
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage(msg);
}

// ------------------------------------------------------------- lifecycle ---

let replacing = false;

self.addEventListener("install", (ev) => {
  ev.waitUntil((async () => {
    // A new sw.js means a new deploy: take the whole shell fresh, so its file
    // list and its contents come from the same commit.
    replacing = Boolean(await latest());
    await build();
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil((async () => {
    await prune(await latest());
    await self.clients.claim();
    // Pages that were already open are running the previous version.
    if (replacing) await broadcast({ type: "update-ready" });
  })());
});

self.addEventListener("message", (ev) => {
  if (ev.data?.type !== "check") return;
  ev.waitUntil(check().then((updated) => {
    if (updated) return broadcast({ type: "update-ready" });
    return undefined;
  }));
});

// ----------------------------------------------------------------- fetch ---

/** The generation a request should be served from. */
async function generationFor(clientId) {
  const name = clientId && pinned.get(clientId);
  if (name && await caches.has(name)) return name;
  return latest();
}

/**
 * The app's own HTML: cache first, always.
 *
 * That is what makes the installed app open instantly and offline. Freshness
 * is the update check's job, after load - never a network round trip in front
 * of the first paint.
 */
async function appPage(ev) {
  const name = await latest();
  if (name) {
    pinned.set(ev.resultingClientId, name);
    if (pinned.size > 16) {
      for (const id of pinned.keys()) {
        if (id !== ev.resultingClientId && !(await self.clients.get(id))) pinned.delete(id);
      }
    }
    const hit = await (await caches.open(name)).match("index.html");
    if (hit) return hit;
  }
  return fetch(ev.request);
}

/** Any other page (privacy, terms): network first, the cache only offline. */
async function otherPage(req) {
  try {
    return await fetch(req);
  } catch (err) {
    const name = await latest();
    const hit = name ? await (await caches.open(name)).match(req, { ignoreSearch: true }) : null;
    if (hit) return hit;
    throw err;
  }
}

async function asset(ev) {
  const name = await generationFor(ev.clientId);
  if (name) {
    const cache = await caches.open(name);
    const hit = await cache.match(ev.request);
    if (hit) return hit;
    const res = await fetch(ev.request);
    // A file the SHELL list forgot: keep it, so the next offline launch has it.
    if (res.ok) await cache.put(ev.request, res.clone());
    return res;
  }
  return fetch(ev.request);
}

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Google sign-in, Drive, FinMind: none of it is ours to cache.
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;

  if (req.mode === "navigate") {
    const rest = url.pathname.slice(SCOPE.length);
    ev.respondWith(rest === "" || rest === "index.html" ? appPage(ev) : otherPage(req));
    return;
  }
  if (!CACHEABLE.test(url.pathname) || url.pathname.endsWith("/sw.js")) return;
  ev.respondWith(asset(ev));
});
