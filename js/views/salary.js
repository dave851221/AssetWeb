// 薪資 - pay by year, and where a month of it goes.
//
// Everything here comes from two sheets the user keeps by hand: `salary`, one
// row per year, and `budget`, one month of income against fixed spending. Both
// are optional, and both are typed up at different times of the year - so the
// page leads with the last year whose bonuses are all in, and a year still
// being filled in appears in the table without being compared to anything.

import {
  el, card, table, money, signedMoney, pct, signedPct, int, isNum, chip, DASH,
} from "../util.js";
import { derive } from "../model.js";
import { donut, donutLegend, mount, yearColumns, compact } from "../charts.js";
import { salaryYears, monthlyBalance } from "../salary.js";
import { hero, tile, tileRow, chartCard, barCell, shareCell, footnote } from "./parts.js";

/** @typedef {import('../types.js').Model} Model */
/** @typedef {import('../salary.js').SalaryYear} SalaryYear */

const months = (v) => (isNum(v) ? `${v.toFixed(1)} 個月` : DASH);

/** A card's headline number over its chart. */
const bigLine = (value, note) => el("div", { class: "big-line" }, [
  el("span", { class: "big-value", text: value }),
  el("span", { class: "big-note", text: note }),
]);

/** An amount with its change from the year before underneath. */
const withGrowth = (v, g) => (isNum(v)
  ? el("span", { class: "cell-name" }, [
      el("span", { text: money(v) }),
      isNum(g) ? el("small", { text: signedPct(g) }) : null,
    ])
  : DASH);

/** @param {Model} m @param {any} [_arg] */
export function render(m, _arg) {
  const grid = el("div", { class: "grid" });
  const years = salaryYears(m.salary);

  if (!years.length && !m.budget) {
    // `undefined` is a model cached by a version that did not read the sheet.
    grid.append(card("薪資", {
      note: m.salary === undefined
        ? "這份資料是舊版讀取的，按右上角的「重新整理資料」就會出現薪資。"
        : "這份試算表沒有 salary 分頁、欄位名稱對不上，或還沒有填任何一年的月薪。",
    }));
    return grid;
  }

  if (years.length) grid.append(...salaryCards(m, years));
  if (m.budget) grid.append(...budgetCards(m.budget));
  return grid;
}

/**
 * @param {Model} m
 * @param {SalaryYear[]} years
 * @returns {HTMLElement[]}
 */
