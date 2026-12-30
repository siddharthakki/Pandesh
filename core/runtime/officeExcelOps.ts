/**
 * Excel operations of office_app_edit: what a call may ask for, how a cell is handed to Excel, and what the reopened workbook
 * must show afterwards. The COM worker (officeCom.ts) carries them out; nothing here starts Excel.
 */
import { cellRef, colName, formulaSyntaxProblem, inconsistentFormulas } from './officeDocuments';
import type { ExcelCell, ExcelErrors, OfficeComResult, OfficeJob, OfficeOp } from './officeCom';

/** Operations in one call. A table is ONE operation (rows), so this only bounds single cells. */
const MAX_EXCEL_OPS = 400;
const MAX_CELLS = 20_000;
const MAX_COLUMNS = 200;
export const EXCEL_OPS_TEXT = 'set_cell, set_range, append_rows, fill_down, number_format, add_sheet, rename_sheet and totals_row';

// ---------------------------------------------------------------- cells

type Plain = string | number | boolean | null;
/** send: what is assigned to the cell (as if typed). want: what it must show then. */
interface CellPlan { send: Plain; want: { formula: string } | { value: Plain }; /** The date as it was written. */ date?: string }

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
/** "2026-03-12" as the day number Excel stores, or null when it is no such date. */
export function excelDay(text: string): number | null {
  const m = ISO_DATE.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0));
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d || h > 23 || mi > 59 || s > 59 || y < 1901) return null;
  return (at.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;
}
// What Excel would turn into a date, a number or a formula when it is typed: "0049 170", "1-2", "3/4", "+49", "May 5", "@x".
const EXCEL_WOULD_CHANGE = /^(?:[\d+\-@.('=]|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mär|mai|okt|dez)[a-zä]*\.?[ \-/]*\d)/i;

/** One cell as a model sends it (text, number, "=A1*2", {formula}, {value}), or why it cannot be one. */
export function planCell(raw: unknown): CellPlan | { problem: string } {
  let v = raw;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if (typeof o.formula === 'string' && o.formula.trim()) v = `=${o.formula.trim().replace(/^=\s*/, '')}`;
    else if ('value' in o) v = o.value;
    else if ('text' in o) v = o.text;
  }
  if (v === null || v === undefined || v === '') return { send: null, want: { value: null } };
  if (typeof v === 'number') return Number.isFinite(v) ? { send: v, want: { value: v } } : { problem: 'is not a finite number' };
  if (typeof v === 'boolean') return { send: v, want: { value: v } };
  if (typeof v !== 'string') return { problem: 'is not text, a number or {"formula": "B2*C2"}' };
  if (/^=\s*\S/.test(v)) {
    const formula = v.replace(/^=\s*/, '').trim(); const bad = formulaSyntaxProblem(formula);
    return bad ? { problem: `=${formula} ${bad}` } : { send: `=${formula}`, want: { formula } };
  }
  const day = excelDay(v);
  if (day !== null) return { send: day, want: { value: day }, date: v.trim() };
  if (/^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/.test(v.trim())) return { send: Number(v), want: { value: Number(v) } };
  return { send: EXCEL_WOULD_CHANGE.test(v) ? `'${v}` : v, want: { value: v } };
}

// ---------------------------------------------------------------- operations

type Row = unknown[] | Record<string, unknown>;
const isObjectRow = (r: unknown): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r);

/** The rows of an operation, however the model named them; a single row is one row. */
function rowsOf(op: OfficeOp): Row[] | null {
  const x = op as unknown as Record<string, unknown>;
  const raw = x.rows ?? x.values ?? x.data;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.every((r) => Array.isArray(r) || isObjectRow(r)) ? raw as Row[] : raw.every((r) => !Array.isArray(r) && !isObjectRow(r)) ? [raw] : null;
}
/** Column titles named by rows given as objects, in the order they first appear. */
const titlesOf = (rows: Row[]): string[] | null => (rows.every(isObjectRow) ? [...new Set(rows.flatMap((r) => Object.keys(r as object)))] : null);

interface BlockPlan { titles: string[] | null; cells: CellPlan[][] }
function planRows(op: OfficeOp): BlockPlan | { problem: string } {
  const rows = rowsOf(op);
  if (!rows) return { problem: 'needs "rows": a list of rows, each a list of cells (text, number or "=formula")' };
  const titles = titlesOf(rows);
  if (!titles && rows.some(isObjectRow)) return { problem: 'mixes rows given as lists and rows given by column title; use one of them' };
  const width = titles ? titles.length : Math.max(...rows.map((r) => (r as unknown[]).length));
  if (width === 0) return { problem: 'has only empty rows' };
  if (width > MAX_COLUMNS) return { problem: `has ${width} columns; at most ${MAX_COLUMNS}` };
  const cells: CellPlan[][] = [];
  for (const [r, row] of rows.entries()) {
    const line: CellPlan[] = [];
    for (let c = 0; c < width; c++) {
      const cell = planCell(titles ? (row as Record<string, unknown>)[titles[c]] : (row as unknown[])[c]);
      if ('problem' in cell) return { problem: `row ${r + 1}, ${titles ? `"${titles[c]}"` : `cell ${c + 1}`}: ${cell.problem}` };
      line.push(cell);
    }
    cells.push(line);
  }
  return { titles, cells };
}

const CELL = /^\$?[A-Z]{1,3}\$?\d{1,7}$/i;
const RANGE = /^\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?$|^\$?[A-Z]{1,3}:\$?[A-Z]{1,3}$/i;
const sheetNameProblem = (name: unknown): string | null => {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n) return 'needs the name of the sheet';
  if (n.length > 31 || /[\\/?*[\]:]/.test(n) || /^'|'$/.test(n)) return `"${n.slice(0, 40)}" cannot be a sheet name (at most 31 characters, none of \\ / ? * [ ] :)`;
  return null;
};
const HAS_ROWS = (op: OfficeOp): boolean => op.op === 'set_range' || op.op === 'append_rows' || (op.op === 'add_sheet' && rowsOf(op) !== null);

