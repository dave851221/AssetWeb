// Shared view pieces: the figures, the filter row, and the table cells that
// carry a bar.
//
// These are the "is it even a chart?" answers. A single current value with a
// trend is a stat tile, not a one-bar bar chart; the number a view leads with
// is a hero figure, and there is exactly one per view.

import { el, card, money, signedMoney, pct, signedPct, isNum, int, DASH } from "../util.js";
import { mount, sparkline, compact } from "../charts.js";
import { RANGES } from "../model.js";

/**
 * The one number a view leads with. >=48px, in the same sans as everything
 * else, with its delta and an optional sparkline beside it.
 *
 * Proportional figures, not tabular: at display sizes `tabular-nums` gives
 * every digit the width of a zero and the number reads loose.
 *
 * @param {{label: string, value: string, delta?: {abs: number, pct: number|null, since: string}|null,
 *          sub?: string, spark?: number[], host?: import('../util.js').Card}} spec
 */
export function hero({ label, value, delta, sub, spark, host }) {
  const kids = [
    el("div", { class: "hero-label", text: label }),
    el("div", { class: "hero-value", text: value }),
  ];
  if (delta) {
    kids.push(el("div", { class: "hero-delta" }, [
      el("span", {
        class: "delta " + (delta.abs >= 0 ? "up" : "down"),
        // The arrow is the secondary channel: the direction never rests on
        // colour alone.
        text: `${delta.abs >= 0 ? "▲" : "▼"} ${signedMoney(delta.abs)}`
          + (isNum(delta.pct) ? `　${signedPct(delta.pct)}` : ""),
      }),
      el("span", { class: "delta-since", text: delta.since }),
    ]));
  }
  if (sub) kids.push(el("div", { class: "hero-sub", text: sub }));

  const left = el("div", { class: "hero-text" }, kids);
  const node = el("div", { class: "hero" }, left);
  if (spark && spark.length > 1 && host) {
    node.append(el("div", { class: "hero-spark" },
      mount(host, sparkline({ values: spark }), { class: "spark" })));
  }
  return node;
}

/**
 * A stat tile: label, value, optional delta and sub-line.
 *
 * @param {{label: string, value: string, delta?: number|null, deltaText?: string,
 *          sub?: string, tone?: ''|'up'|'down'}} spec
 */
export function tile({ label, value, delta, deltaText, sub, tone = "" }) {
  return el("div", { class: "tile" }, [
    el("div", { class: "tile-label", text: label }),
    el("div", { class: "tile-value " + tone, text: value }),
    isNum(delta) || deltaText
      ? el("div", { class: "tile-delta " + (isNum(delta) ? (delta >= 0 ? "up" : "down") : "") },
          deltaText ?? signedMoney(/** @type {number} */ (delta)))
      : null,
    sub ? el("div", { class: "tile-sub", text: sub }) : null,
  ]);
}

export const tileRow = (tiles) => el("div", { class: "tile-row" }, tiles);

/**
 * Rewrite a tile after the fact.
 *
 * For the figures that only become knowable once an async check lands - a
 * per-share average is only meaningful if no stock split falls inside the
 * window, and that is decided by the price series, which arrives later.
 *
 * @param {HTMLElement} node a node returned by tile()
 * @param {{value?: string, sub?: string, tone?: string}} patch
 */
export function retile(node, { value, sub, tone }) {
  const v = node.querySelector(".tile-value");
  const s = node.querySelector(".tile-sub");
  if (v && value !== undefined) {
    v.textContent = value;
    v.className = "tile-value " + (tone ?? "");
  }
  if (sub !== undefined) {
    if (s) s.textContent = sub;
    else node.append(el("div", { class: "tile-sub", text: sub }));
  }
}

/**
 * The range filter: one row, above the content it scopes.
 *
 * Presets as a segmented control rather than a calendar - nobody fights a date
 * grid for "last 30 days". Selection is marked by fill *and* `aria-pressed`,
 * so it is not colour-alone.
 *
 * @param {string} current
 * @param {(key: string) => void} onChange
 */
