// 資產走勢 - what the daily snapshots say, over a chosen window.
//
// The range control sits in one row above everything and scopes every chart and
// stat below it, so the numbers always agree with each other.
//
// The page is built around one split: how much of each change the INVESTMENTS
// made - price moves and dividends - and how much was MONEY moving in or out. A balance curve on its own cannot
// say - a deposit and a rally look identical on it - which is why the old
// 「近 7 天變化」 and 「最大回撤」 were measuring transfers as often as returns.
// `flows.js` makes the split from the trades and the snapshots; every figure
// that depends on it says 推估, because trade timing is placed, not recorded.
//
// The exchange rate still gets its own chart. Putting it on a second y-axis
// beside the asset curve would let the reader see a correlation whose strength
// is an artifact of where the two scales happen to line up.

import { el, card, clear, money, signedMoney, pct, signedPct, isNum, DASH } from "../util.js";
import { derive, inRange, RANGES, ASSET_CLASSES, sumNullable } from "../model.js";
import { decompose, within, summarize, twrSeries, byMonth } from "../flows.js";
import { daily, corporateActions, shareFactor } from "../market.js";
import {
  timeLine, lines, stackedArea, yearColumns, disposeIn, mount, slot, compact,
} from "../charts.js";
import { tile, tileRow, chartCard, rangeRow, footnote, keyToggles } from "./parts.js";

/** @typedef {import('../types.js').Model} Model */
/** @typedef {import('../types.js').HistoryRow} HistoryRow */
/** @typedef {import('../flows.js').FlowStep} FlowStep */

/** What the investments made over a step, a month or a range: price moves and dividends. */
const earned = (x) => x.market + x.dividend;

/** The per-broker day series, skipping any broker that never reported. */
function brokerSeries(rows) {
  const defs = /** @type {const} */ ([
    ["富邦", (h) => h.fubon.total],
    ["永豐", (h) => h.sinopac.total],
    ["IBKR", (h) => h.ibkr.total],
    ["手動項目", (h) => sumNullable(h.manualCash, h.manualStock)],
  ]);
  return defs
    .map(([name, get]) => ({ name, values: rows.map(get) }))
    // A broker that was disabled writes nothing at all, so an all-null series
    // is absence, not a flat line at zero. Dropping it also keeps the colour
    // slots stable for the brokers that are present.
    .filter((s) => s.values.some((v) => isNum(v)));
}

const HIDDEN_KEY = "aw.assets.hiddenClasses";

/** The asset classes switched off last time, in this browser. */
function savedHidden() {
  try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]")); } catch { return new Set(); }
}

/**
 * Assets by kind over time - cash, TW stock, US stock, manual - with a switch
 * per kind.
 *
 * Two or more make a stack, which has to start at zero because its areas are
 * read as amounts. One alone becomes a plain line on an axis fitted to it:
 * from zero, a balance's own movement is squashed flat, and its movement is
 * the reason to single it out.
 *
 * @param {HistoryRow[]} rows
 * @param {Set<string>} hidden  shared across range changes, changed in place
 */
