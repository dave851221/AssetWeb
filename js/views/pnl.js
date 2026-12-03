// 損益 - realized profit, dividend income, and what the trading cost.
//
// The workbook aggregates realized P&L per (symbol, year), not per trade. The
// monthly chart keeps the sheet's amounts and takes only the timing from the
// trades - see income.js - so every month of a year adds back up to the
// sheet's figure for that year.
//
// The page is split in two. The top half follows a window - the last twelve
// months by default, or a year, or everything - because that is where the
// per-stock lists live, and those only grow. The bottom half is the long view
// (every year side by side, and the next twelve months' dividends), which a
// window would only cut short; a section heading says so, so a card that
// ignores the window is not mistaken for one that failed to follow it.
//
// Dividend income is cash only. A stock dividend is recorded upstream as a
// share count with no monetary value, deliberately, so that summing the cash
// column can never double-count - and so nothing here adds 配股 in as income.

import {
  el, card, table, money, signedMoney, pct, signedPct, isNum, chip, groupBy, num, clear, DASH,
} from "../util.js";
import { derive } from "../model.js";
import { yearColumns, disposeIn, mount } from "../charts.js";
import {
  realizedPlaced, realizedByMonth, monthRange, dividendOutlook, receivedTtm,
} from "../income.js";
import {
  periods, inPeriod, yearInside, yearsOf, initialPeriod, rememberPeriod, periodRow, localDay,
} from "../period.js";
import {
  tile, tileRow, chartCard, barCell, footnote, nameCell, nameParts, rankList,
} from "./parts.js";

/** @typedef {import('../types.js').Model} Model */

