// Realized income on a calendar, and what the current holdings are likely to
// pay over the next year.
//
// ## Monthly realized P&L, with the sheet as the authority
//
// The workbook publishes realized P&L per (broker, year, symbol) - one number
// per stock per year, no dates. `fifo.js` can rebuild individual matches, but
// its totals differ from the sheet's wherever a sale ate shares whose cost is
// not in the workbook (employee-plan shares - see its 「配不到成本」 note). A
// monthly chart built from those pairs would disagree with the yearly chart
// right next to it.
//
// So the AMOUNTS come from the sheet and only the TIMING comes from the
// trades: each (broker, year, symbol) figure is spread over that year's sales
// of that stock at that broker, in proportion to the shares each sale sold.
// Summed back up, every month of a year gives exactly the sheet's number for
// that year - the self-test checks it.
//
// ## Dividend outlook
//
// "What will this portfolio pay me" is the one income figure a holder asks
// for, and the workbook has everything needed except the future: every cash
// dividend of the past year with its per-share amount, and the share count
// held now. The estimate is trailing-twelve-months per share times shares held
// today - the standard convention, and labelled as such, because a company can
// always change what it pays.

import { splitFactor } from "./parse/adjustments.js";
import { twd } from "./model.js";

/** @typedef {import('./types.js').Model} Model */

const iso = (d) => d.toISOString().slice(0, 10);

/**
 * @typedef {object} PlacedRealized
 * @property {string} symbol
 * @property {string} name
 * @property {string} currency
 * @property {number} year
 * @property {string|null} date  the sale this share of the year's P&L was placed
 *   on; null when that year has no sale of the stock to date it by
 * @property {number} pnl        TWD
 */

/**
 * The sheet's realized P&L, spread onto the sales it came from.
 *
 * Each (broker, year, symbol) amount is divided across that year's sales of
 * that stock at that broker by shares sold. Per symbol and summed over whole
 * years, it gives back the sheet's figures exactly; it is what lets a window
 * that cuts a year in half - the last twelve months - still say which stock
 * made what. Pending rows (cost not yet resolved upstream) have no amount and
 * are left out, as everywhere else.
 *
 * @param {Model} m
 * @param {number} rate
 * @returns {PlacedRealized[]}
 */
export function realizedPlaced(m, rate) {
  /** @type {Map<string, {date: string, qty: number}[]>} */
  const sells = new Map();
  for (const t of m.trades) {
    if (t.side !== "sell") continue;
    const k = `${t.broker}|${t.year}|${t.symbol}`;
    if (!sells.has(k)) sells.set(k, []);
    // Today's units, so a split inside the year does not tilt the weights.
    sells.get(k)?.push({ date: t.date, qty: t.qty * splitFactor(m.adjustments, t.symbol, t.date) });
  }

  /** @type {PlacedRealized[]} */
  const out = [];
  for (const r of m.realized) {
    if (r.pnl === null) continue;
    const pnl = twd(r.pnl, r.currency, rate) ?? 0;
    const base = { symbol: r.symbol, name: r.name || r.symbol, currency: r.currency, year: r.year };
    const mine = sells.get(`${r.broker}|${r.year}|${r.symbol}`) ?? [];
    const total = mine.reduce((a, s) => a + s.qty, 0);
    if (!total) { out.push({ ...base, date: null, pnl }); continue; }
    for (const s of mine) out.push({ ...base, date: s.date, pnl: pnl * (s.qty / total) });
  }
  return out;
}

/**
 * Realized P&L per `YYYY-MM`, in TWD - `realizedPlaced` by calendar month.
 *
 * @param {Model} m
 * @param {number} rate
 * @param {PlacedRealized[]} [placed] already computed, to share one pass
 * @returns {{months: Map<string, number>, unplaced: number}}
 *   `unplaced` is P&L whose year has no matching sale to date it by - it is
 *   kept out of the months rather than parked on an invented date.
 */
export function realizedByMonth(m, rate, placed = realizedPlaced(m, rate)) {
  /** @type {Map<string, number>} */
  const months = new Map();
  let unplaced = 0;
  for (const p of placed) {
    if (p.date === null) { unplaced += p.pnl; continue; }
    const month = p.date.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + p.pnl);
  }
  return { months, unplaced };
}

/**
 * Cash dividends per `YYYY-MM` of the ex-date, in TWD.
 *
 * Ex-date, not payment date - the workbook does not record when the money
 * actually arrived, typically three to five weeks later for a Taiwan listing.
 *
 * @param {Model} m
 * @param {number} rate
 */
