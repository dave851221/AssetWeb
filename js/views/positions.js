// 持股 - the cross-broker view the spreadsheet cannot give you.
//
// AssetSync keeps one sheet per broker, each in its own currency, so "how much
// of 2330 do I actually hold, and across which accounts" needs three sheets and
// a calculator. Everything here is already merged and already in TWD.
//
// Four forms, each with one job:
//
//   - **Treemap** - allocation. Area is market value, colour is the broker.
//     Colour is deliberately *not* mapped to return: that would put a red-green
//     ramp on the one channel with nothing to back it up, and red-vs-green is
//     the colour-vision failure case. Return gets its own chart below.
//   - **Diverging bars** - who is making and losing money. Position carries the
//     sign, the label carries the number, hue is redundant reinforcement.
//   - **Exposure** - risk. How concentrated the money is, and how much market
//     it really rides once a 2x fund is counted at 2x (see exposure.js).
//   - **Table** - the relief layer. Every value above is here without hovering.

import {
  el, card, table, money, priceText, signedMoney, pct, signedPct, isNum, chip, DASH,
} from "../util.js";
import { derive } from "../model.js";
import { treemap, divergingBars, htmlLegend, barRows, mount } from "../charts.js";
import { exposure } from "../exposure.js";
import {
  tile, tileRow, chartCard, chartName, barCell, shareCell, footnote, nameCell,
} from "./parts.js";

/** @typedef {import('../types.js').Model} Model */

const tone = (v) => (isNum(v) && v !== 0 ? (v > 0 ? "up" : "down") : "");
const shareText = (v) => (isNum(v) ? v.toLocaleString("zh-TW", { maximumFractionDigits: 4 }) : DASH);

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const d = derive(m);
  const grid = el("div", { class: "grid" });
  const t = d.totals;
  // Delisted rows carry a market value of 0 and a -100% return. They belong in
  // the table and in the loss totals, but a zero-area treemap tile would only
  // distort the chart that plots magnitude.
  const live = d.holdings.filter((h) => h.valueTwd > 0);

  // ------------------------------------------------------------- the stats ---
  const manual = d.allocation.find((x) => x.key === "manual")?.value ?? 0;
  const ex = exposure(d.bySymbol, manual, t.total);
  const biggest = ex.biggest;
  grid.append(el("section", { class: "card span-12 flush" }, tileRow([
    tile({ label: "持股市值", value: money(t.stock), sub: `${ex.count} 檔（跨券商合併）` }),
    tile({
      label: "未實現損益", value: signedMoney(t.unrealized),
      tone: t.unrealized >= 0 ? "up" : "down",
      deltaText: t.unrealizedCost > 0 ? signedPct(t.unrealized / t.unrealizedCost) : undefined,
      // Per symbol, like the count beside it: 0050 at two brokers is one
      // position, not one winner per account.
      sub: `${ex.winners} 檔賺 · ${ex.losers} 檔賠`
        + (t.delisted ? ` · ${t.delisted} 檔下市` : ""),
    }),
    tile({
      label: "前 5 大佔持股", value: pct(ex.top5, 0),
      sub: biggest ? `最大：${chartName(biggest)} ${pct(ex.top1, 1)}` : undefined,
    }),
    tile({
      label: "有效持股檔數", value: isNum(ex.effective) ? `${ex.effective.toFixed(1)} 檔` : DASH,
      sub: isNum(ex.effective)
        ? `持有 ${ex.count} 檔，分散度等同平均分配的 ${Math.round(ex.effective)} 檔`
        : undefined,
    }),
    tile({
      label: "市場曝險", value: isNum(ex.exposurePct) ? pct(ex.exposurePct, 0) : DASH,
      sub: ex.leveraged.length ? "佔總資產，槓桿 ETF 依倍數計" : "佔總資產",
    }),
  ])));

  // ------------------------------------------------------------- treemap ---
  const groups = groupByBroker(d, live);
  if (groups.length) {
    const tmCard = card("配置全景", { span: "span-12", note: "面積是市值，顏色是券商。" });
    // A treemap is a single ECharts series, so it has no series names for a
    // built-in legend - identity has to come from real HTML beside it.
    tmCard.append(htmlLegend(groups.map((g) => g.name)));
    tmCard.append(mount(tmCard, treemap({ groups }), { class: "chart tall" }));
    grid.append(tmCard);
  }

  // ------------------------------------------------------ diverging bars ---
  // Merged by symbol: a stock held at two brokers is one position, and two
  // bars for it would both clutter the ranking and split its real P&L.
  const ranked = d.bySymbol.filter((h) => h.valueTwd > 0)
    .sort((a, b) => b.pnlTwd - a.pnlTwd);
  grid.append(chartCard("未實現損益排行", divergingBars({
    // Tickers for US holdings - their legal names would set the left gutter.
    names: ranked.map(chartName),
    values: ranked.map((h) => h.pnlTwd),
    label: "未實現損益 (TWD)",
    sub: ranked.map((h) => `${h.symbol}　${signedPct(h.roi)}　市值 ${money(h.valueTwd)}`
      + (h.brokers.length > 1 ? `　（${h.brokers.length} 家券商合計）` : "")),
  }), {
    span: "half",
    height: barRows(ranked.length, { min: 380 }),
    note: "同一檔在多家券商的部位已合併。",
  }));

  // ------------------------------------------------------------ exposure ---
  grid.append(exposureCard(ex, t.total));

  // --------------------------------------------------------------- table ---
  const maxValue = Math.max(...d.holdings.map((h) => h.valueTwd), 1);
  const maxPnl = Math.max(...d.holdings.map((h) => Math.abs(h.pnlTwd)), 1);
  const tableCard = card("全部持股", {
    span: "span-12",
    note: t.delisted ? `含 ${t.delisted} 檔已下市（名稱空白、股價 0）。` : undefined,
  });
  tableCard.append(table([
    {
      key: "name", label: "標的", align: "left",
      value: (r) => r.name || r.symbol,
      fmt: (_v, r) => (r.delisted
        ? nameCell({ ...r, name: r.name || "(空白)" }, chip("已下市", "flag"))
        : nameCell(r)),
    },
    { key: "broker", label: "券商", align: "left", fmt: (_v, r) => brokerLabel(d, r.broker), phone: false },
    { key: "qty", label: "股數", fmt: (v) => shareText(v), phone: false },
    { key: "avgCost", label: "成本均價", fmt: (v, r) => priceText(v, r.currency), phone: false },
    { key: "price", label: "現價", fmt: (v, r) => priceText(v, r.currency), phone: false },
    { key: "costTwd", label: "成本 (TWD)", fmt: (v) => money(v), phone: false },
    { key: "valueTwd", label: "市值 (TWD)", fmt: (v) => barCell(v, maxValue, (x) => money(x)) },
    {
      key: "pnlTwd", label: "未實現損益 (TWD)",
      fmt: (v) => barCell(v, maxPnl, (x) => signedMoney(x)), phone: false,
    },
    { key: "roi", label: "報酬率", fmt: (v) => signedPct(v), cls: (r) => tone(r.roi) },
    { key: "weight", label: "佔持股", fmt: (v) => shareCell(v), phone: false },
  ], d.holdings, { sortKey: "valueTwd", scroll: true }));
  tableCard.append(footnote(
    `券商分頁一律是原幣；「(TWD)」欄由本站換算，目前匯率 ${d.rate ? d.rate.toFixed(4) : DASH}。`,
  ));
  grid.append(tableCard);

  return grid;
}

