// What the salary sheet implies but does not say: growth, how many months of
// pay a year came to, which years are not comparable, and the tax rate.

import { isNum } from "./util.js";

/** @typedef {import('./types.js').Salary} Salary */
/** @typedef {import('./types.js').SalaryRow} SalaryRow */
/** @typedef {import('./types.js').Budget} Budget */

/** Relative change, or null when there is nothing meaningful to divide by. */
const growth = (now, before) => (isNum(now) && isNum(before) && before > 0
  ? (now - before) / before : null);

/**
 * @typedef {SalaryRow & {
 *   bonus: number|null, base: number|null, avgMonthly: number|null,
 *   complete: boolean, partial: boolean,
 *   raise: number|null, febGrowth: number|null, augGrowth: number|null,
 *   bonusGrowth: number|null, totalGrowth: number|null,
 *   months: number|null, bonusMonths: number|null, taxRate: number|null
 * }} SalaryYear
 */

/**
 * The sheet's rows, ascending, with everything derived from them.
 *
 * - `base` is 概估年薪 less the three bonuses, not 月薪 × 12: a year with a
 *   mid-year raise was paid at two rates, and the sheet's own total already
 *   accounts for that. It also means the parts always add up to the total.
 * - `complete` - both bonuses are filled in. A year in progress has a total
 *   too (the formula counts a blank as 0), and comparing that with a finished
 *   year would show a pay cut that has not happened.
 * - `partial` - the base covers well under twelve months of pay, as the year
 *   somebody starts a job does. Growth out of such a year is an artefact.
 * - `taxRate` is over the PREVIOUS year's pay: income tax is filed the May
 *   after, so the tax paid in a year belongs to the year before it.
 *
 * @param {Salary|null|undefined} salary
 * @returns {SalaryYear[]}
 */
export function salaryYears(salary) {
  /** @type {SalaryYear[]} */
  const out = [];
  for (const r of salary?.rows ?? []) {
    const before = out.at(-1);
    const prev = before && before.year === r.year - 1 ? before : null;
    const complete = isNum(r.total) && r.total > 0 && isNum(r.monthly)
      && r.feb !== null && r.aug !== null;
    const bonus = r.feb === null && r.aug === null ? null : (r.feb ?? 0) + (r.aug ?? 0);
    const base = complete ? /** @type {number} */ (r.total) - (r.yearEnd ?? 0) - (bonus ?? 0) : null;
    const partial = base !== null && base < /** @type {number} */ (r.monthly) * 10;
    const avgMonthly = base !== null && !partial ? base / 12 : null;
    const comparable = complete && prev !== null && prev.complete && !prev.partial && !partial;
    out.push({
      ...r, bonus, base, avgMonthly, complete, partial,
      raise: growth(r.monthly, prev?.monthly),
      febGrowth: growth(r.feb, prev?.feb),
      augGrowth: growth(r.aug, prev?.aug),
      bonusGrowth: complete && prev?.complete ? growth(bonus, prev.bonus) : null,
      totalGrowth: comparable ? growth(r.total, prev.total) : null,
      months: avgMonthly && isNum(r.total) ? r.total / avgMonthly : null,
      bonusMonths: avgMonthly && bonus !== null ? bonus / avgMonthly : null,
      taxRate: isNum(r.tax) && prev && isNum(prev.total) && prev.total > 0
        ? r.tax / prev.total : null,
    });
  }
  return out;
}

/**
 * The monthly balance, from the budget's items.
 *
 * Yearly rows are skipped: the sheet spreads each of them over twelve months
 * in a row of its own. Regular investing sits among the fixed spending there,
 * but it is money kept, so the savings rate is given both ways.
 *
 * @param {Budget} b
 */
export function monthlyBalance(b) {
  const monthly = b.income.filter((x) => !x.yearly);
  const isTax = (x) => x.item.includes("繳稅");
  const add = (xs) => xs.reduce((a, x) => a + x.amount, 0);
  const sources = monthly.filter((x) => !isTax(x));
  const income = add(sources);
  const tax = add(monthly.filter(isTax));
  const spending = add(b.spending);
  const invested = add(b.spending.filter((x) => x.category === "投資"));
  const surplus = income - tax - spending;

  /** @type {Map<string, number>} */
  const byCategory = new Map();
  for (const x of b.spending) byCategory.set(x.category, (byCategory.get(x.category) ?? 0) + x.amount);

  return {
    sources, income, tax, spending, invested, surplus,
    savingsRate: income > 0 ? surplus / income : null,
    savingsRateWithInvesting: income > 0 ? (surplus + invested) / income : null,
    categories: [...byCategory].map(([label, value]) => ({ label, value }))
      .filter((c) => c.value > 0).sort((x, y) => y.value - x.value),
  };
}