export function dividendsByMonth(m, rate) {
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const d of m.dividends) {
    if (!d.exDate || d.cash === null) continue;
    const month = d.exDate.slice(0, 7);
    out.set(month, (out.get(month) ?? 0) + (twd(d.cash, d.currency, rate) ?? 0));
  }
  return out;
}

/** Every month from `first` to `last` inclusive, so a quiet month is a zero, not a gap. */
export function monthRange(first, last) {
  const out = [];
  let [y, mo] = first.split("-").map(Number);
  const [ly, lm] = last.split("-").map(Number);
  while (y < ly || (y === ly && mo <= lm)) {
    out.push(`${y}-${String(mo).padStart(2, "0")}`);
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  return out;
}

/**
 * @typedef {object} OutlookRow
 * @property {string} symbol
 * @property {string} name
 * @property {'TW'|'US'} market
 * @property {string} currency
 * @property {number} qty            shares held now, all brokers
 * @property {number} valueTwd
 * @property {number} perShare       trailing-12-month cash per share, today's units, own currency
 * @property {number} annualTwd      perShare x qty, in TWD
 * @property {number|null} yieldPct  annualTwd / valueTwd
 * @property {number} events         ex-dates in the trailing year
 */

/**
 * What the current holdings would pay over a year at last year's rates, in
 * total, per holding, and per calendar month of the ex-date.
 *
 * Per share, not per account: 0050 at two brokers goes ex on the same day for
 * the same amount, so ex-dates are de-duplicated per symbol before the
 * per-share amounts are added up - otherwise a second account would double
 * the rate rather than the shares.
 *
 * @param {Model} m
 * @param {import('./model.js').Derived} d
 * @param {Date} [today]
 */
export function dividendOutlook(m, d, today = new Date()) {
  const start = new Date(today);
  start.setFullYear(start.getFullYear() - 1);
  const since = iso(start), until = iso(today);

  /** @type {Map<string, {perShare: number, events: number, months: number[]}>} */
  const ttm = new Map();
  const seen = new Set();
  for (const x of m.dividends) {
    if (!x.exDate || x.exDate <= since || x.exDate > until) continue;
    const ps = x.perShare ?? (x.cash !== null && x.qty ? x.cash / x.qty : null);
    if (ps === null || !(ps > 0)) continue;
    const key = `${x.symbol}|${x.exDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cur = ttm.get(x.symbol) ?? { perShare: 0, events: 0, months: Array(12).fill(0) };
    // The per-share amount is in the units of its own ex-date; a split since
    // then means each of today's shares is entitled to a fraction of it.
    const perToday = ps / splitFactor(m.adjustments, x.symbol, x.exDate);
    cur.perShare += perToday;
    cur.months[Number(x.exDate.slice(5, 7)) - 1] += perToday;
    cur.events += 1;
    ttm.set(x.symbol, cur);
  }

  // By calendar month of last year's ex-dates: when the money is likely to
  // come, assuming each holding keeps its schedule.
  const months = Array(12).fill(0);
  /** @type {OutlookRow[]} */
  const rows = d.bySymbol
    .filter((h) => h.valueTwd > 0 && ttm.has(h.symbol))
    .map((h) => {
      const t = /** @type {{perShare: number, events: number, months: number[]}} */ (ttm.get(h.symbol));
      t.months.forEach((ps, i) => { months[i] += twd(ps * h.qty, h.currency, d.rate) ?? 0; });
      const annualTwd = twd(t.perShare * h.qty, h.currency, d.rate) ?? 0;
      return {
        symbol: h.symbol, name: h.name, market: h.market, currency: h.currency,
        qty: h.qty, valueTwd: h.valueTwd,
        perShare: t.perShare, annualTwd,
        yieldPct: h.valueTwd > 0 ? annualTwd / h.valueTwd : null,
        events: t.events,
      };
    })
    .sort((a, b) => b.annualTwd - a.annualTwd);

  const annual = rows.reduce((a, r) => a + r.annualTwd, 0);
  const value = d.bySymbol.reduce((a, h) => a + Math.max(0, h.valueTwd), 0);
  return { rows, annual, months, yieldPct: value > 0 ? annual / value : null, since };
}

/**
 * Cash dividends actually received per symbol over the trailing year, TWD.
 *
 * @param {Model} m
 * @param {number} rate
 * @param {Date} [today]
 */
export function receivedTtm(m, rate, today = new Date()) {
  const start = new Date(today);
  start.setFullYear(start.getFullYear() - 1);
  const since = iso(start);
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const x of m.dividends) {
    if (!x.exDate || x.exDate <= since || x.cash === null) continue;
    out.set(x.symbol, (out.get(x.symbol) ?? 0) + (twd(x.cash, x.currency, rate) ?? 0));
  }
  return out;
}