/** The problem with a workbook's operations, before anything runs, or null. */
export function excelOpsProblem(ops: OfficeOp[]): string | null {
  if (ops.length > MAX_EXCEL_OPS) return `at most ${MAX_EXCEL_OPS} operations in one call; write a table as ONE set_range or append_rows with all its rows`;
  const formulas = new Map<string, Array<{ row: number; col: number; formula: string; addr: string }>>();
  const note = (sheet: string | undefined, row: number, col: number, formula: string) => {
    const key = String(sheet ?? '').toLowerCase();
    formulas.set(key, [...(formulas.get(key) ?? []), { row, col, formula, addr: `${sheet ? `${sheet}!` : ''}${colName(col)}${row}` }]);
  };
  let count = 0;
  for (const [i, op] of ops.entries()) {
    const where = `operation ${i + 1} (${op?.op ?? '?'})`;
    if (op.op === 'set_cell') {
      if (!CELL.test(String(op.cell ?? ''))) return `${where} needs "cell" such as "D5"`;
      if (op.formula === undefined && op.value === undefined) return `${where} needs "value" or "formula"`;
      if (op.formula !== undefined) {
        const bad = formulaSyntaxProblem(String(op.formula));
        if (bad) return `${where}: the formula =${String(op.formula).replace(/^=/, '')} ${bad}`;
        const rc = cellRef(String(op.cell))!; note(op.sheet, rc[0], rc[1], String(op.formula));
      } else {
        // The value must be one a cell can hold, as every rows operation is checked; otherwise the worker dies on it after the card.
        const c = planCell(op.value);
        if ('problem' in c) return `${where}: the value ${c.problem}`;
      }
    } else if (HAS_ROWS(op)) {
      const top = op.op === 'set_range' ? cellRef(String(op.cell ?? '').split(':')[0]) : [1, 1];
      if (!top) return `${where} needs "cell": the top left cell, such as "A1"`;
      if (op.op === 'add_sheet') { const bad = sheetNameProblem(op.sheet); if (bad) return `${where}: ${bad}`; }
      const plan = planRows(op);
      if ('problem' in plan) return `${where} ${plan.problem}`;
      if (plan.titles && op.op !== 'append_rows') return `${where}: give each row as a list of cells (rows by column title are for append_rows)`;
      count += plan.cells.length * plan.cells[0].length;
      // Rows that are appended get their row numbers from the workbook, so their formulas are not placed here.
      if (op.op !== 'append_rows') plan.cells.forEach((row, r) => row.forEach((c, k) => { if ('formula' in c.want) note(op.sheet, top[0] + r, top[1] + k, c.want.formula); }));
    } else if (op.op === 'fill_down') {
      if (!CELL.test(String(op.cell ?? ''))) return `${where} needs "cell": the first cell to fill, such as "K2"`;
      if (op.formula !== undefined) { const bad = formulaSyntaxProblem(String(op.formula)); if (bad) return `${where}: the formula =${String(op.formula).replace(/^=/, '')} ${bad}`; }
      if (op.to_row !== undefined && !(Number.isInteger(Number(op.to_row)) && Number(op.to_row) >= cellRef(String(op.cell))![0])) return `${where}: "to_row" is the last row to fill`;
    } else if (op.op === 'number_format') {
      if (!RANGE.test(String(op.range ?? op.cell ?? ''))) return `${where} needs "range" such as "C2:D20" or "C:C"`;
      if (typeof op.format !== 'string' || !op.format.trim()) return `${where} needs "format" such as "#,##0.00", "0%" or "yyyy-mm-dd"`;
    } else if (op.op === 'add_sheet') {
      const bad = sheetNameProblem(op.sheet); if (bad) return `${where}: ${bad}`;
      if ((op as { rows?: unknown }).rows !== undefined) return `${where}: "rows" must be a list of rows, each a list of cells`;
    } else if (op.op === 'rename_sheet') {
      if (typeof op.sheet !== 'string' || !op.sheet.trim()) return `${where} needs "sheet": the sheet to rename`;
      const bad = sheetNameProblem(op.to); if (bad) return `${where}: "to": ${bad}`;
    } else if (op.op !== 'totals_row') return `${where}: Excel supports ${EXCEL_OPS_TEXT}`;
  }
  if (count > MAX_CELLS) return `these operations write ${count} cells; at most ${MAX_CELLS} in one call`;
  const pattern = [...formulas.values()].flatMap((list) => inconsistentFormulas(list));
  return pattern.length ? pattern.slice(0, 6).join('; ') : null;
}