export function rangeRow(current, onChange) {
  return el("div", { class: "filter-row" }, [
    el("div", { class: "segmented", role: "group", "aria-label": "期間" },
      RANGES.map(([key, label]) => el("button", {
        class: "seg" + (key === current ? " on" : ""),
        "aria-pressed": String(key === current),
        text: label,
        onclick: () => onChange(key),
      }))),
  ]);
}

/**
 * A legend whose keys are switches: tap one to hide or show its series.
 *
 * Real buttons above the chart rather than ECharts' own legend, because what
 * is switched on also decides the figures printed beside the chart and the
 * form the chart takes. Off is a hollow swatch and struck-through text as well
 * as `aria-pressed`, never just a paler colour.
 *
 * Switching off the last one brings them all back: an empty chart answers
 * nothing, and that is the quickest way to reset.
 *
 * @param {{key: string, label: string, color: string}[]} items
 * @param {Set<string>} hidden  keys that are off; changed in place
 * @param {() => void} onChange
 */
export function keyToggles(items, hidden, onChange) {
  const node = el("div", { class: "key-toggles", role: "group", "aria-label": "顯示哪些項目" });
  const paint = () => {
    node.replaceChildren(
      ...items.map((it) => {
        const on = !hidden.has(it.key);
        return el("button", {
          class: "key-toggle" + (on ? " on" : ""), "aria-pressed": String(on),
          onclick: () => {
            if (on) hidden.add(it.key); else hidden.delete(it.key);
            if (items.every((x) => hidden.has(x.key))) hidden.clear();
            paint();
            onChange();
          },
        }, [
          el("span", { class: "swatch", style: `--key:${it.color}` }),
          el("span", { text: it.label }),
        ]);
      }),
      ...(items.some((x) => hidden.has(x.key)) ? [el("button", {
        class: "key-reset", text: "全部顯示",
        onclick: () => { hidden.clear(); paint(); onChange(); },
      })] : []),
    );
  };
  paint();
  return node;
}

/**
 * A table cell that is part number, part bar.
 *
 * The bar is a share of the row's own maximum, so a column of them reads as a
 * ranking without needing a separate chart. One hue, because the number beside
 * it already carries magnitude - this is reinforcement, not a value ramp.
 *
 * @param {number|null} v
 * @param {number} max
 * @param {(v: number|null) => string} fmt
 */
export function barCell(v, max, fmt = (x) => money(x)) {
  if (!isNum(v)) return el("span", { class: "dim", text: DASH });
  const w = max > 0 ? Math.max(1, Math.round((Math.abs(v) / max) * 100)) : 0;
  return el("div", { class: "bar-cell" }, [
    el("span", { class: "bar-num", text: fmt(v) }),
    el("span", { class: "bar-track" },
      el("span", { class: "bar-fill" + (v < 0 ? " down" : ""), style: `width:${w}%` })),
  ]);
}

/**
 * A share cell: a percentage and a proportional track.
 *
 * @param {number|null} v fraction
 */
export function shareCell(v) {
  if (!isNum(v)) return el("span", { class: "dim", text: DASH });
  return el("div", { class: "bar-cell" }, [
    el("span", { class: "bar-num", text: pct(v, 1) }),
    el("span", { class: "bar-track" },
      el("span", { class: "bar-fill", style: `width:${Math.round(v * 100)}%` })),
  ]);
}

/**
 * A card whose body is one chart.
 *
 * Charts always fit their card. Sideways scrolling was tried and removed: on a
 * phone it fights the page's own gesture, and on a chart with its own zoom
 * (the candlesticks) it means two conflicting ways to move along the same
 * axis. Anything with too many categories for the width becomes a horizontal
 * form that grows downwards instead - see `distribution()`.
 *
 * @param {string} title
 * @param {any} option ECharts option, from a builder in charts.js
 * @param {{span?: string, note?: string, warn?: boolean, chartClass?: string,
 *          legend?: HTMLElement, height?: number}} [opts]
 */