function classCard(rows, hidden) {
  const days = rows.map((r) => r.day);
  const all = ASSET_CLASSES
    // The colour slot is the class's own, not its place among the visible ones.
    .map((c, i) => ({ key: c.key, label: c.label, color: slot(i), values: rows.map(c.at) }))
    .filter((c) => c.values.some((v) => isNum(v) && v !== 0));
  // The one class left on last time may have no data in this range.
  if (all.every((c) => hidden.has(c.key))) hidden.clear();

  const node = card("各類資產走勢", {
    span: "half",
    note: "點一下標籤可以隱藏或顯示那一類；只留一類時，縱軸會貼合它自己的範圍，變化看得比較清楚。",
  });
  const head = el("div", { class: "big-line" });
  const host = el("div", {});

  const paint = () => {
    const shown = all.filter((c) => !hidden.has(c.key));
    const at = (i) => shown.reduce((a, c) => a + (c.values.at(i) ?? 0), 0);
    const from = at(0), to = at(-1);
    head.replaceChildren(
      // No gain/loss colour: cash falling because it bought stock is neither.
      el("span", { class: "big-value", text: signedMoney(to - from) }),
      el("span", {
        class: "big-note",
        text: `${shown.length === all.length ? "全部" : shown.map((c) => c.label).join("＋")}的期間變化`
          + ` · ${money(from)} → ${money(to)}`,
      }),
    );
    for (const holder of node.charts) holder.dispose();
    node.charts.length = 0;
    host.replaceChildren(mount(node, shown.length === 1
      ? timeLine({ days, values: shown[0].values, label: shown[0].label, color: shown[0].color })
      : stackedArea({
          days, keyed: false,
          series: shown.map((c) => ({ name: c.label, values: c.values, color: c.color })),
        })));
  };

  node.append(
    keyToggles(all, hidden, () => {
      try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden])); } catch { /* storage off */ }
      paint();
    }),
    head, host,
  );
  paint();
  return node;
}

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const d = derive(m);
  const { steps: allSteps } = decompose(m);
  const root = el("div", {});
  let key = "ALL";
  const hidden = savedHidden();

  const filters = el("div", {});
  const body = el("div", { class: "grid" });
  root.append(filters, body);

  function setRange(next) {
    key = next;
    paint();
  }

  function paint() {
    clear(filters);
    filters.append(rangeRow(key, setRange));
    // Charts hold a canvas and a ResizeObserver each; repainting without this
    // leaks one of each per filter click.
    disposeIn(body);
    clear(body);

    const rows = inRange(d.history, key);
    if (rows.length < 2) {
      body.append(card("資產走勢", {
        note: `這個期間只有 ${rows.length} 筆快照，畫不出走勢。`
          + `資料範圍是 ${d.history[0]?.day ?? DASH} 至 ${d.history.at(-1)?.day ?? DASH}。`,
      }));
      return;
    }

    const days = rows.map((r) => r.day);
    const first = rows[0], last = rows[rows.length - 1];
    const steps = within(allSteps, first.day, last.day);
    const sum = summarize(steps);
    const byTo = new Map(steps.map((s) => [s.to, s]));

    // ----------------------------------------------------------- the stats ---
    body.append(el("section", { class: "card span-12 flush" }, tileRow([
      tile({
        label: "期間變化", value: signedMoney(sum.change),
        tone: sum.change >= 0 ? "up" : "down",
        deltaText: first.total ? signedPct(sum.change / first.total) : undefined,
        sub: `${first.day} → ${last.day}`,
      }),
      tile({
        label: "其中：投資損益", value: signedMoney(earned(sum)),
        tone: earned(sum) >= 0 ? "up" : "down",
        sub: `股價漲跌 ${signedMoney(sum.market)} · 配息 ${money(sum.dividend)}（推估）`,
      }),
      // No gain/loss colour: money moving in or out is neither.
      tile({
        label: "其中：資金進出", value: signedMoney(sum.flow),
        sub: "存入、提出、員工認股撥入等（推估）",
      }),
      tile({
        label: "持股報酬率", value: signedPct(sum.twr),
        tone: (sum.twr ?? 0) >= 0 ? "up" : "down",
        sub: sum.drawdown.pct < 0
          ? `時間加權 · 最大回撤 ${pct(sum.drawdown.pct, 1)}`
          : "時間加權，不受資金進出影響",
      }),
    ])));

    // ----------------------------------------------------------- the curve ---
    // Total assets against the capital that went in: the gap between the two
    // lines is what the investments earned, and a deposit moves both together.
    let capital = first.total;
    const capitalLine = rows.map((r, i) => {
      if (i === 0) return capital;
      const s = byTo.get(r.ts);
      if (s) capital += s.flow;
      return capital;
    });
    const curve = chartCard("台幣總資產", lines({
      days,
      series: [
        { name: "總資產", values: rows.map((r) => r.total) },
        { name: "投入本金（推估）", values: capitalLine },
      ],
    }), {
      span: "span-12",
      chartClass: "chart tall",
      note: "虛線是期初資產加上之後存入、減去提出的錢；買賣股票和收到配息都不會動到它。"
        + "兩條線的差距就是這段期間投資賺賠的金額。配息的入帳日是推估的：台股以除息日後 4 週計。",
    });
    body.append(curve);

    // ------------------------------------------------------ monthly split ---
    const months = byMonth(steps);
    if (months.length) {
      body.append(chartCard("每月變化拆解", yearColumns({
        years: months.map((x) => x.month),
        series: [
          { name: "投資損益", values: months.map((x) => Math.round(earned(x))) },
          { name: "資金進出", values: months.map((x) => Math.round(x.flow)) },
        ],
        stack: false,
        headFmt: (v) => v.replace("-", " 年 ") + " 月",
        labelFmt: (v) => v.slice(2).replace("-", "/"),
      }), {
        span: "half",
        note: "投資損益是股價漲跌加配息。資金進出包含存入、提出、員工認股撥入、利息、"
          + "手續費折讓、美元現金的匯率變動與手動項目的調整。",
      }));
    }

    // ------------------------------------------------------ return index ---
    const twr = twrSeries(steps);
    if (twr.length > 1) body.append(returnCard(twr, steps));

    // ---------------------------------------------------- by asset class ---
    body.append(classCard(rows, hidden));

    // --------------------------------------------------------- by broker ---
    const bySeries = brokerSeries(rows);
    if (bySeries.length > 1) {
      body.append(chartCard("各券商小計", stackedArea({ days, series: bySeries }), {
        span: "half",
      }));
    }

    // ---------------------------------------------------------- fx rate ---
    const rates = rows.map((r) => r.rate);
    if (rates.some(isNum)) {
      body.append(chartCard("USD / TWD 匯率", timeLine({
        days, values: rates, label: "USD/TWD",
        // A rate is read to decimals, not compacted into 萬.
        fmt: (v) => v.toFixed(4),
        endFmt: (v) => v.toFixed(2),
        axisFmt: (v) => v.toFixed(2),
        color: slot(1),
      }), { span: "half", chartClass: "chart short" }));
    }

    // -------------------------------------------------------- the table ---
    // Relief for every chart above: no value is reachable only by hovering.
    const tableCard = card("每日明細", { span: "half" });
    tableCard.append(historyTable(rows, byTo));
    body.append(tableCard);
  }

  paint();
  return root;
}

