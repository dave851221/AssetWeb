// 資產走勢 - what the daily snapshots say, over a chosen window.
//
// The range control sits in one row above everything and scopes every chart and
// stat below it, so the numbers always agree with each other.
//
// The page is built around one split: how much of each change was the MARKET
// and how much was MONEY moving in or out. A balance curve on its own cannot
// say - a deposit and a rally look identical on it - which is why the old
// 「近 7 天變化」 and 「最大回撤」 were measuring transfers as often as returns.
// `flows.js` makes the split from the trades and the snapshots; every figure
// that depends on it says 推估, because trade timing is placed, not recorded.
//
// The exchange rate still gets its own chart. Putting it on a second y-axis
// beside the asset curve would let the reader see a correlation whose strength
// is an artifact of where the two scales happen to line up.

import { el, card, clear, money, signedMoney, pct, signedPct, isNum, DASH } from "../util.js";
import { derive, inRange, RANGES } from "../model.js";
import { decompose, within, summarize, twrSeries, byMonth } from "../flows.js";
import { daily, corporateActions, shareFactor } from "../market.js";
import {
  timeLine, lines, stackedArea, yearColumns, disposeIn, mount, slot, compact,
} from "../charts.js";
import { tile, tileRow, chartCard, rangeRow, footnote } from "./parts.js";

/** @typedef {import('../types.js').Model} Model */
/** @typedef {import('../types.js').HistoryRow} HistoryRow */
/** @typedef {import('../flows.js').FlowStep} FlowStep */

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

/** null + null stays null; null + 5 is 5. Absence must not become zero. */
function sumNullable(...vals) {
  const present = vals.filter(isNum);
  return present.length ? present.reduce((a, b) => a + b, 0) : null;
}

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const d = derive(m);
  const { steps: allSteps } = decompose(m);
  const root = el("div", {});
  let key = "ALL";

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
        label: "其中：市場漲跌", value: signedMoney(sum.market),
        tone: sum.market >= 0 ? "up" : "down",
        sub: "持股的漲跌，已扣交易成本（推估）",
      }),
      // No gain/loss colour: money moving in or out is neither.
      tile({
        label: "其中：資金進出", value: signedMoney(sum.flow),
        sub: "存入、提出、股利入帳等（推估）",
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
    // lines is what the market did, and a deposit moves both together.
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
      note: "虛線是期初資產加上之後的資金進出——如果市場完全沒動，資產會停在這條線上。"
        + "兩條線的差距就是這段期間市場帶來的漲跌。",
    });
    body.append(curve);

    // ------------------------------------------------------ monthly split ---
    const months = byMonth(steps);
    if (months.length) {
      body.append(chartCard("每月變化拆解", yearColumns({
        years: months.map((x) => x.month),
        series: [
          { name: "市場漲跌", values: months.map((x) => Math.round(x.market)) },
          { name: "資金進出", values: months.map((x) => Math.round(x.flow)) },
        ],
        stack: false,
        headFmt: (v) => v.replace("-", " 年 ") + " 月",
        labelFmt: (v) => v.slice(2).replace("-", "/"),
      }), {
        span: "half",
        note: "資金進出包含存入、提出、股利入帳、利息、美元現金的匯率變動與手動項目的調整。",
      }));
    }

    // ------------------------------------------------------ return index ---
    const twr = twrSeries(steps);
    if (twr.length > 1) body.append(returnCard(twr, steps));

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
  const head = [["日期", true], ["總資產", true], ["變化", true], ["市場", true],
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
      el("td", { class: tone(s?.market), text: s ? signedCompact(s.market) : DASH }),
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
