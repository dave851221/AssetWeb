// How much of a change in total assets was the market, and how much was money
// moving in or out.
//
// ## Why this is possible after all
//
// model.js explains why the workbook cannot be split into "what I put in" and
// "what the market made" directly: deposits and withdrawals are recorded
// nowhere, so in
//
//     Δtotal = market moves + external transfers + dividends paid in + ...
//
// the transfer term has no column of its own. That is still true. What it
// missed is that the MARKET term does not need one. Between two snapshots the
// holdings' value changes for exactly two reasons - prices moved, or shares
// were bought or sold - and every purchase and sale is in `trades_YYYY` with
// its date and amount:
//
//     market  = Δ(holdings value) − (bought − sold) − fees − tax
//     flow    = Δtotal − market
//
// The market term is measured, not inferred, and the flow term is whatever is
// left: deposits, withdrawals, dividends landing in the settlement account,
// interest, the exchange rate's effect on USD cash, and edits to the manual
// sheet. The two always add back up to Δtotal exactly, so the decomposition
// can never invent or lose a dollar - it can only put one on the wrong side
// of the line, and only through timing.
//
// ## Timing, which is where the error lives
//
// A snapshot is taken at a wall-clock moment (06:00, 18:00, whenever the sync
// ran) and a trade carries only a date. So each trade is placed at the moment
// its broker's records would first show it:
//
//   - Taiwan (富邦, 永豐): the close of its trading day, 13:30.
//   - IBKR: the US close of its trade date, which is 05:00 the next morning in
//     Taiwan; placed at 06:00 to leave the statement a little time.
//
// A trade placed one snapshot too early or too late moves its amount from one
// step's market column to the next step's, in opposite directions, and the
// pair cancels. That is why the views aggregate to months, where nearly all
// such pairs fall inside the same bucket, and say 推估 wherever a figure from
// here is shown.
//
// ## Price return, deliberately
//
// Dividends are cash arriving in the settlement account, so they land in the
// flow column on the day they are paid - the payment date is not in the
// workbook, only the ex-date. The market column is therefore a price return,
// which is also what the 0050 comparison measures, so the two are like for
// like.

/** @typedef {import('./types.js').Model} Model */
/** @typedef {import('./types.js').HistoryRow} HistoryRow */
/** @typedef {import('./types.js').Trade} Trade */

/**
 * One step between two consecutive snapshots.
 *
 * @typedef {object} FlowStep
 * @property {string} from      the earlier snapshot's ts
 * @property {string} to        this snapshot's ts
 * @property {string} day       this snapshot's day
 * @property {number} change    Δ total assets (TWD)
 * @property {number} market    the holdings' gain or loss, net of trading costs
 * @property {number} flow      everything else (see the file header)
 * @property {number} netBuy    bought − sold, at trade amounts, TWD
 * @property {number} base      holdings value at the start of the step
 * @property {number|null} ret  market over the capital at work; null when unmeasurable
 * @property {number} trades    how many trades were placed in this step
 * @property {boolean} gap      a broker appeared or vanished between the two
 *                              rows, so its whole balance would read as a move:
 *                              the step is all flow, and left out of returns
 */

/**
 * @typedef {object} Decomposition
 * @property {FlowStep[]} steps
 * @property {number} unplaced   trades before the first snapshot or after the last
 */

const BROKERS = /** @type {const} */ (["fubon", "sinopac", "ibkr"]);

