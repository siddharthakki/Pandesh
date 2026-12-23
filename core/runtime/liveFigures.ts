/**
 * Figures that a workbook should work out itself. A small model works out "7 nights at 118" and writes 826 into the cell: right today,
 * and wrong without a word as soon as a price changes ("the train price can still change", 2026-12-23). Pandesh only told it so, and it
 * took the model five more calls to put a part of it right. Where the sheet leaves no doubt, the formula goes in at once: the value is
 * the same to the cent, and Pandesh works every formula out again before the file counts as saved.
 *
 * No doubt means: every row of the block has the third number as the product of the same two columns, at least two rows of it with
 * factors other than 1; or a number stands under a column whose numbers, all of them, add up to it.
 */
import { colName, computeSheet, type CellInput } from './officeDocuments';

const NEAR = 0.005;
const same = (a: number, b: number): boolean => Math.abs(a - b) < NEAR;

export function withLiveFigures(rows: readonly (readonly CellInput[])[]): CellInput[][] {
  const out = rows.map((r) => [...r]);
  const width = Math.max(0, ...out.map((r) => r.length));
  if (out.length < 2 || out.length > 5_000 || width > 60) return out;
  const cell = (r: number, c: number): string => `${colName(c + 1)}${r + 1}`;
  const worked = computeSheet(out);
  const key = (r: number, c: number): string => `${r + 1}:${c + 1}`;
  const value = (r: number, c: number): number | null => { const v = out[r]?.[c]; return typeof v === 'number' ? v : v && typeof v === 'object' ? worked.get(key(r, c)) ?? null : null; };
  // "=7*118" is a number written as a sum: it reads no cell, so it follows nothing.
  const plain = (r: number, c: number): boolean => { const v = out[r]?.[c]; return typeof v === 'number' || Boolean(v && typeof v === 'object' && /^[\d\s.+\-*/()]+$/.test(v.formula) && value(r, c) !== null); };

  for (let t = 2; t < width; t++) {
    products: for (let a = 0; a < t - 1; a++) for (let b = a + 1; b < t; b++) {
      const block = out.map((_, r) => r).filter((r) => plain(r, t) && value(r, a) !== null && value(r, b) !== null);
      if (block.length < 2 || !block.every((r) => same(value(r, a)! * value(r, b)!, value(r, t)!))) continue;
      if (block.filter((r) => Math.abs(value(r, a)!) > 1 && Math.abs(value(r, b)!) > 1).length < 2) continue;
      for (const r of block) { worked.set(key(r, t), value(r, t)); out[r][t] = { formula: `${cell(r, a)}*${cell(r, b)}` }; }
      break products;
    }
  }
  for (let c = 0; c < width; c++) for (let r = 2; r < out.length; r++) {
    if (!plain(r, c) || value(r, c) === 0) continue;
    let end = r - 1;
    if (value(end, c) === null && (out[end]?.[c] ?? '') === '') end -= 1; // one empty row between the list and its total
    let from = end; while (from >= 0 && value(from, c) !== null) from -= 1;
    if (end - from < 2) continue;
    let sum = 0; for (let i = from + 1; i <= end; i++) sum += value(i, c)!;
    if (!same(sum, value(r, c)!)) continue;
    if (end - from === 2 && Math.abs(sum) < 20) continue; // 3, 4 and 7 may simply be three numbers
    worked.set(key(r, c), value(r, c)); out[r][c] = { formula: `SUM(${cell(from + 1, c)}:${cell(end, c)})` };
  }
  return out;
}

/**
 * "=118*7" in one row after the other: the sheet works, and nobody can change a price in it, because there is no cell with a price.
 * Why such a sheet is not made yet, in words the model can act on; null when it is fine. One such cell alone may be meant that way.
 */
export function bakedInNumbers(rows: readonly (readonly CellInput[])[]): string | null {
  const cells = rows.flatMap((r, y) => r.flatMap((v, x) => (v && typeof v === 'object' && /^[\d\s.+\-*/()]+$/.test(v.formula) && /\d\s*\)*\s*[*/]\s*\(*\s*\d/.test(v.formula) ? [{ at: `${colName(x + 1)}${y + 1}`, formula: v.formula }] : [])));
  if (cells.length < 2) return null;
  return `${cells.slice(0, 6).map((c) => c.at).join(', ')} have their numbers inside the formula (=${cells[0].formula}), so no price or amount can be changed in the sheet. Give every number a cell of its own and let the formula read the cells, for example ["Flat", 7, 118, "=B2*C2"]`;
}

/** For the model: which cells follow a change, whoever put the formulas in. Null without formulas. */
export function liveFiguresNote(sheets: readonly { name?: string; rows: readonly (readonly CellInput[])[] }[]): string | null {
  const cells = sheets.flatMap((s) => s.rows.flatMap((r, y) => r.flatMap((v, x) => (v && typeof v === 'object' ? [`${sheets.length > 1 && s.name ? `${s.name}!` : ''}${colName(x + 1)}${y + 1} (=${v.formula.slice(0, 40)})`] : []))));
  return cells.length ? `worked out by formulas, so they follow when a figure is changed: ${cells.slice(0, 10).join(', ')}${cells.length > 10 ? ` and ${cells.length - 10} more` : ''}. A figure you worked out yourself and wrote as a number or inside a text does not follow` : null;
}
