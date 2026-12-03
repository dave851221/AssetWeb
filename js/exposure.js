// How concentrated the portfolio is, and how much market it is really exposed
// to once leveraged ETFs are counted at their multiple.
//
// Market value understates the risk of a leveraged fund: NT$1 of a 2x fund
// (00631L, 元大台灣50正2) moves like NT$2 of the index. Adding it up at face
// value makes a portfolio look calmer than it will behave on a bad day.
//
// The multiple comes from the listing convention rather than from a data feed,
// because no source in this app reports it:
//
//   - Taiwan: a leveraged ETF's code ends in L and is 2x (正2); an inverse
//     one ends in R and is -1x (反1). Bond funds end in B and are 1x.
//   - US: tickers say nothing, so the well-known leveraged and inverse funds
//     are listed by name below. Anything not on the list counts as 1x - an
//     unlisted 3x fund would be understated, never overstated.

/** Daily-reset multiples of the common US leveraged and inverse ETFs. */
const US_MULTIPLE = {
  TQQQ: 3, SQQQ: -3, QLD: 2, QID: -2, UPRO: 3, SPXL: 3, SPXU: -3, SPXS: -3,
  SSO: 2, SDS: -2, SOXL: 3, SOXS: -3, TNA: 3, TZA: -3, TECL: 3, TECS: -3,
  FNGU: 3, FNGD: -3, LABU: 3, LABD: -3, TMF: 3, TMV: -3, UBT: 2, TBT: -2,
  NVDL: 2, NVDU: 2, TSLL: 2, TSLQ: -1, CONL: 2, MSTU: 2, MSTX: 2, BITX: 2,
  SH: -1, PSQ: -1, DOG: -1,
};

/**
 * The exposure multiple of one holding: 2 for a 2x fund, -1 for an inverse.
 *
 * @param {{symbol: string, name?: string, market?: 'TW'|'US', currency?: string}} h
 */
export function multipleOf(h) {
  const us = h.market === "US" || h.currency === "USD";
  if (us) return US_MULTIPLE[/** @type {keyof typeof US_MULTIPLE} */ (h.symbol)] ?? 1;
  if (/^00\d{3,4}L$/.test(h.symbol) || /正2/.test(h.name || "")) return 2;
  if (/^00\d{3,4}R$/.test(h.symbol) || /反1/.test(h.name || "")) return -1;
  return 1;
}

/**
 * Concentration and exposure over the merged-by-symbol holdings.
 *
 * `effective` is the inverse Herfindahl index: the number of equal-sized
 * holdings that would be exactly as concentrated as this portfolio. Seventeen
 * holdings where one is a quarter of the money behave like far fewer.
 *
 * @param {any[]} bySymbol  Derived.bySymbol, value descending
 * @param {number} manualStock  TWD in the manual sheet's 持股市值 rows
 * @param {number} total  total assets, TWD
 */
export function exposure(bySymbol, manualStock, total) {
  const live = bySymbol.filter((h) => h.valueTwd > 0);
  const value = live.reduce((a, h) => a + h.valueTwd, 0);
  const weights = live.map((h) => (value ? h.valueTwd / value : 0));
  const hhi = weights.reduce((a, w) => a + w * w, 0);
  const top = (n) => weights.slice(0, n).reduce((a, w) => a + w, 0);

  const leveraged = live
    .map((h) => ({ ...h, multiple: multipleOf(h) }))
    .filter((h) => h.multiple !== 1)
    .map((h) => ({ ...h, exposureTwd: h.valueTwd * h.multiple }));
  // Manual holdings have no per-stock detail, so they count once, at 1x.
  const gross = live.reduce((a, h) => a + h.valueTwd * multipleOf(h), 0) + manualStock;

  return {
    count: live.length,
    winners: live.filter((h) => h.pnlTwd > 0).length,
    losers: live.filter((h) => h.pnlTwd < 0).length,
    top1: top(1), top3: top(3), top5: top(5),
    biggest: live[0] ?? null,
    effective: hhi > 0 ? 1 / hhi : null,
    exposure: gross,
    exposurePct: total > 0 ? gross / total : null,
    leveraged,
    extra: gross - value - manualStock,
  };
}
