// 損益 - realized profit, dividend income, and what the trading cost.
//
// The workbook aggregates realized P&L per (symbol, year), not per trade. The
// monthly chart keeps the sheet's amounts and takes only the timing from the
// trades - see income.js - so every month of a year adds back up to the
// sheet's figure for that year.
//
// Dividend income is cash only. A stock dividend is recorded upstream as a
// share count with no monetary value, deliberately, so that summing the cash
// column can never double-count - and so nothing here adds 配股 in as income.

import {
  el, card, table, money, signedMoney, pct, signedPct, isNum, chip, groupBy, num, DASH,
} from "../util.js";
import { derive } from "../model.js";
import { yearColumns, divergingBars, barRows, mount } from "../charts.js";
import {
  realizedByMonth, dividendsByMonth, monthRange, dividendOutlook, receivedTtm,
} from "../income.js";
import { tile, tileRow, chartCard, chartName, barCell, footnote, nameCell } from "./parts.js";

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

  // ------------------------------------------------------ monthly income ---
  const { months: realizedMonths, unplaced } = realizedByMonth(m, d.rate);
  const divMonths = dividendsByMonth(m, d.rate);
  const keys = [...realizedMonths.keys(), ...divMonths.keys()].sort();
  if (keys.length) {
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const lastKey = keys[keys.length - 1];
    const range = monthRange(keys[0], lastKey > thisMonth ? lastKey : thisMonth);
    grid.append(chartCard("每月實現收益", yearColumns({
      years: range,
      series: [
        { name: "已實現損益", values: range.map((k) => Math.round(realizedMonths.get(k) ?? 0)) },
        { name: "除權息收入", values: range.map((k) => Math.round(divMonths.get(k) ?? 0)) },
      ],
      headFmt: (v) => `${v.slice(0, 4)} 年 ${Number(v.slice(5))} 月`,
      labelFmt: (v) => `${v.slice(2, 4)}/${v.slice(5)}`,
    }), {
      span: "span-12",
      note: "已實現金額是券商分頁的年度數字，依當年每筆賣出的股數分到月份；配息以除息日計。"
        + (Math.round(unplaced) ? `另有 ${signedMoney(unplaced)} 找不到對應的賣出，未列入。` : ""),
    }));
  }

  // ------------------------------------------------------- yearly columns ---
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

  // ------------------------------------------------- dividend outlook ---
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

  // ------------------------------------------------------ by symbol bars ---
  const bySymbol = [...groupBy(m.realized, (r) => r.symbol)]
    .map(([symbol, rows]) => ({
      symbol,
      name: rows.find((r) => r.name)?.name || symbol,
      currency: rows[0].currency,
      pnl: rows.reduce((a, r) => a + (r.pnl === null ? 0 : convert(r, d.rate)), 0),
      qty: rows.reduce((a, r) => a + (r.qty ?? 0), 0),
      years: [...new Set(rows.map((r) => r.year))].sort(),
      pending: rows.some((r) => r.pending),
    }))
    .filter((r) => r.pnl !== 0)
    .sort((a, b) => b.pnl - a.pnl);

  if (bySymbol.length) {
    grid.append(chartCard("個股歷年已實現損益", divergingBars({
      names: bySymbol.map(chartName),
      values: bySymbol.map((r) => r.pnl),
      label: "已實現損益 (TWD)",
      sub: bySymbol.map((r) => `${r.symbol}　${r.years.join("、")} 年　賣出 ${r.qty} 股`),
    }), {
      span: "span-12",
      height: barRows(bySymbol.length),
    }));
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

  // ------------------------------------------------------- realized table ---
  const realizedRows = m.realized.map((r) => ({
    ...r,
    pnlTwd: r.pnl === null ? null : convert(r, d.rate),
  }));
  const realizedCard = card("已實現損益明細", { span: "span-12" });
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
  ], realizedRows, { sortKey: "year", scroll: true }));
  grid.append(realizedCard);

  return grid;
}

/** A realized row's P&L in TWD. */
const convert = (r, rate) => (r.currency === "USD" ? (r.pnl ?? 0) * rate : (r.pnl ?? 0));

export { mount };
