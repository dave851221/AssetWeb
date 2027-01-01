// The shell: sign-in, cache-first paint, background refresh, tabs.
//
// Load order is the whole user experience:
//   1. paint whatever is in localStorage, labelled with its age
//   2. get a fresh token silently, in the background
//   3. re-read the workbook and swap the screen underneath the reader
//
// Inverting 1 and 2 turns every visit into a blank second or two. Every failure
// mode below keeps the cached screen up and adds a banner or an amber dot -
// none of them is allowed to become a white page.

import { STORAGE, missingConfig } from "./config.js";
import * as auth from "./auth.js";
import { SilentAuthFailure } from "./auth.js";
import { DriveAccessError, DriveShapeError } from "./drive.js";
import { WorkbookShapeError } from "./parse/workbook.js";
import { readCache, clearCache, refreshAll, loadFixture } from "./store.js";
import { clearPriceCache, cacheStats } from "./market.js";
import { el, clear, dateTime, ago, errText } from "./util.js";
import { disposeIn } from "./charts.js";
import { registerWorker, onInstallable, promptInstall, isStandalone, isIOS } from "./pwa.js";

import * as overview from "./views/overview.js";
import * as assets from "./views/assets.js";
import * as positions from "./views/positions.js";
import * as pnl from "./views/pnl.js";
import * as trades from "./views/trades.js";
import * as behavior from "./views/behavior.js";
import * as salary from "./views/salary.js";
import * as selftest from "./views/selftest.js";

/** @typedef {import('./types.js').Model} Model */

/**
 * Tabs, in order of how often they get opened.
 *
 * 自我測試 is marked hidden: it is a diagnostic, not a dashboard, so it stays
 * out of the nav and is reached with `?selftest=1` or `?tab=selftest`. It is
 * still worth shipping - its structural half needs no expectations file, so if
 * AssetSync changes a column and a parser starts mis-reading it silently, that
 * board is where it shows up.
 *
 * Each tab has a two-character name and an icon as well as its full name: on
 * a phone the strip becomes an app-style bar along the bottom of the screen,
 * seven slots of about 52px, where 「交易明細」 does not fit under an icon.
 */
const VIEWS = /** @type {const} */ ([
  ["overview", "總覽", "總覽", overview, false, "M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z"],
  ["assets", "資產走勢", "走勢", assets, false, "M3 17l5.5-5.5 4 4L20 8M15 8h5v5"],
  ["positions", "持股", "持股", positions, false, "M12 3a9 9 0 1 0 9 9h-9zM15 3.5A9 9 0 0 1 20.5 9H15z"],
  ["pnl", "損益", "損益", pnl, false, "M4 20h16M7 16v-5M12 16V6M17 16v-8"],
  ["trades", "交易明細", "交易", trades, false, "M7 4L3 8l4 4M3 8h13M17 12l4 4-4 4M21 16H8"],
  ["behavior", "行為分析", "分析", behavior, false, "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 12h.01"],
  ["salary", "薪資", "薪資", salary, false, "M3 7h18v11H3zM12 10a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6.5 12.5h.01M17.5 12.5h.01"],
  ["selftest", "自我測試", "測試", selftest, true, "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5"],
]);

const SVG_NS = "http://www.w3.org/2000/svg";

/** A tab's line icon. Stroke only, in currentColor, so it follows the tab's state. */
function tabIcon(d) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "tab-ico");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @type {{model: Model|null, tab: string, arg: any, refreshing: boolean}} */
const state = { model: null, tab: VIEWS[0][0], arg: null, refreshing: false };

// Views ask the shell to jump elsewhere by dispatching an event rather than
// importing this module - boot.js already imports all of them, and an import
// back would close the cycle.
document.addEventListener("nav", (ev) => {
  const detail = /** @type {CustomEvent} */ (ev).detail;
  state.tab = detail.tab;
  state.arg = detail.arg;
  renderTabs();
  renderView();
  window.scrollTo({ top: 0 });
});

// ---------------------------------------------------------------- banners ---

/**
 * @param {string} id
 * @param {{text: string, kind?: string, action?: {label: string, run: () => void}|null,
 *          onClose?: () => void}} opts
 */
function banner(id, { text, kind = "", action = null, onClose }) {
  dismiss(id);
  const icon = kind === "bad" ? "⛔" : kind === "warn" ? "⚠️" : "ℹ️";
  $("banners").append(el("div", { class: `banner ${kind}`, dataset: { id } }, [
    el("span", { class: "icon", text: icon }),
    el("span", { class: "banner-text", text }),
    el("span", { class: "spacer" }),
    action ? el("button", { class: "btn", text: action.label, onclick: action.run }) : null,
    el("button", {
      class: "btn btn-icon", text: "✕", "aria-label": "關閉",
      onclick: () => { dismiss(id); if (onClose) onClose(); },
    }),
  ]));
}
function dismiss(id) {
  $("banners").querySelectorAll(`[data-id="${id}"]`).forEach((n) => n.remove());
}