export function chartCard(title, option, { span, note, warn, chartClass, legend, height } = {}) {
  const node = card(title, { span, note, warn });
  if (legend) node.append(legend);
  node.append(mount(node, option, { class: chartClass || "chart", height }));
  return node;
}

/**
 * The name a chart should print for a holding.
 *
 * US names are corporate legal names - "VANGUARD S&P 500 ETF", "INTERACTIVE
 * BROKERS GRO-CL A" - and in a horizontal bar chart the longest one sets the
 * left gutter for every row, squeezing the plot into whatever is left. The
 * ticker is what the reader actually calls it, and it is short. Taiwanese
 * names are already short and are the familiar form, so they stay.
 *
 * @param {{name?: string, symbol: string, market?: 'TW'|'US', currency?: string}} row
 */
export const chartName = (row) =>
  (row.market === "US" || row.currency === "USD" ? row.symbol : (row.name || row.symbol));

/** Small print under a chart - the caveats that keep a number honest. */
export const footnote = (text) => el("p", { class: "footnote", text });

export { compact };

/**
 * What goes on top and what goes underneath when a holding is named in two
 * lines. US rows lead with the ticker, Taiwanese rows with the name.
 *
 * @param {{symbol: string, name?: string, market?: 'TW'|'US', currency?: string}} row
 */
export function nameParts(row) {
  const us = row.market === "US" || row.currency === "USD";
  return {
    top: us ? row.symbol : (row.name || row.symbol),
    below: us ? (row.name || "") : (row.name ? row.symbol : ""),
    // The line underneath is a long legal name, so anything worth reading
    // should go before it rather than after.
    long: us,
  };
}

/**
 * A holding's name over its code, in one cell - the way a broker app lists
 * them. US rows put the ticker on top, since that is what the reader calls it,
 * with the legal name small and clipped underneath.
 *
 * @param {{symbol: string, name?: string, market?: 'TW'|'US', currency?: string}} row
 * @param {Node|string} [extra]  something to put after the name, e.g. a chip
 */
export function nameCell(row, extra) {
  const { top, below } = nameParts(row);
  return el("span", { class: "cell-name", title: [row.symbol, row.name].filter(Boolean).join(" ") }, [
    el("span", { class: "cell-name-top" }, [el("span", { class: "cell-name-text", text: top }), extra]),
    below ? el("small", { text: below }) : null,
  ].filter(Boolean));
}

/**
 * A `YYYY-MM-DD` cell that drops the century on a phone: "26-10-06" keeps the
 * year and saves the width a table needs for the columns that matter.
 *
 * @param {string} day
 */
export const dayCell = (day) => (typeof day === "string" && day.length === 10
  ? el("span", {}, [el("span", { class: "ph-off", text: day.slice(0, 2) }), day.slice(2)])
  : day);

// ------------------------------------------------------------- rankings ---

/**
 * One row of a ranking: name over detail on the left, the exact amount over a
 * bar for its size on the right.
 *
 * @param {{top: string, below?: string, value: number, max: number,
 *          fmt: (v: number) => string, neutral?: boolean, extra?: boolean, title?: string}} spec
 */
function rankRow({ top, below, value, max, fmt, neutral = false, extra = false, title }) {
  const tone = neutral || !value ? "" : value > 0 ? " up" : " down";
  const w = max > 0 ? Math.max(1.5, (Math.abs(value) / max) * 100) : 0;
  return el("li", { class: "rank-row" + (extra ? " rank-extra" : ""), title: title || null }, [
    el("div", { class: "rank-name" }, [
      el("span", { class: "rank-top", text: top }),
      below ? el("span", { class: "rank-below", text: below }) : null,
    ]),
    el("span", { class: "rank-val" + tone, text: fmt(value) }),
    el("span", { class: "rank-track" },
      el("span", { class: "rank-fill" + tone, style: `width:${w.toFixed(1)}%` })),
  ]);
}