/** The operations as the worker takes them: every cell ready to assign, dates as day numbers. */
export function excelOpsForWorker(ops: OfficeOp[]): Array<Record<string, unknown>> {
  return ops.map((op, i) => {
    const base: Record<string, unknown> = { op: op.op, i, ...(op.sheet ? { sheet: String(op.sheet).trim() } : {}) };
    if (op.op === 'set_cell') {
      const cell = String(op.cell).replace(/\$/g, '').toUpperCase();
      if (op.formula !== undefined) return { ...base, cell, formula: `=${String(op.formula).replace(/^=\s*/, '')}` };
      const c = planCell(op.value);
      return 'problem' in c ? { ...base, cell, value: op.value } : { ...base, cell, value: c.send, ...(c.date ? { date: true } : {}) };
    }
    if (HAS_ROWS(op)) {
      const plan = planRows(op);
      if ('problem' in plan) return base;
      const dates = plan.cells.flatMap((row, r) => row.flatMap((c, k) => (c.date ? [[r, k]] : [])));
      return { ...base, ...(op.op === 'set_range' ? { cell: String(op.cell).split(':')[0].replace(/\$/g, '').toUpperCase() } : {}), cells: plan.cells.map((row) => row.map((c) => c.send)), ...(plan.titles ? { titles: plan.titles } : {}), dates };
    }
    if (op.op === 'fill_down') return { ...base, cell: String(op.cell).replace(/\$/g, '').toUpperCase(), ...(op.formula !== undefined ? { formula: `=${String(op.formula).replace(/^=\s*/, '')}` } : {}), ...(op.to_row !== undefined ? { toRow: Number(op.to_row) } : {}) };
    if (op.op === 'number_format') return { ...base, range: String(op.range ?? op.cell).replace(/\$/g, '').toUpperCase(), format: op.format };
    if (op.op === 'rename_sheet') return { ...base, to: String(op.to).trim() };
    return { ...base, ...(op.label ? { label: op.label } : {}), ...(op.columns ? { columns: op.columns } : {}) };
  });
}

