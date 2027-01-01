// The `salary` and `budget` sheets - both hand-made by the user, neither known
// to AssetSync, which only carries them along when it rewrites the workbook.
//
// So the layout here is somebody's spreadsheet, not a program's output: a year
// cell can read 「2026(Ongoing)」, next year's row is already there with nothing
// but formulas in it, a rating can carry a remark in brackets, and a totals row
// and a second little table sit underneath. Everything is found by its label,
// and both sheets are optional - a workbook without them simply has no salary.
//
// Growth percentages are not read, though the sheet has them: a row that is
// still empty computes to -100%, and that is not a pay cut. salary.js derives
// them from the amounts instead, where it can tell the two apart.

import { str, num, isDash, year, colOf, isBlankRow } from "./cells.js";

/** @typedef {import('../types.js').Grid} Grid */
/** @typedef {import('../types.js').Salary} Salary */
/** @typedef {import('../types.js').SalaryRow} SalaryRow */
/** @typedef {import('../types.js').Budget} Budget */

/** `I (remark)` -> the grade, and the remark on its own. */
function grade(v) {
  const t = str(v);
  if (!t || isDash(t)) return { rating: "", ratingNote: "" };
  const m = /^(.+?)\s*[（(](.+?)[)）]\s*$/.exec(t);
  return m ? { rating: m[1], ratingNote: m[2] } : { rating: t, ratingNote: "" };
}

/**
 * Parse the `salary` sheet.
 *
 * @param {Grid} grid
 * @param {string[]} warnings
 * @returns {Salary|null}
 */
export function parseSalary(grid, warnings) {
  const headRow = grid.findIndex((row) => colOf(row, "年份") === 0 && colOf(row, "月薪") > 0);
  if (headRow < 0) {
    warnings.push("salary：找不到表頭（第一欄應該有「年份」，同一列要有「月薪」），整張跳過");
    return null;
  }
  const head = grid[headRow].map(str);
  const at = {
    rating: colOf(head, "上年度考績"),
    monthly: colOf(head, "月薪"),
    overtime: colOf(head, "基礎加班費"),
    overtimeLong: colOf(head, ">2hr加班費"),
    yearEnd: colOf(head, "年終"),
    feb: colOf(head, "二月分紅"),
    aug: colOf(head, "八月分紅"),
    total: colOf(head, "概估年薪"),
    tax: colOf(head, "繳稅"),
    // Named 含稅收入 in the sheet, but its formula is 概估年薪 - 繳稅: what is
    // left after tax.
    net: colOf(head, "含稅收入"),
    note: colOf(head, "備註"),
  };
  const cell = (row, i) => (i >= 0 ? num(row[i]) : null);

  /** @type {SalaryRow[]} */
  const rows = [];
  /** @type {Salary['totals']} */
  let totals = null;
  let r = headRow + 1;
  for (; r < grid.length; r++) {
    const row = grid[r];
    const y = year(row[0]);
    if (y === null) {
      if (str(row[0]) === "合計") {
        totals = {
          feb: cell(row, at.feb), aug: cell(row, at.aug),
          total: cell(row, at.total), net: cell(row, at.net),
        };
      }
      // The first row that is not a year ends the table.
      if (rows.length) break;
      continue;
    }
    // A year nobody has typed anything into yet. Its formulas still compute
    // (to 0 and -100%), so "has a value" has to mean one of the typed columns.
    const typed = [at.monthly, at.feb, at.aug].map((i) => cell(row, i));
    if (!typed.some((v) => v !== null && v !== 0)) continue;
    // Likewise these three, which are multiples of a 月薪 that may still be
    // blank while the February bonus is already in.
    const fromMonthly = (i) => (typed[0] ? cell(row, i) : null);
    rows.push({
      year: y,
      ...grade(at.rating >= 0 ? row[at.rating] : null),
      monthly: cell(row, at.monthly),
      overtime: fromMonthly(at.overtime),
      overtimeLong: fromMonthly(at.overtimeLong),
      yearEnd: fromMonthly(at.yearEnd),
      feb: cell(row, at.feb),
      aug: cell(row, at.aug),
      total: cell(row, at.total),
      tax: cell(row, at.tax),
      net: cell(row, at.net),
      note: at.note >= 0 ? str(row[at.note]) : "",
    });
  }
  rows.sort((a, b) => a.year - b.year);

  // The rating scale, a small table of its own further down.
  /** @type {Salary['grades']} */
  const grades = [];
  const scale = grid.findIndex((row, i) => i >= r && colOf(row, "考績分級") === 0);
  if (scale >= 0) {
    const iLabel = colOf(grid[scale], "評價");
    const iShare = colOf(grid[scale], "比例");
    for (let i = scale + 1; i < grid.length && str(grid[i][0]); i++) {
      grades.push({
        grade: str(grid[i][0]),
        label: iLabel >= 0 ? str(grid[i][iLabel]) : "",
        share: cell(grid[i], iShare),
      });
    }
  }
  return { rows, grades, totals };
}

/**
 * Parse the `budget` sheet: monthly income, fixed spending, and what is left.
 *
 * The sheet is a stack of blocks, each a merged title row, a header row that
 * starts with 項目, then items until a blank row. Only the blocks about the
 * monthly balance are read; the loan estimate further down is not.
 *
 * @param {Grid} grid
 * @param {string[]} warnings
 * @returns {Budget|null}
 */
export function parseBudget(grid, warnings) {
  /** The rows of the block whose title starts with `title`, and its header. */
  const block = (title) => {
    const t = grid.findIndex((row, i) => str(row[0]).startsWith(title)
      && str(grid[i + 1]?.[0]) === "項目");
    if (t < 0) return null;
    const head = grid[t + 1].map(str);
    const rows = [];
    for (let i = t + 2; i < grid.length && !isBlankRow(grid[i]); i++) rows.push(grid[i]);
    return { head, rows };
  };

  const incomeBlock = block("收入");
  const spendBlock = block("固定支出");
  if (!incomeBlock || !spendBlock) {
    warnings.push("budget：找不到「收入」或「固定支出」區塊，整張跳過");
    return null;
  }

  const iPeriod = colOf(incomeBlock.head, "週期");
  const income = incomeBlock.rows.flatMap((row) => {
    const amount = num(row[1]);
    return amount === null ? [] : [{
      item: str(row[0]), amount,
      yearly: iPeriod >= 0 && str(row[iPeriod]) === "年",
    }];
  });

  const iCategory = colOf(spendBlock.head, "分類");
  const iNote = colOf(spendBlock.head, "備註");
  /** @type {Budget['spending']} */
  const spending = [];
  let subtotal = null;
  for (const row of spendBlock.rows) {
    const item = str(row[0]);
    const amount = num(row[1]);
    if (item === "小計") { subtotal = amount; break; }
    if (!item || amount === null) continue;
    spending.push({
      item, amount,
      category: (iCategory >= 0 ? str(row[iCategory]) : "") || "其他",
      note: iNote >= 0 ? str(row[iNote]) : "",
    });
  }

  const surplusRow = block("結餘分析")?.rows.find((row) => str(row[0]).startsWith("月結餘"));
  return { income, spending, subtotal, surplus: surplusRow ? num(surplusRow[1]) : null };
}