// -------------------------------------------------------------- rendering ---

/**
 * Keep the address in step with the tab, so a reload - including the one the
 * 「有新版本」 banner asks for - comes back to the same screen. replaceState,
 * not pushState: tab switches are not pages, and the back button should leave
 * the app rather than walk through every tab visited.
 */
function syncUrl() {
  const p = new URLSearchParams(location.search);
  p.delete("symbol");
  p.delete("selftest");
  if (state.tab === VIEWS[0][0]) p.delete("tab");
  else p.set("tab", state.tab);
  const q = p.toString();
  try { history.replaceState(null, "", location.pathname + (q ? `?${q}` : "")); } catch { /* ignore */ }
}

function renderTabs() {
  const nav = $("tabs");
  nav.hidden = false;
  clear(nav);
  syncUrl();
  for (const [id, label, short, , hidden, icon] of VIEWS) {
    // A hidden tab appears only while it is the one being shown, so a deep
    // link still tells you where you are and gives you a way back out.
    if (hidden && id !== state.tab) continue;
    nav.append(el("button", {
      class: "tab", role: "tab", "aria-selected": String(id === state.tab),
      "aria-label": label,
      onclick: () => {
        // Tapping the tab you are on takes you back to its top, as in any app.
        if (id === state.tab) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
        state.tab = id;
        renderTabs();
        renderView();
        window.scrollTo({ top: 0 });
      },
    }, [
      tabIcon(icon),
      el("span", { class: "tab-full", text: label }),
      el("span", { class: "tab-short", text: short }),
    ]));
  }
}

/**
 * Tear down the ECharts instances the outgoing view created.
 *
 * Unlike hand-rolled SVG, ECharts holds a canvas, a ResizeObserver and an
 * animation frame per chart. Dropping the DOM node releases none of that, so
 * ten tab switches would leak ten charts' worth. `card()` collects the
 * instances it owns in `node.charts`; disposeIn walks them.
 */
const disposeCharts = disposeIn;

function renderView() {
  const main = $("main");
  disposeCharts(main);
  clear(main);
  if (!state.model) return;
  const entry = VIEWS.find(([id]) => id === state.tab) ?? VIEWS[0];
  const arg = state.arg;
  state.arg = null;          // one-shot: a later tab click starts clean
  try {
    main.append(entry[3].render(state.model, arg));
  } catch (err) {
    // One broken view must not take the app down with it.
    console.error(err);
    main.append(el("div", { class: "empty", text: `這個畫面畫不出來：${errText(err)}` }));
  }
  main.classList.toggle("refreshing", state.refreshing);
}

/** @param {Model} model */
function renderChrome(model) {
  const at = model.meta.fetchedAt;
  $("freshness").hidden = false;
  const stale = Date.now() - new Date(at).getTime() > 6 * 3600 * 1000;
  $("freshness").classList.toggle("stale", stale);
  // The time the NUMBERS are from - AssetSync's own run - not the moment this
  // browser happened to read the file. 「剛剛」 next to figures that are two
  // days old was the most misleading word on the screen. When the file was
  // read lives in the ⋯ menu, and the dot still turns amber when that is old.
  const asOf = model.meta.updatedAt ?? at;
  $("freshness-text").textContent = `資料 ${shortTime(asOf)}（${ago(asOf)}）`;
  $("freshness").title = `AssetSync 更新於 ${dateTime(model.meta.updatedAt)}，`
    + `本機讀取於 ${dateTime(at)}`;
  $("btn-refresh").hidden = false;
  $("menu-file").textContent = model.meta.fileName || auth.fileName() || "—";
  $("menu-fetched").textContent = dateTime(at);
  $("menu-updated").textContent = dateTime(model.meta.updatedAt);
}

/** @param {Model} model */
function show(model) {
  state.model = model;
  renderChrome(model);
  renderTabs();
  renderView();
  if (model.meta.warnings.length) {
    banner("parse", {
      text: `解析時有 ${model.meta.warnings.length} 個警告，數字可能不完整。`,
      kind: "warn",
      action: {
        label: "查看",
        run: () => { state.tab = "selftest"; renderTabs(); renderView(); },
      },
    });
  } else {
    dismiss("parse");
  }
}