/** What the person reads on the approval card, one line per operation. */
export function excelOpLine(op: OfficeOp): string {
  const at = (cell: unknown) => `${op.sheet ? `${op.sheet}!` : ''}${String(cell ?? '').replace(/\$/g, '').toUpperCase()}`;
  const short = (v: unknown) => { const t = String(v ?? ''); return t.length > 80 ? `${t.slice(0, 80)}…` : t; };
  const plan = HAS_ROWS(op) ? planRows(op) : null;
  const size = plan && !('problem' in plan) ? `${plan.cells.length} row${plan.cells.length === 1 ? '' : 's'}` : 'rows';
  const first = plan && !('problem' in plan) ? ` (first: ${short(plan.cells[0].map((c) => ('formula' in c.want ? `=${c.want.formula}` : c.date ?? c.want.value ?? '')).join(' | '))})` : '';
  switch (op.op) {
    case 'set_cell': return `${at(op.cell)} = ${op.formula !== undefined ? `=${short(String(op.formula).replace(/^=/, ''))}` : op.value === null || op.value === '' ? '(empty)' : short(op.value)}`;
    case 'set_range': return `Write ${size} from ${at(String(op.cell ?? '').split(':')[0])}${first}`;
    case 'append_rows': return `Add ${size} at the end of ${op.sheet ?? 'the sheet'}${first}`;
    case 'fill_down': return `Fill ${at(op.cell)} down${op.to_row ? ` to row ${op.to_row}` : ' to the last row'}${op.formula ? ` with =${short(String(op.formula).replace(/^=/, ''))}` : ''}`;
    case 'number_format': return `Show ${at(op.range ?? op.cell)} as ${short(op.format)}`;
    case 'add_sheet': return `Add the sheet "${op.sheet}"${plan ? ` with ${size}${first}` : ''}`;
    case 'rename_sheet': return `Rename the sheet "${op.sheet}" to "${op.to}"`;
    case 'totals_row': return `Add a totals row under ${op.sheet ?? 'the first sheet'}`;
    default: return String(op.op);
  }
}

// ---------------------------------------------------------------- what the reopened workbook must show