/**
 * Cumulative time-weighted return of the holdings, with 0050 over the same
 * dates once its prices arrive.
 *
 * Time-weighted is the measure that ignores deposits and withdrawals: each
 * step's return is computed on the money that was in the market during it, and
 * the steps are chained. It is how a fund reports its own performance, which
 * is what makes the 0050 line beside it a fair comparison.
 *
 * @param {{day: string, value: number}[]} twr
 * @param {FlowStep[]} steps
 */
function returnCard(twr, steps) {
  const days = twr.map((x) => x.day);
  const mine = twr.map((x) => x.value);
  const node = chartCard("持股報酬率走勢", lines({
    days,
    series: [{ name: "我的持股", values: mine }],
    fmt: (v) => signedPct(v),
    axisFmt: (v) => `${(v * 100).toFixed(0)}%`,
    endFmt: (v) => signedPct(v, 1),
    zeroLine: true,
  }), {
    span: "half",
    note: "時間加權報酬：每一段只算當時在市場裡的錢，所以不受存入與提出影響。不含股利。",
  });

  // 0050 is fetched, so this card upgrades itself in place when it can and
  // stays as it is when it cannot - the chart above is already correct alone.
  const today = new Date().toISOString().slice(0, 10);
  Promise.all([
    daily("0050", "TW", { from: shiftDays(days[0], -10), to: today }),
    corporateActions("0050", "TW").catch(() => ({ actions: [], authoritative: false })),
  ]).then(([{ rows }, ca]) => {
    if (!node.isConnected || !rows.length) return;
    // A snapshot before the Taiwan close still shows the previous close.
    const stamps = [steps[0].from, ...steps.map((s) => s.to)];
    const byDay = new Map();
    for (const ts of stamps) byDay.set(ts.slice(0, 10), ts);
    const adj = (bar) => bar[4] / (ca.authoritative ? (shareFactor(bar[0], ca.actions) ?? 1) : 1);
    const at = (ts) => {
      const day = ts.slice(0, 10);
      const cutoff = ts.slice(11) < "13:30" ? shiftDays(day, -1) : day;
      let hit = null;
      for (const b of rows) { if (b[0] > cutoff) break; hit = b; }
      return hit;
    };
    const b0 = at(/** @type {string} */ (byDay.get(days[0])));
    if (!b0) return;
    const bench = days.map((day) => {
      const b = at(/** @type {string} */ (byDay.get(day) ?? `${day}T18:00:00`));
      return b ? adj(b) / adj(b0) - 1 : null;
    });
    for (const holder of node.charts) holder.dispose();
    node.charts.length = 0;
    node.querySelector(".chart")?.remove();
    const host = mount(node, lines({
      days,
      series: [{ name: "我的持股", values: mine }, { name: "0050", values: bench }],
      fmt: (v) => signedPct(v),
      axisFmt: (v) => `${(v * 100).toFixed(0)}%`,
      endFmt: (v) => signedPct(v, 1),
      zeroLine: true,
    }), { class: "chart" });
    const foot = node.querySelector(".footnote");
    node.insertBefore(host, foot);
    const end = bench.filter(isNum).at(-1);
    const gap = isNum(end) ? (mine.at(-1) ?? 0) - end : null;
    if (foot && isNum(gap)) {
      foot.textContent = `同期間 0050 ${signedPct(end, 1)}，`
        + `持股${gap >= 0 ? "領先" : "落後"} ${pct(Math.abs(gap), 1)}。`
        + "兩邊都只算價格、不含股利；美股部位含匯率變動。";
    }
  }).catch(() => { /* offline or rate-limited: the single line stands */ });

  node.append(footnote("0050 對照載入中…（需要連上 FinMind）"));
  return node;
}

function shiftDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * A compact, newest-first read-out of the same rows the charts plot.
 *
 * @param {HistoryRow[]} rows
 * @param {Map<string, FlowStep>} byTo
 */
function historyTable(rows, byTo) {
  const head = [["日期", true], ["總資產", true], ["變化", true], ["投資", true],
    ["資金", true], ["匯率", false]];
  const table = el("table", { class: "data" });
  table.append(el("thead", {}, el("tr", {}, head.map(([h, phone], i) =>
    el("th", { class: [i === 0 ? "text" : "", phone ? "" : "ph-hide"].join(" ").trim(), text: h })))));
  const body = el("tbody");
  const tone = (v) => (isNum(v) && Math.round(v) !== 0 ? (v > 0 ? "up" : "down") : "");
  for (const r of [...rows].reverse()) {
    const s = byTo.get(r.ts);
    const change = s ? s.change : null;
    body.append(el("tr", {}, [
      el("td", { class: "text", text: r.day }),
      el("td", { text: compact(r.total) }),
      el("td", { class: tone(change), text: isNum(change) ? signedCompact(change) : DASH }),
      el("td", { class: tone(s && earned(s)), text: s ? signedCompact(earned(s)) : DASH }),
      el("td", { text: s ? signedCompact(s.flow) : DASH }),
      el("td", { class: "dim ph-hide", text: isNum(r.rate) ? r.rate.toFixed(4) : DASH }),
    ]));
  }
  table.append(body);
  return el("div", { class: "table-wrap scroll-y" }, table);
}

/** compact() with an explicit sign, and 0 for anything that rounds to it. */
function signedCompact(v) {
  if (Math.abs(v) < 0.5) return "0";
  return (v > 0 ? "+" : "") + compact(v);
}

export { RANGES, money };