/** `11/30 06:00` - the year is noise in a status line read every day. */
function shortTime(iso) {
  const full = dateTime(iso);
  return full.length > 5 ? full.slice(5) : full;
}

// ----------------------------------------------------------------- errors ---

/**
 * A dead end with a sentence.
 *
 * `wipe` is only true when access is genuinely gone. A mis-picked file or a
 * temporarily malformed workbook must not cost the user the cached data they
 * could otherwise still read.
 */
function blocked(text, withRepick, wipe = false) {
  if (wipe) clearCache();
  state.model = null;
  $("tabs").hidden = true;
  $("freshness").hidden = true;
  $("btn-refresh").hidden = true;
  const main = $("main");
  disposeCharts(main);
  clear(main);
  main.append(el("section", { class: "gate" }, [
    el("h1", { text: "無法載入" }),
    el("p", { class: "gate-lead", text }),
    withRepick
      ? el("button", { class: "btn btn-primary btn-lg", text: "重新選擇檔案", onclick: repick })
      : null,
  ]));
}

/**
 * Everything that can go wrong on the way in, turned into a sentence.
 *
 * @param {any} err
 */
function handle(err) {
  if (err instanceof SilentAuthFailure) {
    // Not an error, and not worth a banner: it is simply how this flow works.
    // Google's token popup must be opened by a click, so a lapsed token means
    // the next refresh has to be the user's. The screen already carries both
    // halves of that message - the data timestamp and a 重新整理資料 button -
    // so all this adds is the amber dot saying "this is not live".
    console.debug("需要使用者按一下才能換 token（Google 的彈出視窗限制）");
    $("freshness").classList.add("stale");
    $("btn-refresh").title = "資料是上次載入的。按一下重新確認身分並更新。";
    return;
  }
  console.warn(err);
  if (err instanceof WorkbookShapeError) {
    blocked(`這份檔案不是 AssetSync 的試算表，請重新選擇。（${err.message}）`, true);
    return;
  }
  if (err instanceof DriveShapeError) {
    blocked(err.message, true);
    return;
  }
  if (err instanceof DriveAccessError) {
    // 404 means moved or deleted, 403 means the share is gone. Both are fixed
    // by picking again; neither justifies discarding the cache, since the file
    // may well come back.
    blocked(`${err.message}。請重新選擇檔案。`, true);
    return;
  }
  if (String(err.message) === "NO_FILE") {
    repick();
    return;
  }
  banner("net", {
    text: navigator.onLine
      ? `更新資料失敗：${errText(err)}`
      : "目前離線，顯示的是上次載入的資料。",
    kind: "warn",
    action: { label: "重試", run: () => refresh({ interactive: false }) },
  });
}

// ------------------------------------------------------------------ flows ---

async function refresh({ interactive }) {
  if (state.refreshing) return;
  state.refreshing = true;
  $("main").classList.add("refreshing");     // hold the old render, no skeleton flash
  /** @type {HTMLButtonElement} */ ($("btn-refresh")).disabled = true;
  try {
    const model = await refreshAll({ interactive });
    dismiss("net");
    $("btn-refresh").title = "";      // a successful load clears the amber hint
    show(model);
    auth.whoami().then((mail) => { if (mail) $("menu-user").textContent = mail; });
  } catch (err) {
    handle(err);
  } finally {
    state.refreshing = false;
    $("main").classList.remove("refreshing");
    /** @type {HTMLButtonElement} */ ($("btn-refresh")).disabled = false;
    $("main").classList.toggle("refreshing", false);
  }
}

async function start() {
  // Only when we have nothing usable: signIn() opens a popup, and the stored
  // token already covers reloads inside the hour.
  if (!auth.hasToken()) {
    try {
      await auth.signIn();
    } catch (err) {
      const note = $("gate-note");
      if (note) note.textContent = `登入失敗：${errText(err)}`;
      return;
    }
  }
  if (!auth.fileId()) {
    const picked = await auth.pickFile();
    if (!picked) return;
  }
  await refresh({ interactive: true });
}

async function repick() {
  try {
    if (!auth.hasToken()) await auth.signIn();
    const picked = await auth.pickFile();
    if (!picked) return;
    clearCache();
    await refresh({ interactive: true });
  } catch (err) {
    handle(err);
  }
}

function signOut() {
  auth.forget();
  clearCache();
  try {
    localStorage.removeItem(STORAGE.FILE_ID);
    localStorage.removeItem(STORAGE.FILE_NAME);
  } catch { /* ignore */ }
  location.reload();
}