const tone = (v) => (isNum(v) && v !== 0 ? (v > 0 ? "up" : "down") : "");

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const d = derive(m);
  const grid = el("div", { class: "grid" });
  const t = d.totals;
  const years = d.byYear;

  // ------------------------------------------------------------- the stats ---
  const outlook = dividendOutlook(m, d);
  const ytd = t.realizedYtd + t.dividendsYtd;
  grid.append(el("section", { class: "card span-12 flush" }, tileRow([
    tile({
      label: "已實現損益（累計）", value: signedMoney(t.realizedAll),
      tone: t.realizedAll >= 0 ? "up" : "down",
      sub: `${years[0]?.year ?? ""} 年起`,
    }),
    tile({
      label: "除權息收入（累計）", value: money(t.dividendsAll),
      sub: "只含現金，不含配股",
    }),
    tile({
      label: `${t.year} 年實現收益`, value: signedMoney(ytd),
      tone: ytd >= 0 ? "up" : "down",
      sub: `已實現 ${signedMoney(t.realizedYtd)} · 配息 ${money(t.dividendsYtd)}`,
    }),
    tile({
      label: "預估年配息", value: money(outlook.annual),
      deltaText: isNum(outlook.yieldPct) ? `殖利率 ${pct(outlook.yieldPct, 2)}` : undefined,
      sub: "近 12 個月每股配息 × 目前股數",
    }),
  ])));

  if (t.pending) {
    grid.append(card("有成本待補的賣出", {
      span: "span-12",
      note: `${t.pending} 筆賣出的成本尚未解出，損益不計入上面的累計值，`
        + "所以實際數字會比顯示的更高或更低。",
      warn: true,
    }));
  }

  // ------------------------------------------------------ windowed half ---
  const placed = realizedPlaced(m, d.rate);
  const list = periods([
    ...m.realized.map((r) => r.year),
    ...m.dividends.map((x) => Number(x.exDate?.slice(0, 4))),
  ]);
  let period = initialPeriod("pnl", list);
  // `display: contents`, so what is painted in here lays out in the page grid.
  const rowHost = el("div", { class: "subgrid" });
  const scoped = el("div", { class: "subgrid" });
  grid.append(rowHost, scoped);

  const paint = () => {
    clear(rowHost);
    rowHost.append(periodRow(list, period, (next) => {
      period = next;
      rememberPeriod("pnl", next);
      paint();
    }));
    disposeIn(scoped);
    clear(scoped);
    scoped.append(...windowed(m, d, placed, period));
  };
  paint();

  // --------------------------------------------------------- long view ---
  grid.append(el("div", { class: "section-head" }, [
    el("h3", { text: "歷年與未來" }),
    el("span", { text: "這一段不受上面的期間影響" }),
  ]));

  if (years.length) {
    grid.append(chartCard("年度損益", yearColumns({
      years: years.map((y) => y.year),
      series: [
        { name: "已實現損益", values: years.map((y) => y.realized) },
        { name: "除權息收入", values: years.map((y) => y.dividends) },
      ],
    }), {
      span: "half",
      note: "已實現＋現金配息；未實現損益沒有年度歸屬，不在這裡。",
    }));
  }

  if (outlook.annual > 0) {
    const outCard = card("未來一年預估配息", { span: "half" });
    outCard.append(el("div", { class: "big-line" }, [
      el("span", { class: "big-value", text: money(outlook.annual) }),
      el("span", {
        class: "big-note",
        text: `約每月 ${money(outlook.annual / 12)}`
          + (isNum(outlook.yieldPct) ? ` · 持股殖利率 ${pct(outlook.yieldPct, 2)}` : ""),
      }),
    ]));
    const labels = outlook.months.map((_, i) => `${i + 1}月`);
    outCard.append(mount(outCard, yearColumns({
      years: labels,
      series: [{ name: "預估配息", values: outlook.months.map((v) => Math.round(v)) }],
      fmt: (v) => money(v),
      headFmt: (v) => `${v}（依去年除息月份）`,
    }), { class: "chart short" }));
    outCard.append(footnote("用近 12 個月的每股配息乘上目前股數，月份依去年的除息日；公司隨時可能調整配息。"));
    grid.append(outCard);
  }

  // ------------------------------------------------------------ dividends ---
  const recent = receivedTtm(m, d.rate);
  const ahead = new Map(outlook.rows.map((r) => [r.symbol, r]));
  const held = new Map(d.bySymbol.map((h) => [h.symbol, h]));
  const divs = d.dividendBySymbol.filter((r) => r.cash > 0).map((r) => ({
    ...r,
    label: r.name || r.symbol,
    recent: recent.get(r.symbol) ?? 0,
    annual: ahead.get(r.symbol)?.annualTwd ?? null,
    yieldNow: ahead.get(r.symbol)?.yieldPct ?? null,
    perShare: ahead.get(r.symbol)?.perShare ?? null,
    currency: held.get(r.symbol)?.currency
      ?? m.dividends.find((x) => x.symbol === r.symbol)?.currency ?? "TWD",
  }));
  if (divs.length) {
    const divCard = card("除權息", { span: "span-12" });
    const maxCash = Math.max(...divs.map((r) => r.cash), 1);
    divCard.append(table([
      {
        key: "label", label: "標的", align: "left",
        fmt: (_v, r) => nameCell(r),
      },
      { key: "cash", label: "累計配息", fmt: (v) => barCell(v, maxCash, (x) => money(x)) },
      { key: "recent", label: "近 12 個月", fmt: (v) => (v ? money(v) : DASH), phone: false },
      {
        key: "perShare", label: "每股（近 12 個月）", phone: false,
        fmt: (v, r) => (isNum(v) ? num(v, r.currency === "USD" ? 3 : 2) : DASH),
      },
      { key: "annual", label: "預估年配息", fmt: (v) => (isNum(v) ? money(v) : DASH) },
      {
        key: "yieldNow", label: "殖利率", fmt: (v) => (isNum(v) ? pct(v, 2) : DASH),
        title: "預估年配息 ÷ 目前市值", phone: false,
      },
    ], divs, { sortKey: "cash", scroll: true }));
    divCard.append(footnote("殖利率 = 預估年配息 ÷ 目前市值；已出清的標的只列累計配息。"));
    grid.append(divCard);
  }

  // ---------------------------------------------------- yearly breakdown ---
  if (years.length) {
    const costCard = card("各年度明細", { span: "span-12" });
    const maxTurnover = Math.max(...years.map((y) => y.turnover), 1);
    costCard.append(table([
      { key: "year", label: "年度", align: "left" },
      { key: "trades", label: "交易筆數", phone: false },
      { key: "turnover", label: "成交額", fmt: (v) => barCell(v, maxTurnover, (x) => money(x)), phone: false },
      { key: "fee", label: "手續費", fmt: (v) => money(v), phone: false },
      { key: "tax", label: "交易稅", fmt: (v) => money(v), phone: false },
      {
        key: "costRate", label: "成本佔比",
        value: (r) => (r.turnover ? (r.fee + r.tax) / r.turnover : null),
        fmt: (_v, r) => (r.turnover ? pct((r.fee + r.tax) / r.turnover, 3) : DASH),
        title: "（手續費＋交易稅）÷ 成交額。富邦為標準費率估算，永豐與 IBKR 為實際扣款。",
      },
      { key: "realized", label: "已實現", fmt: (v) => signedMoney(v), cls: (r) => tone(r.realized) },
      { key: "dividends", label: "配息", fmt: (v) => money(v) },
    ], years, { sortKey: "year" }));
    grid.append(costCard);
  }

  return grid;
}