/** The local timestamp at which a trade first shows in its broker's records. */
export function visibleAt(t) {
  if (t.broker === "ibkr") {
    const d = new Date(`${t.date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return `${d.toISOString().slice(0, 10)}T06:00:00`;
  }
  return `${t.date}T13:30:00`;
}

const n0 = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Holdings value at a snapshot, across the three API-backed brokers. */
const holdingsAt = (h) => BROKERS.reduce((a, b) => a + n0(h[b].stock), 0);

/** Whether a broker reported at both ends of a step. */
const sameShape = (a, b) =>
  BROKERS.every((k) => (a[k].stock === null) === (b[k].stock === null));

/** @type {WeakMap<Model, Decomposition>} */
const memo = new WeakMap();

/**
 * Split every step of `history` into market and flow.
 *
 * Memoised per model: three views ask for it and none of them changes it.
 *
 * @param {Model} m
 * @returns {Decomposition}
 */
export function decompose(m) {
  const hit = memo.get(m);
  if (hit) return hit;

  const rows = m.history;
  const placed = m.trades
    .map((t) => ({ t, at: visibleAt(t) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  /** @type {FlowStep[]} */
  const steps = [];
  let k = 0;
  let unplaced = 0;
  // Trades visible by the first snapshot predate the whole series.
  while (k < placed.length && rows.length && placed[k].at <= rows[0].ts) { unplaced += 1; k += 1; }

  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    let netBuy = 0, costs = 0, count = 0;
    while (k < placed.length && placed[k].at <= b.ts) {
      const { t } = placed[k];
      const rate = t.currency === "USD" ? n0(b.rate) : 1;
      netBuy += (t.side === "buy" ? t.amount : -t.amount) * rate;
      costs += (n0(t.fee) + n0(t.tax)) * rate;
      count += 1;
      k += 1;
    }
    const change = b.total - a.total;
    const base = holdingsAt(a);
    if (!sameShape(a, b)) {
      steps.push({
        from: a.ts, to: b.ts, day: b.day, change, market: 0, flow: change,
        netBuy, base, ret: null, trades: count, gap: true,
      });
      continue;
    }
    const market = holdingsAt(b) - base - netBuy - costs;
    // Modified Dietz: money put to work during the step counts for half of it.
    // Without that, a step that starts from almost nothing and buys a lot
    // would report a huge "return" on a tiny base.
    const capital = base + Math.max(0, netBuy) / 2;
    steps.push({
      from: a.ts, to: b.ts, day: b.day, change, market, flow: change - market,
      netBuy, base, ret: capital > 0 ? market / capital : null, trades: count, gap: false,
    });
  }
  unplaced += placed.length - k;

  const out = { steps, unplaced };
  memo.set(m, out);
  return out;
}

/**
 * The steps that end inside [from, to] and start no earlier than `from`.
 *
 * A step that straddles the start of a range belongs to the period before it -
 * counting it would credit the range with a move from outside it.
 *
 * @param {FlowStep[]} steps
 * @param {string} fromDay `YYYY-MM-DD`
 * @param {string} [toDay]
 */
export function within(steps, fromDay, toDay = "9999-12-31") {
  return steps.filter((s) => s.from.slice(0, 10) >= fromDay && s.day <= toDay);
}

/**
 * Totals over a set of steps, plus the chained time-weighted return.
 *
 * @param {FlowStep[]} steps
 */
export function summarize(steps) {
  let market = 0, flow = 0, change = 0, growth = 1;
  let peak = 1, worst = 0, peakDay = null, troughDay = null, atPeak = null;
  for (const s of steps) {
    market += s.market;
    flow += s.flow;
    change += s.change;
    if (s.ret !== null) growth *= 1 + s.ret;
    if (growth > peak) { peak = growth; atPeak = s.day; }
    const dd = growth / peak - 1;
    if (dd < worst) { worst = dd; peakDay = atPeak ?? steps[0]?.from.slice(0, 10) ?? null; troughDay = s.day; }
  }
  return {
    market, flow, change,
    twr: steps.some((s) => s.ret !== null) ? growth - 1 : null,
    drawdown: { pct: worst, peakDay, troughDay },
  };
}

/**
 * The cumulative return index, one value per step end, starting from 0.
 *
 * @param {FlowStep[]} steps
 * @returns {{day: string, value: number}[]}
 */
export function twrSeries(steps) {
  let g = 1;
  const out = steps.length ? [{ day: steps[0].from.slice(0, 10), value: 0 }] : [];
  for (const s of steps) {
    if (s.ret !== null) g *= 1 + s.ret;
    // Two snapshots on one day: the later one wins, as in history itself.
    if (out.length && out[out.length - 1].day === s.day) out[out.length - 1].value = g - 1;
    else out.push({ day: s.day, value: g - 1 });
  }
  return out;
}

/**
 * Market and flow by calendar month, oldest first.
 *
 * @param {FlowStep[]} steps
 * @returns {{month: string, market: number, flow: number, change: number}[]}
 */
export function byMonth(steps) {
  /** @type {Map<string, {month: string, market: number, flow: number, change: number}>} */
  const out = new Map();
  for (const s of steps) {
    const month = s.day.slice(0, 7);
    const cur = out.get(month) ?? { month, market: 0, flow: 0, change: 0 };
    cur.market += s.market;
    cur.flow += s.flow;
    cur.change += s.change;
    out.set(month, cur);
  }
  return [...out.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
}