function salaryCards(m, years) {
  const out = [];
  // Excel computes 概估年薪 and friends; openpyxl only writes the formulas. If
  // the recalculation step was skipped upstream they arrive blank beside
  // amounts that are all there - and then no year's total can be trusted.
  const uncomputed = years.some((y) => isNum(y.monthly) && y.feb !== null && y.aug !== null
    && y.total === null);
  const done = uncomputed ? [] : years.filter((y) => y.complete);
  const paid = years.filter((y) => isNum(y.monthly) && y.monthly > 0);
  const last = done.at(-1);
  const now = paid.at(-1);
  const first = paid[0];
  const open = years.filter((y) => !y.complete);

  if (uncomputed) {
    out.push(card("公式欄位是空的", {
      note: "salary 分頁的年薪等欄位是 Excel 公式，這份檔案存檔後還沒有重算過，"
        + "所以年薪、稅後與各種比例都算不出來。用 Excel 打開並存檔一次就會恢復。",
      warn: true,
    }));
  }

  // ------------------------------------------------------------- the lead ---
  if (last) {
    const before = years.find((y) => y.year === last.year - 1);
    const lead = card("", { span: "span-12 flush" });
    lead.append(hero({
      label: `${last.year} 年概估年薪`,
      value: money(last.total),
      delta: isNum(last.totalGrowth) && before
        ? {
            abs: /** @type {number} */ (last.total) - /** @type {number} */ (before.total),
            pct: last.totalGrowth, since: `較 ${before.year} 年`,
          }
        : null,
      sub: "底薪 ＋ 年終 ＋ 二月分紅 ＋ 八月分紅，不含加班費",
    }));
    out.push(lead);
  }

  // ------------------------------------------------------------ the tiles ---
  const total = done.reduce((a, y) => a + (y.total ?? 0), 0);
  const net = done.reduce((a, y) => a + (y.net ?? 0), 0);
  const tiles = [];
  if (now) {
    tiles.push(tile({
      label: "月薪", value: money(now.monthly),
      deltaText: isNum(now.raise) ? `${signedPct(now.raise)}　較 ${now.year - 1} 年` : undefined,
      sub: now.note || undefined,
    }));
  }
  if (last) {
    tiles.push(
      tile({
        label: `${last.year} 年分紅`, value: money(last.bonus),
        deltaText: isNum(last.bonusGrowth)
          ? `${signedPct(last.bonusGrowth)}　較 ${last.year - 1} 年` : undefined,
        sub: `二月 ${money(last.feb)} · 八月 ${money(last.aug)}`,
      }),
      tile({
        label: "年薪相當於", value: months(last.months),
        deltaText: last.bonusMonths !== null ? `其中分紅 ${months(last.bonusMonths)}` : undefined,
        sub: "以當年平均月薪計",
      }),
      tile({
        label: `${last.year} 年稅後`, value: money(last.net),
        deltaText: `繳稅 ${money(last.tax)}`,
        sub: isNum(last.taxRate) ? `約前一年年薪的 ${pct(last.taxRate, 1)}` : undefined,
      }),
      tile({
        label: `累計年薪（${done[0].year} 年起）`, value: money(total),
        sub: `稅後 ${money(net)}`,
      }),
    );
  }
  if (now && isNum(now.overtime)) {
    tiles.push(tile({
      label: "加班費時薪", value: money(now.overtime),
      deltaText: isNum(now.overtimeLong) ? `超過 2 小時 ${money(now.overtimeLong)}` : undefined,
      sub: "前 2 小時 1.34 倍，之後 1.67 倍",
    }));
  }
  if (tiles.length) out.push(el("section", { class: "card span-12 flush" }, tileRow(tiles)));

  // ------------------------------------------------------ what a year was ---
  const plain = (v) => money(v);
  if (done.length) {
    const short = done.filter((y) => y.partial);
    const notes = [
      short.length ? `${short.map((y) => y.year).join("、")} 年的底薪不到 10 個月，不拿來算增幅。` : "",
      open.length ? `${open.map((y) => y.year).join("、")} 年還沒填完，填好兩次分紅後才會畫上來。` : "",
    ].filter(Boolean);
    const mix = chartCard("年薪組成", yearColumns({
      years: done.map((y) => y.year),
      series: [
        { name: "底薪", values: done.map((y) => y.base ?? 0) },
        { name: "年終", values: done.map((y) => y.yearEnd ?? 0) },
        { name: "二月分紅", values: done.map((y) => y.feb ?? 0) },
        { name: "八月分紅", values: done.map((y) => y.aug ?? 0) },
      ],
      fmt: plain,
      topLabel: (i) => compact(done[i].total ?? 0),
    }), { span: "half", note: "底薪是概估年薪扣掉年終與分紅，年中調薪的年份會反映兩種月薪。" });
    if (notes.length) mix.append(footnote(notes.join("　")));
    out.push(mix);
  }

  if (now && first) {
    const span = now.year - first.year;
    const rise = span > 0
      ? /** @type {number} */ (now.monthly) / /** @type {number} */ (first.monthly) : null;
    const node = card("月薪與調薪", { span: "half" });
    node.append(bigLine(
      rise === null ? money(now.monthly) : signedPct(rise - 1, 1),
      rise === null ? `${now.year} 年`
        : `${first.year} 到 ${now.year} 年，平均每年 ${signedPct(rise ** (1 / span) - 1, 1)}`,
    ));
    node.append(mount(node, yearColumns({
      years: paid.map((y) => y.year),
      series: [{ name: "月薪", values: paid.map((y) => y.monthly ?? 0) }],
      fmt: plain,
      topLabel: (i) => int(paid[i].monthly)
        + (isNum(paid[i].raise) ? `\n${signedPct(paid[i].raise, 1)}` : ""),
    }), { class: "chart" }));
    const remarks = paid.filter((y) => y.note).map((y) => `${y.year} 年：${y.note}`);
    if (remarks.length) node.append(footnote(remarks.join("　")));
    out.push(node);
  }

  // --------------------------------------------------- bonuses and ratings ---
  const bonused = done.filter((y) => y.bonus);
  const lastBonus = bonused.at(-1);
  if (lastBonus) {
    const node = card("分紅", { span: "half" });
    node.append(bigLine(money(lastBonus.bonus),
      `${lastBonus.year} 年二月＋八月`
      + (lastBonus.bonusMonths !== null ? `，相當於 ${months(lastBonus.bonusMonths)}月薪` : "")));
    node.append(mount(node, yearColumns({
      years: bonused.map((y) => y.year),
      series: [
        // The same colours these two have in 年薪組成.
        { name: "二月分紅", values: bonused.map((y) => y.feb ?? 0), slot: 2 },
        { name: "八月分紅", values: bonused.map((y) => y.aug ?? 0), slot: 3 },
      ],
      stack: false,
      fmt: plain,
    }), { class: "chart" }));
    out.push(node);
  }

  const grades = m.salary?.grades ?? [];
  const rated = years.filter((y) => y.rating);
  if (grades.length && rated.length) {
    const latest = rated[rated.length - 1];
    const node = card("考績", {
      span: "half",
      note: "考績影響的是隔年的分紅：例如 "
        + `${latest.year - 1} 年拿到 ${latest.rating}，反映在 ${latest.year} 年的分紅。`,
    });
    node.append(table([
      {
        key: "grade", label: "考績", align: "left", sortable: false,
        fmt: (v, r) => el("span", { class: "cell-name wide" }, [
          el("b", { text: v }), el("small", { text: r.label }),
        ]),
      },
      { key: "share", label: "公司比例", sortable: false, fmt: (v) => shareCell(v) },
      {
        key: "years", label: "我拿到的年度", align: "left", sortable: false,
        fmt: (v) => (v.length
          ? el("span", { class: "chips" }, v.map((y) => chip(
              `${y.year - 1}${y.ratingNote ? `（${y.ratingNote}）` : ""}`, "")))
          : DASH),
      },
    ], grades.map((g) => ({ ...g, years: rated.filter((y) => y.rating === g.grade) }))));
    out.push(node);
  }

  // -------------------------------------------------------------- the tax ---
  const taxed = done.filter((y) => isNum(y.net) && isNum(y.tax));
  if (taxed.length) {
    out.push(chartCard("稅後與繳稅", yearColumns({
      years: taxed.map((y) => y.year),
      series: [
        { name: "稅後", values: taxed.map((y) => y.net ?? 0) },
        { name: "繳稅", values: taxed.map((y) => y.tax ?? 0) },
      ],
      fmt: plain,
      topLabel: (i) => (taxed[i].tax && isNum(taxed[i].taxRate)
        ? `稅 ${pct(taxed[i].taxRate, 1)}` : ""),
    }), {
      span: "half",
      note: "每年五月繳的是前一年所得的稅，所以柱子上的比例是「繳稅 ÷ 前一年年薪」。",
    }));
  }

  // ------------------------------------------------- next to the investing ---
  const byYear = new Map(derive(m).byYear.map((y) => [y.year, y]));
  const both = done.filter((y) => isNum(y.net) && byYear.has(y.year))
    .map((y) => ({ year: y.year, net: y.net ?? 0, inv: /** @type {any} */ (byYear.get(y.year)) }));
  const lastBoth = both.at(-1);
  if (lastBoth && lastBoth.net > 0) {
    const node = card("薪資與投資收益", { span: "half" });
    node.append(bigLine(pct(lastBoth.inv.total / lastBoth.net, 1),
      `${lastBoth.year} 年投資實現收益 ${signedMoney(lastBoth.inv.total)}，相對於稅後薪資`));
    node.append(mount(node, yearColumns({
      years: both.map((y) => y.year),
      series: [
        { name: "稅後薪資", values: both.map((y) => y.net) },
        { name: "已實現損益", values: both.map((y) => Math.round(y.inv.realized)) },
        { name: "除權息收入", values: both.map((y) => Math.round(y.inv.dividends)) },
      ],
      fmt: plain,
      topLabel: (i) => compact(both[i].net + both[i].inv.total),
    }), { class: "chart" }));
    node.append(footnote("投資只算已實現損益與現金配息，還沒賣的漲跌不在內。"));
    out.push(node);
  }

  // ------------------------------------------------------------ the table ---
  const tableCard = card("各年度薪資明細", { span: "span-12" });
  tableCard.append(table([
    {
      key: "year", label: "年度", align: "left",
      fmt: (v, r) => el("span", { class: "cell-flag" }, [
        String(v), r.complete || uncomputed ? null : chip("未填完", "flag"),
      ]),
    },
    {
      key: "rating", label: "上年度考績", align: "left", phone: false,
      fmt: (v, r) => (v ? v + (r.ratingNote ? `（${r.ratingNote}）` : "") : DASH),
    },
    { key: "monthly", label: "月薪", fmt: (v, r) => withGrowth(v, r.raise) },
    { key: "yearEnd", label: "年終", fmt: (v) => money(v), phone: false },
    { key: "feb", label: "二月分紅", fmt: (v, r) => withGrowth(v, r.febGrowth), phone: false },
    { key: "aug", label: "八月分紅", fmt: (v, r) => withGrowth(v, r.augGrowth), phone: false },
    { key: "total", label: "概估年薪", fmt: (v, r) => withGrowth(v, r.totalGrowth) },
    {
      key: "months", label: "相當於", fmt: (v) => months(v), phone: false,
      title: "概估年薪 ÷ 當年平均月薪",
    },
    { key: "tax", label: "繳稅", fmt: (v) => money(v), phone: false },
    { key: "net", label: "稅後", fmt: (v) => money(v), title: "試算表的「含稅收入」欄：概估年薪 − 繳稅" },
    { key: "overtime", label: "加班時薪", fmt: (v) => money(v), phone: false, title: "前 2 小時，月薪 ÷ 240 × 1.34" },
    { key: "overtimeLong", label: "超過 2 小時", fmt: (v) => money(v), phone: false, title: "月薪 ÷ 240 × 1.67" },
    { key: "note", label: "備註", align: "left", phone: false, fmt: (v) => v || DASH },
  ], years, { sortKey: "year" }));
  tableCard.append(footnote("金額下方的百分比是較前一年的增減。"));
  out.push(tableCard);

  return out;
}