// ------------------------------------------------------------------- boot ---

/** How much price history is on disk, in the menu's info block. */
function showPriceCache() {
  const { symbols, bytes } = cacheStats();
  $("menu-prices").textContent = symbols
    ? `${symbols} 檔 · ${Math.round(bytes / 1024)} KB`
    : "無";
}

function wireMenu() {
  const panel = $("menu-panel");
  $("btn-menu").addEventListener("click", (ev) => {
    ev.stopPropagation();
    panel.hidden = !panel.hidden;
    $("btn-menu").setAttribute("aria-expanded", String(!panel.hidden));
  });
  document.addEventListener("click", (ev) => {
    if (!panel.hidden && !panel.contains(/** @type {Node} */ (ev.target))) panel.hidden = true;
  });
  // Both of these are clicks, so they may open Google's popup if the token has
  // lapsed - which is the only moment we are allowed to.
  $("menu-refresh").addEventListener("click", () => refresh({ interactive: true }));
  $("menu-repick").addEventListener("click", repick);
  // Historical prices are cached per symbol so a session stays inside the
  // anonymous request ceiling. Clearing is the escape hatch when a series looks
  // wrong or stale - it costs nothing but a refetch.
  $("menu-clear-prices").addEventListener("click", () => {
    clearPriceCache();
    showPriceCache();
  });
  $("menu-signout").addEventListener("click", signOut);
  $("btn-refresh").addEventListener("click", () => refresh({ interactive: true }));
  // Any choice closes the menu; it used to stay open over the content.
  panel.addEventListener("click", (ev) => {
    if (/** @type {HTMLElement} */ (ev.target).closest(".menu-item")) {
      panel.hidden = true;
      $("btn-menu").setAttribute("aria-expanded", "false");
    }
  });
  wireInstall();
  showPriceCache();
}

// ------------------------------------------------------------------ app ---

const INSTALL_HINT = "aw.installHint";

/**
 * Offer 「安裝成 App」 wherever there is a way to do it.
 *
 * Chrome and Edge hand over a real prompt (`beforeinstallprompt`), which the
 * ⋯ menu then fires. iOS Safari has no prompt at all - the only route is the
 * share sheet - so there the item explains that instead. Inside the installed
 * app the item disappears.
 *
 * On a phone, the first visit also gets one dismissible banner, because a menu
 * item nobody opens is not discoverable. Dismissing it is remembered.
 */
function wireInstall() {
  const item = $("menu-install");
  if (isStandalone()) return;

  const iosHint = "在 Safari 點下方的「分享」按鈕，選「加入主畫面」，就會像 App 一樣出現在桌面。";
  const hinted = () => { try { return localStorage.getItem(INSTALL_HINT) === "1"; } catch { return true; } };
  const remember = () => { try { localStorage.setItem(INSTALL_HINT, "1"); } catch { /* ignore */ } };
  const phone = window.matchMedia("(max-width: 700px)").matches;

  if (isIOS()) {
    item.hidden = false;
    item.addEventListener("click", () => banner("install", { text: iosHint }));
    if (phone && !hinted()) {
      banner("install", {
        text: "可以把這個網站加到主畫面當 App 用。" + iosHint,
        action: { label: "知道了", run: () => { remember(); dismiss("install"); } },
      });
    }
    return;
  }

  const install = async () => {
    remember();
    dismiss("install");
    await promptInstall();
  };
  item.addEventListener("click", install);
  onInstallable((can) => {
    item.hidden = !can;
    if (!can) dismiss("install");
    else if (phone && !hinted()) {
      banner("install", {
        text: "可以把這個網站安裝成 App，從主畫面直接打開、離線也能看上次的資料。",
        action: { label: "安裝", run: install },
        onClose: remember,
      });
    }
  });
}

/** The worker cached a newer version: say so, and let the reader pick the moment. */
function updateReady() {
  banner("update", {
    text: "有新版本了。",
    kind: "info",
    action: { label: "重新載入", run: () => location.reload() },
  });
}

/**
 * Offline development: `?dev=1` reads dev-data.xlsx and skips Google entirely.
 *
 * The fixture is the workbook itself, not a pre-parsed snapshot, so this path
 * exercises the real parser - which is where all the complexity lives. It is
 * gitignored: it holds real account data.
 */
async function devMode() {
  const model = await loadFixture();
  banner("dev", {
    text: "開發模式：資料來自本機 dev-data.xlsx，沒有經過任何驗證。",
    kind: "warn",
  });
  show(model);
}

/**
 * What to do when config.js is not filled in yet.
 *
 * Names the missing keys and where each one comes from, because "it failed
 * inside Google's SDK" is the least actionable error this app could give.
 */