/**
 * A ranking split at zero: the biggest gains in one column, the biggest losses
 * in the other.
 *
 * This replaced a diverging bar chart - gains to the right of a centre line,
 * losses to the left. As a picture it said less than a list does: names sat in
 * a clipped gutter, amounts were compact labels or hover-only, and with thirty
 * stocks it became a wall of bars to squint along. Here every row prints the
 * name and the exact amount, and the bar under the amount only makes sizes
 * comparable at a glance. Both columns share one scale, so a loss can be held
 * against a gain.
 *
 * Long lists show the top `n` of each side, with a button for the rest - the
 * record only grows, and the ranking is read from the ends.
 *
 * @template T
 * @param {{rows: T[], value: (r: T) => number,
 *          label: (r: T) => {top: string, below?: string, long?: boolean},
 *          sub?: (r: T) => string, fmt?: (v: number) => string,
 *          heads: [string, string], empty?: [string, string],
 *          neutral?: boolean, n?: number, expand?: boolean, unit?: string}} spec
 *   `neutral` drops the gain/loss colours, for amounts that never hit an
 *   account (a what-if); `expand: false` when a full table sits beside it.
 */
export function rankList({
  rows, value, label, sub, fmt = (v) => signedMoney(v), heads,
  empty = ["沒有", "沒有"], neutral = false, n = 10, expand = true, unit = "檔",
}) {
  const scored = rows.map((r) => ({ r, v: value(r) })).filter((x) => isNum(x.v) && x.v !== 0);
  const pos = scored.filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  const neg = scored.filter((x) => x.v < 0).sort((a, b) => a.v - b.v);
  const max = Math.max(0, ...scored.map((x) => Math.abs(x.v)));

  const column = (side, head, blank) => el("div", { class: "rank-col" }, [
    el("div", { class: "rank-head" }, [
      el("span", { text: head }),
      el("small", { text: `${int(side.length)} ${unit}` }),
    ]),
    side.length
      ? el("ol", { class: "rank-list" }, (expand ? side : side.slice(0, n)).map(({ r, v }, i) => {
          const { top, below, long } = label(r);
          const more = sub ? sub(r) : "";
          return rankRow({
            top, below: (long ? [more, below] : [below, more]).filter(Boolean).join(" · "),
            value: v, max, fmt, neutral,
            extra: expand && i >= n, title: [top, below, more].filter(Boolean).join(" "),
          });
        }))
      : el("p", { class: "rank-empty", text: blank }),
  ]);

  const node = el("div", { class: "rank" }, [
    column(pos, heads[0], empty[0]),
    column(neg, heads[1], empty[1]),
  ]);
  if (expand && (pos.length > n || neg.length > n)) {
    const btn = el("button", { class: "btn rank-more", text: `顯示全部 ${int(scored.length)} ${unit}` });
    btn.addEventListener("click", () => {
      const open = node.classList.toggle("open");
      btn.textContent = open ? `只顯示前 ${n} 名` : `顯示全部 ${int(scored.length)} ${unit}`;
    });
    node.append(btn);
  }
  return node;
}

/**
 * A few signed amounts as one list - the parts of a total, say - drawn the
 * same way as a ranking so the two read alike.
 *
 * @param {{label: string, value: number, below?: string}[]} items
 * @param {(v: number) => string} [fmt]
 */
export function valueList(items, fmt = (v) => signedMoney(v)) {
  const max = Math.max(0, ...items.map((x) => Math.abs(x.value)));
  return el("ol", { class: "rank-list rank-plain" },
    items.map((x) => rankRow({ top: x.label, below: x.below, value: x.value, max, fmt })));
}

/**
 * A full table tucked behind a disclosure, for the cards that lead with a
 * ranking: the ranking answers "which ones", the table is there for "and the
 * rest of the numbers".
 *
 * @param {string} summary
 * @param {Node} content
 */
export const disclose = (summary, content) => el("details", { class: "more" }, [
  el("summary", { text: summary }),
  content,
]);