/**
 * The cards that follow the window: income by month, which stocks it came
 * from, and the sheet's own rows behind it.
 *
 * Realized amounts are the sheet's, placed on the sales they came from (see
 * income.js), so a window that cuts a year in half still adds up per stock.
 * An amount the sheet cannot date - a year with P&L but no sale to place it
 * on - is counted only by windows that hold the whole year.
 *
 * @param {Model} m
 * @param {import('../model.js').Derived} d
 * @param {import('../income.js').PlacedRealized[]} placed
 * @param {import('../period.js').Period} p
 * @returns {HTMLElement[]}
 */
function windowed(m, d, placed, p) {
  const out = [];
  const mine = placed.filter((x) => (x.date === null ? yearInside(x.year, p) : inPeriod(x.date, p)));
  // Undatable amounts in a year the window only partly covers: out of every
  // figure here, and said so.
  const cut = placed.filter((x) => x.date === null && !yearInside(x.year, p)
    && (yearsOf(p) ?? []).includes(x.year));
  const cutSum = cut.reduce((a, x) => a + x.pnl, 0);
  const divs = m.dividends.filter((x) => x.cash !== null && inPeriod(x.exDate, p));

  // ------------------------------------------------------ monthly income ---
  const { months: realizedMonths, unplaced } = realizedByMonth(m, d.rate, mine);
  /** @type {Map<string, number>} */
  const divMonths = new Map();
  for (const x of divs) {
    const k = /** @type {string} */ (x.exDate).slice(0, 7);
    divMonths.set(k, (divMonths.get(k) ?? 0) + (x.currency === "USD" ? (x.cash ?? 0) * d.rate : (x.cash ?? 0)));
  }
  const realizedSum = mine.reduce((a, x) => a + x.pnl, 0);
  const divSum = [...divMonths.values()].reduce((a, v) => a + v, 0);

  const keys = [...realizedMonths.keys(), ...divMonths.keys()].sort();
  const thisMonth = localDay().slice(0, 7);
  const range = p.from
    ? monthRange(p.from.slice(0, 7), p.end.slice(0, 7))
    : keys.length ? monthRange(keys[0], keys[keys.length - 1] > thisMonth ? keys[keys.length - 1] : thisMonth) : [];

  const monthly = card("每月實現收益", {
    span: "span-12",
    note: "已實現金額是券商分頁的年度數字，依當年每筆賣出的股數分到月份；配息以除息日計。",
  });
  monthly.append(el("div", { class: "big-line" }, [
    el("span", {
      class: "big-value " + (realizedSum + divSum >= 0 ? "up" : "down"),
      text: signedMoney(realizedSum + divSum),
    }),
    el("span", {
      class: "big-note",
      text: `已實現 ${signedMoney(realizedSum)} · 配息 ${money(divSum)}`,
    }),
  ]));
  if (range.length && keys.length) {
    monthly.append(mount(monthly, yearColumns({
      years: range,
      series: [
        { name: "已實現損益", values: range.map((k) => Math.round(realizedMonths.get(k) ?? 0)) },
        { name: "除權息收入", values: range.map((k) => Math.round(divMonths.get(k) ?? 0)) },
      ],
      headFmt: (v) => `${v.slice(0, 4)} 年 ${Number(v.slice(5))} 月`,
      labelFmt: (v) => `${v.slice(2, 4)}/${v.slice(5)}`,
    }), { class: "chart" }));
  } else {
    monthly.append(el("div", { class: "empty", text: "這段期間沒有已實現損益或配息。" }));
  }
  const notes = [];
  if (Math.round(unplaced)) notes.push(`${signedMoney(unplaced)} 找不到對應的賣出日期，只算進合計、不在月份圖上。`);
  if (Math.round(cutSum)) {
    notes.push(`另有 ${signedMoney(cutSum)} 只知道年度、不知道日期，`
      + "這段期間只涵蓋那一年的一部分，所以沒有算進來。");
  }
  if (notes.length) monthly.append(footnote(notes.join("　")));
  out.push(monthly);

  // ------------------------------------------------------- by symbol ---
  const bySymbol = [...groupBy(mine, (x) => x.symbol)].map(([symbol, xs]) => ({
    symbol,
    name: xs.find((x) => x.name)?.name || symbol,
    currency: xs[0].currency,
    pnl: xs.reduce((a, x) => a + x.pnl, 0),
    years: [...new Set(xs.map((x) => x.year))].sort(),
    sales: xs.filter((x) => x.date !== null).length,
  })).filter((r) => Math.round(r.pnl) !== 0);

  const rankCard = card("個股已實現損益", {
    span: "span-12",
    note: "同一檔在多家券商、多個年度的已實現損益合併成一列；美股以最新匯率換算。",
  });
  if (bySymbol.length) {
    rankCard.append(rankList({
      rows: bySymbol,
      value: (r) => r.pnl,
      label: (r) => nameParts(r),
      sub: (r) => [
        // Years only where they tell rows apart: across everything, or for a
        // stock whose sales in a twelve-month window fall in two of them.
        !p.from || r.years.length > 1 ? `${r.years.join("、")} 年` : "",
        r.sales ? `${r.sales} 筆賣出` : "",
      ].filter(Boolean).join(" · "),
      heads: ["賺最多", "賠最多"],
      empty: ["這段期間沒有賺錢的賣出", "這段期間沒有賠錢的賣出"],
    }));
  } else {
    rankCard.append(el("div", { class: "empty", text: "這段期間沒有已實現損益。" }));
  }
  out.push(rankCard);

  // ------------------------------------------------------- realized table ---
  // The sheet only has one row per stock per year, so a window that cuts a
  // year shows that year whole - and says so.
  const ys = yearsOf(p);
  const realizedRows = m.realized
    .filter((r) => !ys || ys.includes(r.year))
    .map((r) => ({ ...r, pnlTwd: r.pnl === null ? null : convert(r, d.rate) }));
  const realizedCard = card("已實現損益明細", {
    span: "span-12",
    note: ys && ys.length > 1
      ? `券商分頁只有每檔每年的合計，${p.label}橫跨 ${ys.join("、")} 年，這裡列的是這幾年的整年數字。`
      : undefined,
  });
  realizedCard.append(table([
    { key: "year", label: "年度" },
    {
      key: "name", label: "標的", align: "left",
      value: (r) => r.name || r.symbol, fmt: (_v, r) => nameCell(r),
    },
    { key: "qty", label: "賣出數量", fmt: (v) => (isNum(v) ? v.toLocaleString("zh-TW") : DASH), phone: false },
    { key: "proceeds", label: "賣出金額", fmt: (v, r) => money(v, r.currency), phone: false },
    { key: "cost", label: "成本", fmt: (v, r) => money(v, r.currency), phone: false },
    { key: "feeTax", label: "費用+稅", fmt: (v, r) => money(v, r.currency), phone: false },
    {
      key: "pnlTwd", label: "損益 (TWD)",
      fmt: (v, r) => (r.pending ? chip("成本待補", "flag") : signedMoney(v)),
      cls: (r) => tone(r.pnlTwd),
    },
    { key: "roi", label: "報酬率", fmt: (v) => signedPct(v), cls: (r) => tone(r.roi) },
  ], realizedRows, { sortKey: "year", scroll: true, empty: "這段期間沒有已實現損益" }));
  out.push(realizedCard);

  return out;
}

/** A realized row's P&L in TWD. */
const convert = (r, rate) => (r.currency === "USD" ? (r.pnl ?? 0) * rate : (r.pnl ?? 0));

export { mount };
