// Periods: the window 損益, 行為分析 and 交易明細 can be narrowed to.
//
// The trading record only grows. Without a window, every chart on those pages
// covers everything since the first trade, and two things go wrong as years
// pile up: per-stock rankings get longer until nobody reads them, and the
// numbers that describe a habit (win rate, holding days, where buys land) keep
// averaging in years that no longer describe how the account is traded.
//
// So those pages share one set of windows - the last twelve months, each
// calendar year that has data, and everything - and open on the last twelve
// months. 資產走勢 keeps its own presets (rangeRow in parts.js): it is a time
// series, and its windows are about how far back the curve reaches, not which
// trades count.
//
// Days are local calendar days throughout. `toISOString()` is UTC, which in
// Taipei is still yesterday until 8 AM - fine for a timestamp, wrong for "which
// day is it".

import { el } from "./util.js";

/**
 * @typedef {object} Period
 * @property {string} key       "12M", a year like "2025", or "ALL"
 * @property {string} label     what the control shows
 * @property {string|null} from first day inside, inclusive; null = no lower bound
 * @property {string|null} to   last day inside, inclusive; null = no upper bound
 * @property {string} end       the day the window is valued at: `to`, or today if sooner
 */

/** `YYYY-MM-DD` for a Date, in local time. */
export function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-`
    + String(d.getDate()).padStart(2, "0");
}

/** `day` moved by `n` calendar days. */
export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d);
}

/**
 * The windows to offer, newest first.
 *
 * Only years that have something in them are listed, so the control never
 * offers an empty page - and it grows by itself as the record does.
 *
 * @param {Iterable<number|string>} years years that have data
 * @param {string} [today]
 * @returns {Period[]}
 */
export function periods(years, today = localDay()) {
  const [y, mo, da] = today.split("-").map(Number);
  // A year ago tomorrow, so the window is exactly 365 or 366 days long. Built
  // from parts rather than by subtracting days, so 29 Feb lands on 1 Mar.
  const yearAgo = addDays(localDay(new Date(y - 1, mo - 1, da)), 1);
  /** @type {Period[]} */
  const list = [{ key: "12M", label: "近 12 個月", from: yearAgo, to: today, end: today }];
  const distinct = [...new Set([...years].map(Number))]
    .filter((v) => Number.isInteger(v) && v > 1900 && v <= y)
    .sort((a, b) => b - a);
  for (const year of distinct) {
    const to = `${year}-12-31`;
    list.push({ key: String(year), label: String(year), from: `${year}-01-01`, to, end: to < today ? to : today });
  }
  list.push({ key: "ALL", label: "全部", from: null, to: null, end: today });
  return list;
}

/**
 * Whether a `YYYY-MM-DD` day falls inside the window.
 *
 * @param {string|null|undefined} day
 * @param {Period} p
 */
export const inPeriod = (day, p) => !!day
  && (p.from === null || day >= p.from)
  && (p.to === null || day <= p.to);

/**
 * Whether a whole calendar year lies inside the window - for the amounts the
 * workbook only dates to the year, which can be counted in a window only when
 * the window cannot cut the year in half.
 *
 * @param {number} year
 * @param {Period} p
 */
export const yearInside = (year, p) =>
  (p.from === null || `${year}-01-01` >= p.from) && (p.to === null || `${year}-12-31` <= p.to);

/** The years a window touches, oldest first; null when it is unbounded. */
export function yearsOf(p) {
  if (p.from === null || p.to === null) return null;
  const out = [];
  for (let y = Number(p.from.slice(0, 4)); y <= Number(p.to.slice(0, 4)); y += 1) out.push(y);
  return out;
}

const storeKey = (page) => `aw.period.${page}`;

/**
 * The window a page should open on: the one picked last time if it still
 * exists, otherwise the last twelve months.
 *
 * Remembered per page, in this browser only. It is a convenience, so a
 * private window or blocked storage just means starting on the default.
 *
 * @param {string} page
 * @param {Period[]} list
 */
export function initialPeriod(page, list) {
  let saved = null;
  try { saved = localStorage.getItem(storeKey(page)); } catch { /* storage off */ }
  return list.find((p) => p.key === saved) ?? list[0];
}

/** @param {string} page @param {Period} p */
export function rememberPeriod(page, p) {
  try { localStorage.setItem(storeKey(page), p.key); } catch { /* storage off */ }
}

/**
 * The window control: a segmented row plus the dates it covers, so "近 12 個月"
 * never has to be guessed at.
 *
 * @param {Period[]} list
 * @param {Period} current
 * @param {(p: Period) => void} onChange
 * @param {{note?: string}} [opts] a line saying what the window scopes
 */
export function periodRow(list, current, onChange, { note } = {}) {
  const span = current.from && current.to
    ? `${current.from} → ${current.end}`
    : "資料起點至今";
  return el("div", { class: "period-row" }, [
    el("div", { class: "segmented wrap", role: "group", "aria-label": "期間" },
      list.map((p) => el("button", {
        class: "seg" + (p.key === current.key ? " on" : ""),
        "aria-pressed": String(p.key === current.key),
        text: p.label,
        onclick: () => { if (p.key !== current.key) onChange(p); },
      }))),
    el("span", { class: "period-span", text: span + (note ? `　${note}` : "") }),
  ]);
}