function setupScreen(missing) {
  const WHERE = {
    GOOGLE_CLIENT_ID: "APIs & Services → Credentials → Create OAuth client ID → Web application。"
      + "授權來源填 http://localhost:8899 、 http://127.0.0.1:8899 、 https://dave851221.github.io，"
      + "Redirect URI 留空。",
    GOOGLE_API_KEY: "同一頁 → Create credentials → API key。"
      + "建好後按 Edit，Application restrictions 選 Websites 並填上同樣的來源，"
      + "API restrictions 限定 Google Picker API。",
    GOOGLE_APP_ID: "Google Cloud 首頁 Project info 的「專案編號」（Project number），"
      + "也就是 client ID 開頭那串數字。",
  };
  const main = $("main");
  clear(main);
  main.append(el("section", { class: "gate" }, [
    el("h1", { text: "尚未設定" }),
    el("p", { class: "gate-lead", html: `請填好 <code>js/config.js</code> 裡的 ${missing.length} 個值：` }),
    el("ul", { class: "setup-list" }, missing.map((k) => el("li", {}, [
      el("code", { text: k }),
      el("span", { text: "　" + (WHERE[k] || "") }),
    ]))),
    el("p", {
      class: "gate-lead",
      html: "三個值必須來自<b>同一個 GCP 專案</b>，並且該專案要啟用 "
        + "<b>Google Picker API</b> 與 <b>Google Drive API</b>。",
    }),
    el("p", {
      class: "gate-lead",
      html: "只想先看資料解析結果的話，用 <code>?dev=1</code> 開啟離線模式。",
    }),
  ]));
}

async function main() {
  wireMenu();
  registerWorker(updateReady);

  const params = new URLSearchParams(location.search);
  // Deep links, for checking one view in one step instead of loading and then
  // clicking: ?selftest=1 for the report card, ?tab=<id> for any view.
  if (params.has("selftest")) state.tab = "selftest";
  const wanted = params.get("tab");
  if (wanted && VIEWS.some(([id]) => id === wanted)) state.tab = wanted;
  // ?symbol=2330 opens 交易明細 already filtered, so a stock can be linked to.
  const symbol = params.get("symbol");
  if (symbol) { state.tab = "trades"; state.arg = symbol; }

  if (params.has("dev")) {
    try { await devMode(); } catch (err) { blocked(errText(err), false); }
    return;
  }

  const missing = missingConfig();
  if (missing.length) {
    setupScreen(missing);
    return;
  }

  // 1. Cache first - the screen is up before anything touches the network.
  const cached = readCache();
  if (cached && auth.fileId()) show(cached);
  else $("btn-signin").addEventListener("click", start);

  // 2. Then the SDKs, then whatever token we already have, then fresh data.
  await connect(Boolean(cached && auth.fileId()));
  wireResume();
}

/**
 * Load Google's SDKs and, if there is something on screen, refresh it.
 *
 * Offline is an ordinary state for an installed app, not an error: the cached
 * screen stays, the banner says why nothing is updating, and the first
 * `online` event tries again by itself.
 *
 * @param {boolean} haveScreen
 */
async function connect(haveScreen) {
  try {
    await auth.init();
  } catch (err) {
    if (!navigator.onLine) {
      if (haveScreen) banner("net", { text: "目前離線，顯示的是上次載入的資料。", kind: "warn" });
      else blocked("目前離線，而這台裝置上還沒有載入過資料。連上網路後會自動重試。", false);
      window.addEventListener("online", () => {
        dismiss("net");
        if (!haveScreen) location.reload();
        else connect(true);
      }, { once: true });
    } else if (haveScreen) {
      banner("net", { text: `Google 服務載入失敗：${errText(err)}`, kind: "warn" });
    } else {
      blocked(`Google 服務載入失敗：${errText(err)}`, false);
    }
    return;
  }
  if (haveScreen) await refresh({ interactive: false });
}

/**
 * Coming back to the app is when it should catch up.
 *
 * An installed app is resumed far more often than it is launched, and resuming
 * runs no code of its own - so the data would sit at whatever it was when the
 * app was last in front. While the token from the last sign-in is still good
 * (an hour), a stale screen refreshes silently on return; after that it is the
 * usual amber dot and one tap.
 */
function wireResume() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !state.model || state.refreshing) return;
    const age = Date.now() - new Date(state.model.meta.fetchedAt).getTime();
    if (age > 15 * 60 * 1000 && auth.hasToken()) refresh({ interactive: false });
  });
}

main();