/** Holdings grouped by broker, in the fixed broker order so hues never move. */
function groupByBroker(d, holdings) {
  return d.brokers
    .map((b) => ({
      name: b.label,
      children: holdings
        .filter((h) => h.broker === b.broker)
        .map((h) => ({
          name: h.name || h.symbol,
          // What the treemap prints inside the tile: the Taiwanese name the
          // reader knows it by, or a US ticker rather than a legal name.
          short: chartName(h),
          value: h.valueTwd,
          cost: h.costTwd,
          roi: h.roi ?? 0,
          sub: `${h.symbol}　${signedPct(h.roi)}`,
        })),
    }))
    .filter((g) => g.children.length);
}

const brokerLabel = (d, broker) =>
  d.brokers.find((b) => b.broker === broker)?.label ?? broker;

/**
 * Concentration and leverage, in one card: how much of the money is in a few
 * names, and how much market it rides once a 2x fund counts as 2x.
 *
 * @param {ReturnType<typeof exposure>} ex
 * @param {number} total
 */
function exposureCard(ex, total) {
  const node = card("集中度與槓桿曝險", { span: "half" });
  node.append(el("div", { class: "big-line" }, [
    el("span", { class: "big-value", text: money(ex.exposure) }),
    el("span", {
      class: "big-note",
      text: isNum(ex.exposurePct) ? `市場曝險，相當於總資產的 ${pct(ex.exposurePct, 0)}` : "市場曝險",
    }),
  ]));

  const rows = [
    { label: "最大單一持股", v: ex.top1, sub: ex.biggest ? chartName(ex.biggest) : "" },
    { label: "前 3 大", v: ex.top3, sub: "" },
    { label: "前 5 大", v: ex.top5, sub: "" },
  ];
  node.append(el("div", { class: "conc" }, rows.map((r) => el("div", { class: "conc-row" }, [
    el("span", { class: "conc-label", text: r.label + (r.sub ? `（${r.sub}）` : "") }),
    shareCell(r.v),
  ]))));

  if (ex.leveraged.length) {
    node.append(table([
      { key: "name", label: "槓桿 / 反向 ETF", align: "left", value: (r) => r.name || r.symbol, fmt: (_v, r) => nameCell(r) },
      { key: "multiple", label: "倍數", fmt: (v) => `${v > 0 ? "" : "−"}${Math.abs(v)}x` },
      { key: "valueTwd", label: "市值", fmt: (v) => money(v) },
      { key: "exposureTwd", label: "曝險", fmt: (v) => signedMoney(v) },
    ], ex.leveraged, { sortKey: "valueTwd" }));
    node.append(footnote(
      `槓桿部位讓曝險比市值多出 ${signedMoney(ex.extra)}。倍數依代號判斷：台股 L 結尾為 2 倍、`
      + "R 結尾為反向，美股依常見槓桿 ETF 名單，其餘以 1 倍計。",
    ));
  } else {
    node.append(footnote(
      total > 0 ? "沒有槓桿或反向 ETF，曝險就是持股市值。" : "",
    ));
  }
  return node;
}
