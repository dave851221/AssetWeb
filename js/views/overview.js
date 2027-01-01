// 總覽 - the view that answers "where do I stand" without scrolling.
//
// The lead is a hero figure, not a chart: a single current value with a trend
// is a stat tile's job, and a one-bar bar chart of net worth would say less
// than the number itself. Charts start where comparison starts.

import { el, card, table, money, signedMoney, pct, signedPct, isNum, DASH } from "../util.js";
import { derive } from "../model.js";
import { decompose, within, summarize } from "../flows.js";
import { donut, donutLegend, stackedHBar, hbar, compact, mount } from "../charts.js";
import { hero, tile, tileRow, chartCard, chartName, footnote, valueList } from "./parts.js";

/** @typedef {import('../types.js').Model} Model */

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const d = derive(m);
  const grid = el("div", { class: "grid" });
  const t = d.totals;

  // ------------------------------------------------------------- the lead ---
  const lead = card("", { span: "span-12 flush" });
  const spark = d.history.slice(-45).map((h) => h.total);
  const last = d.history.at(-1);
  lead.append(hero({
    host: lead,
    label: "台幣總資產",
    value: money(t.total),
    delta: last && isNum(last.change) && last.change !== 0
      ? { abs: last.change, pct: t.total - last.change ? last.change / (t.total - last.change) : null,
          since: "較前一次同步" }
      : null,
    sub: last ? `資料截至 ${last.day}` : undefined,
    spark,
  }));
  grid.append(lead);

  // Without a rate the IBKR account cannot be valued in TWD at all, and
  // silently treating USD as TWD would understate it by ~97%.
  if (!d.rate && d.holdings.some((h) => h.currency === "USD")) {
    const warn = card("缺少匯率", {
      note: "history 最後一列沒有匯率，美股部位無法換算，以下台幣金額都少算了美股。",
      warn: true,
    });
    grid.append(warn);
  }

  // ------------------------------------------------------------- the tiles ---
  // "How much did the total move" mixes the market with money paid in or
  // taken out: a salary deposit reads as a good month. The decomposition keeps
  // only what the holdings themselves did.
  const steps = decompose(m).steps;
  const month = last ? summarize(within(steps, daysBefore(last.day, 30))) : null;
  const ytd = t.realizedYtd + t.dividendsYtd;
  const tone = (v) => (Math.round(v) === 0 ? "" : v > 0 ? "up" : "down");
  // Merged by symbol, as everywhere a position is counted.
  const held = d.bySymbol.filter((h) => h.valueTwd > 0);
  grid.append(el("section", { class: "card span-12 flush" }, tileRow([
    tile({
      label: "現金 / 待交割", value: money(t.cash),
      deltaText: `佔 ${pct(t.cashPct, 1)}`,
    }),
    tile({
      label: "持股市值", value: money(t.stock),
      deltaText: `佔 ${pct(t.stockPct, 1)}`,
    }),
    tile({
      label: "未實現損益", value: signedMoney(t.unrealized),
      tone: t.unrealized >= 0 ? "up" : "down",
      deltaText: t.unrealizedCost > 0 ? signedPct(t.unrealized / t.unrealizedCost) : undefined,
      sub: `${held.filter((h) => h.pnlTwd > 0).length} 檔獲利 · `
        + `${held.filter((h) => h.pnlTwd < 0).length} 檔虧損`,
    }),
    tile({
      label: "近 30 天市場漲跌",
      value: month && month.twr !== null ? signedMoney(month.market) : DASH,
      tone: month && month.twr !== null ? (month.market >= 0 ? "up" : "down") : "",
      deltaText: month && isNum(month.twr) ? signedPct(month.twr) : undefined,
      sub: month && month.twr !== null ? `${Math.round(month.dividend) ? `另有配息 ${money(month.dividend)} · ` : "另有"}資金進出 ${signedMoney(month.flow)}`
        : "資料不足 30 天",
    }),
    tile({
      label: `${t.year} 已實現＋配息`, value: signedMoney(ytd),
      tone: tone(ytd),
      sub: `實現 ${signedMoney(t.realizedYtd)} · 配息 ${money(t.dividendsYtd)}`,
    }),
  ])));

  // -------------------------------------------------------- total return ---
  // The one honest performance number in this data, and the thing `summary`
  // never adds up: what the broker sheets say has been made, realized and not.
  // Three signed amounts are a list, not a chart: each prints in full, with a
  // bar for its size. "（累計）" on two of three rows is redundant once the
  // footnote says so.
  const parts = [
    { name: "未實現損益", value: t.unrealized },
    { name: "已實現損益", value: t.realizedAll },
    { name: "除權息收入", value: t.dividendsAll },
  ];
  const returnCard = card("總報酬", { span: "half" });
  returnCard.append(el("div", { class: "big-line" }, [
    el("span", {
      class: "big-value " + (t.totalReturn >= 0 ? "up" : "down"),
      text: signedMoney(t.totalReturn),
    }),
    el("span", { class: "big-note", text: "未實現 + 已實現 + 除權息" }),
  ]));
  returnCard.append(valueList(parts.map((p) => ({ label: p.name, value: p.value }))));
  // The same realized and dividend figures, year by year: the two lines above
  // are these columns added up. It sits here rather than in the tile row
  // because it is what the total is made of - and the tile only ever shows the
  // current year, which on 1 January is nothing at all.
  const perYear = d.byYear.some((y) => y.year === t.year)
    ? d.byYear
    : [...d.byYear, { year: t.year, realized: 0, dividends: 0, total: 0 }];
  returnCard.append(table([
    { key: "year", label: "年度", align: "left", sortable: false },
    {
      key: "realized", label: "已實現", sortable: false,
      fmt: (v) => signedMoney(v), cls: (r) => tone(r.realized),
    },
    { key: "dividends", label: "配息", sortable: false, fmt: (v) => money(v) },
    {
      key: "total", label: "合計", sortable: false,
      fmt: (v) => signedMoney(v), cls: (r) => `strong ${tone(r.total)}`,
    },
  ], [...perYear].reverse()));
  returnCard.append(footnote("各年度加起來就是上面的已實現與除權息；未實現損益是目前持股的帳面數字，"
    + "沒有年度歸屬。美元以最新匯率換算。"));
  grid.append(returnCard);

  // --------------------------------------------------------- allocation ---
  const allocItems = d.allocation.map((a) => ({ label: a.label, value: a.value }));
  const allocCard = chartCard("資產配置", donut({
    items: allocItems,
    centerLabel: "總資產",
    centerValue: compact(t.total),
  }), {
    span: "half",
    chartClass: "chart short",
    note: "手動持股（複委託）單獨一類，不併入台股。",
  });
  // The legend lives in HTML under the ring, so three fields per row can wrap
  // instead of being laid across the donut at phone widths.
  allocCard.append(donutLegend(allocItems));
  grid.append(allocCard);

  // ------------------------------------------------------------- brokers ---
  grid.append(chartCard("各券商資產", stackedHBar({
    names: d.brokers.map((b) => b.label),
    series: [
      { name: "現金/待交割", values: d.brokers.map((b) => b.cash) },
      { name: "持股市值", values: d.brokers.map((b) => b.stock) },
    ],
  }), {
    span: "half",
    chartClass: "chart short",
    note: "現金含尚未交割的 T+2 淨額。",
  }));

  // -------------------------------------------------------- top holdings ---
  // Merged across brokers: 0050 is held at both 富邦 and 永豐, and listing it
  // twice would both clutter the ranking and understate its real weight.
  const top = d.bySymbol.filter((h) => h.valueTwd > 0).slice(0, 10);
  grid.append(chartCard("前 10 大持股", hbar({
    // Tickers for US holdings: their legal names are long enough to set the
    // left gutter for every row and squeeze the bars into what is left.
    names: top.map(chartName),
    values: top.map((h) => h.valueTwd),
    label: "市值 (TWD)",
    sub: top.map((h) => `${h.symbol}　佔持股 ${pct(h.weight, 1)}　${signedPct(h.roi)}`
      + (h.brokers.length > 1 ? `　（${h.brokers.length} 家券商合計）` : "")),
  }), {
    span: "half", chartClass: "chart short",
    note: "同一檔在多家券商的部位已合併。美股顯示代號。",
  }));

  return grid;
}


/** The calendar day `n` days before `day`, both `YYYY-MM-DD`. */
function daysBefore(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