// An Excel error comes out of COM as a number (#N/A = -2146826246): never a result.
const EXCEL_ERRORS: Record<number, string> = { 2000: '#NULL!', 2007: '#DIV/0!', 2015: '#VALUE!', 2023: '#REF!', 2029: '#NAME?', 2036: '#NUM!', 2042: '#N/A', 2043: '#GETTING_DATA', 2045: '#SPILL!', 2046: '#CONNECT!', 2047: '#BLOCKED!', 2048: '#UNKNOWN!', 2049: '#FIELD!', 2050: '#CALC!' };
/** The error a cell shows ("#N/A"), or null. */
export function excelErrorOf(value: unknown): string | null {
  const code = typeof value === 'number' ? value + 2146828288 : 0;
  return code >= 2000 && code < 2100 ? EXCEL_ERRORS[code] ?? 'an Excel error' : null;
}
/** The person asked for the error itself: the formula writes it out (NA(), #N/A). */
const asksForError = (formula: string) => /\bNA\(\)|#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(formula.replace(/"[^"]*"/g, ''));
/** Every cell of "F151:G152,J151" on its own; whole blocks stay one item once there are too many to name. */
function cellsOf(address: string): string[] {
  return address.split(',').filter(Boolean).flatMap((part) => {
    const [from, to = from] = part.replace(/\$/g, '').split(':'); const a = cellRef(from); const b = cellRef(to);
    if (!a || !b || (b[0] - a[0] + 1) * (b[1] - a[1] + 1) > 5000) return [part];
    const out: string[] = [];
    for (let r = a[0]; r <= b[0]; r++) for (let c = a[1]; c <= b[1]; c++) out.push(`${colName(c)}${r}`);
    return out;
  });
}
const someOf = (list: string[]) => `${list.slice(0, 8).join(', ')}${list.length > 8 ? ` and ${list.length - 8} more` : ''}`;
const bareFormula = (f: string) => String(f ?? '').replace(/^=/, '').replace(/\s+/g, '').toUpperCase();
// A column too narrow for its number shows only ####.
const shown = (c: { value: unknown; text: string }) => (/^#+$/.test(String(c.text)) ? String(c.value) : c.text);
const isBlank = (v: unknown) => v === null || v === undefined || v === '';
function sameValue(got: unknown, want: Plain): boolean {
  if (isBlank(got) && isBlank(want)) return true;
  if (typeof want === 'number') return typeof got === 'number' && Math.abs(got - want) <= 1e-9 * Math.max(1, Math.abs(want));
  return String(got ?? '') === String(want ?? '') || (typeof want === 'boolean' && String(got).toUpperCase() === String(want).toUpperCase());
}

/** What the reopened copy shows against what was asked: facts and problems. */
export function checkExcelResult(job: OfficeJob, r: OfficeComResult): { facts: string[]; problems: string[] } {
  const facts: string[] = []; const problems: string[] = [];
  const cells = r.after?.cells ?? []; const blocks = r.after?.blocks ?? [];
  if (job.recalc) {
    const bad = cells.filter((c) => excelErrorOf(c.value) && !asksForError(c.formula));
    const good = cells.filter((c) => !excelErrorOf(c.value) || asksForError(c.formula));
    // Errors are looked for in the whole workbook: only the first cells are read one by one.
    const more = (r.after?.errors ?? []).flatMap((e) => cellsOf(e.cells).map((c) => `${e.sheet}!${c}`)).filter((c) => !cells.some((x) => `${x.sheet}!${x.cell}` === c));
    problems.push(...bad.slice(0, 8).map((c) => `${c.sheet}!${c.cell} ${c.formula} shows the error ${excelErrorOf(c.value)}`), ...(bad.length > 8 ? [`${bad.length - 8} more of these cells show an error`] : []), ...(more.length ? [`these cells show an error too: ${someOf(more)}`] : []));
    if (good.length) facts.push(`calculated by Excel and read back: ${good.slice(0, 30).map((c) => `${c.sheet}!${c.cell} = ${shown(c)}${c.spill ? ` (fills ${c.spill}, row by row: ${(c.spillText ?? []).join(' | ')})` : ''}`).join('; ')}${good.length > 30 ? `; and ${good.length - 30} more` : ''}`);
    return { facts, problems };
  }
  // The last operation that wrote a cell decides what it must hold.
  const wanted = new Map<string, { plan: CellPlan['want']; got: ExcelCell; single: boolean }>();
  const key = (sheet: string, cell: string) => `${sheet}!${cell.replace(/\$/g, '').toUpperCase()}`;
  for (const [i, op] of job.operations.entries()) {
    if (op.op === 'set_cell') {
      const c = cells.find((x) => (x.i === undefined ? x.cell.toUpperCase() === String(op.cell).replace(/\$/g, '').toUpperCase() && (!op.sheet || x.sheet === op.sheet) : x.i === i));
      if (!c) { problems.push(`${op.cell} was not read back`); continue; }
      const plan = op.formula !== undefined ? { formula: String(op.formula) } : (() => { const p = planCell(op.value); return 'problem' in p ? { value: null } : p.want; })();
      wanted.set(key(c.sheet, c.cell), { plan, got: c, single: true });
    } else if (HAS_ROWS(op)) {
      const block = blocks.find((b) => b.i === i); const plan = planRows(op);
      if (!block || 'problem' in plan) { problems.push(`the rows of operation ${i + 1} (${op.op}) were not read back`); continue; }
      const top = cellRef(block.cell)!;
      plan.cells.forEach((row, y) => row.forEach((c, x) => {
        const col = block.columns ? block.columns[x] - top[1] : x; const at = y * block.cols + col;
        const got: ExcelCell = { sheet: block.sheet, cell: `${colName(top[1] + col)}${top[0] + y}`, kind: '', formula: String(block.formulas[at] ?? ''), value: block.values[at], text: String(block.values[at] ?? '') };
        // A cell left out of an added row keeps the formula its column has.
        if (op.op === 'append_rows' && c.send === null && got.formula.startsWith('=')) return;
        wanted.set(key(got.sheet, got.cell), { plan: c.want, got, single: false });
      }));
      // A small block is given with its results, so the answer can state them.
      const lines = block.rows > 15 ? [] : Array.from({ length: block.rows }, (_, y) => block.values.slice(y * block.cols, (y + 1) * block.cols).slice(0, 12).map((v, x) => excelErrorOf(v) ?? plan.cells[y]?.[block.columns ? block.columns.indexOf(top[1] + x) : x]?.date ?? (typeof v === 'number' ? String(Number(v.toPrecision(15))) : String(v ?? ''))).join(' | '));
      facts.push(`${op.op === 'append_rows' ? 'added' : 'wrote'} ${plan.cells.length} row(s): ${block.sheet}!${block.cell}:${colName(top[1] + block.cols - 1)}${top[0] + block.rows - 1}${lines.length ? `, which now show: ${lines.join(' ; ')}` : ''}`);
    }
  }
  const wrong: string[] = []; const named = new Set<string>();
  for (const [at, { plan, got, single }] of wanted) {
    named.add(at);
    if ('formula' in plan) {
      const error = excelErrorOf(got.value);
      if (bareFormula(got.formula) !== bareFormula(plan.formula)) wrong.push(`${at} holds ${got.formula}, not =${bareFormula(plan.formula)}`);
      else if (error && !asksForError(plan.formula)) wrong.push(`${at} ${got.formula} shows the error ${error}`);
      else if (single) facts.push(`${at} ${got.formula} = ${shown(got)}`);
    } else if (!sameValue(got.value, plan.value) && !(r.date1904 && typeof plan.value === 'number' && sameValue(got.value, plan.value - 1462))) wrong.push(`${at} shows "${String(got.text)}", not "${String(plan.value)}"`);
    else if (single) facts.push(`${at} = ${shown(got)}`);
  }
  problems.push(...wrong.slice(0, 12), ...(wrong.length > 12 ? [`${wrong.length - 12} more cell(s) are wrong`] : []));

  for (const f of r.after?.fills ?? []) {
    if (f.uniform) facts.push(`${f.sheet}!${f.range} all follow ${f.formula}`);
    else problems.push(`${f.sheet}!${f.range} does not hold one formula all the way down`);
  }
  for (const f of r.after?.formats ?? []) facts.push(`${f.sheet}!${f.range} is shown as ${f.format} (first cell: ${f.text})`);
  if (job.operations.some((o) => o.op === 'totals_row') && !cells.some((x) => x.independentSum !== undefined)) problems.push('the totals row has no SUM formula (no numeric column found)');
  for (const t of cells.filter((x) => x.independentSum !== undefined)) {
    const at = `${t.sheet}!${t.cell}`; named.add(key(t.sheet, t.cell));
    if (!/^=SUM\(/i.test(t.formula)) problems.push(`${at} holds ${t.formula}, not a SUM`);
    else if (excelErrorOf(t.value)) problems.push(`${at} ${t.formula} shows the error ${excelErrorOf(t.value)}: a cell it adds up holds one`);
    else if (typeof t.value !== 'number' || Math.abs(t.value - Number(t.independentSum)) > 1e-9 * Math.max(1, Math.abs(Number(t.independentSum)))) problems.push(`${at} ${t.formula} shows ${String(t.text)}, but the cells add up to ${t.independentSum}`);
    else facts.push(`${at} ${t.formula} = ${shown(t)} (Pandesh added the cells itself: ${t.independentSum})`);
  }
  for (const s of r.after?.sheets ?? []) {
    const op = job.operations[s.i];
    if (!op) continue;
    const name = String(op.op === 'rename_sheet' ? op.to : op.sheet).trim();
    if (s.present) facts.push(`the workbook has the sheet "${name}"`); else problems.push(`the saved workbook has no sheet "${name}"`);
  }

  // The rest of the workbook: a change can break a formula on another sheet. Errors that were there before are named, not
  // blamed; nor is a new formula in a row that already showed one (it reads the same bad value).
  const flat = (list: ExcelErrors[] | undefined) => (list ?? []).flatMap((e) => cellsOf(e.cells).map((c) => `${e.sheet}!${c}`));
  const was = new Set(flat(r.errorsBefore)); const now = new Set(flat(r.after?.errors));
  const badRows = new Set([...was].map((c) => c.replace(/![A-Z]+/, '!')));
  const inherited = [...now].filter((c) => !was.has(c) && !named.has(c) && badRows.has(c.replace(/![A-Z]+/, '!')));
  const fresh = [...now].filter((c) => !was.has(c) && !named.has(c) && !inherited.includes(c)); const old = [...now].filter((c) => was.has(c));
  const gone = [...was].filter((c) => !now.has(c));
  if (fresh.length) problems.push(`the change made ${fresh.length} other cell(s) show an error: ${someOf(fresh)}`);
  if (inherited.length) facts.push(`${inherited.length} new cell(s) show an error because their row already did: ${someOf(inherited)}`);
  if (old.length) facts.push(`${old.length} cell(s) showed an error before the change and still do: ${someOf(old)}`);
  if (gone.length) facts.push(`${gone.length} cell(s) that showed an error no longer do: ${someOf(gone)}`);
  const closed = (r.after?.errors ?? []).filter((e) => e.notSearched).map((e) => e.sheet);
  if (closed.length) facts.push(`not searched for errors (protected sheet): ${closed.join(', ')}`);

  // Results elsewhere that moved: "see every total move".
  const before = new Map((r.resultsBefore ?? []).map((x) => [`${x.sheet}!${x.cell}`, x]));
  const moved = (r.after?.results ?? []).flatMap((x) => { const b = before.get(`${x.sheet}!${x.cell}`); return b && b.text !== x.text ? [`${x.sheet}!${x.cell} ${shown(b)} → ${shown(x)}`] : []; });
  if (moved.length) facts.push(`results on other sheets that changed: ${moved.slice(0, 20).join('; ')}${moved.length > 20 ? `; and ${moved.length - 20} more` : ''}`);
  else if ((r.after?.results ?? []).length && job.operations.some((o) => o.op === 'append_rows')) facts.push('no result on another sheet changed: if a total there should count the new rows, its range must be extended');
  return { facts, problems };
}