/**
 * One month, from the budget sheet: in, out, and what stays.
 *
 * @param {import('../types.js').Budget} budget
 * @returns {HTMLElement[]}
 */
function budgetCards(budget) {
  const b = monthlyBalance(budget);
  // Both income rows are formulas: nothing in means they were not recalculated.
  if (!b.income) return [];
  const out = [el("div", { class: "section-head" }, [
    el("h3", { text: "每月收支" }),
    el("span", { text: "來自 budget 分頁，分紅與繳稅已攤到每個月" }),
  ])];

  out.push(el("section", { class: "card span-12 flush" }, tileRow([
    tile({
      label: "每月收入", value: money(b.income),
      sub: b.sources.map((x) => `${x.item} ${money(x.amount)}`).join(" · "),
    }),
    tile({ label: "繳稅月攤", value: money(b.tax) }),
    tile({
      label: "每月固定支出", value: money(b.spending),
      sub: b.invested ? `其中投資 ${money(b.invested)}` : undefined,
    }),
    tile({
      label: "每月結餘", value: money(b.surplus),
      sub: "收入 − 繳稅 − 固定支出",
    }),
    tile({
      label: "儲蓄率", value: pct(b.savingsRate, 1),
      deltaText: b.invested ? `加上投資 ${pct(b.savingsRateWithInvesting, 1)}` : undefined,
      sub: "投資也是存下來的錢",
    }),
  ])));

  if (b.categories.length) {
    const ring = chartCard("固定支出分類", donut({
      items: b.categories, centerLabel: "每月", centerValue: compact(b.spending),
    }), { span: "half" });
    ring.append(donutLegend(b.categories));
    out.push(ring);
  }

  const items = budget.spending.filter((x) => x.amount > 0);
  const max = Math.max(...items.map((x) => x.amount), 1);
  const list = card("固定支出項目", { span: "half" });
  list.append(table([
    {
      key: "item", label: "項目", align: "left",
      fmt: (v, r) => el("span", { class: "cell-name wide", title: r.note || null }, [
        el("span", { text: v }), r.note ? el("small", { text: r.note }) : null,
      ]),
    },
    { key: "category", label: "分類", align: "left", phone: false },
    { key: "amount", label: "每月", fmt: (v) => barCell(v, max, (x) => money(x)) },
  ], items, { sortKey: "amount" }));
  out.push(list);
  return out;
}
