/**
 * "JARVIS can build" S2 (Build 256): real Word, Excel and PowerPoint files from established libraries (docx, exceljs,
 * pptxgenjs), never by clicking through the apps (reviewer 2026-12-03). Every file is read back from disk after it is
 * written and checked against what was asked for: Word text and headings, Excel values and formula results (Pandesh
 * recomputes each formula itself), PowerPoint slide count and titles. What could not be checked is said.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { fileFormula, markDynamicFormulas, type FileFormula } from './excelFormulaFile';

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

export interface DocBlock { type: 'heading' | 'paragraph' | 'bullets' | 'numbered' | 'table'; text?: string; level?: number; items?: string[]; rows?: string[][] }
export type CellInput = string | number | boolean | null | { formula: string };
export interface SheetInput { name: string; rows: CellInput[][]; columnWidths?: number[] }
export interface SlideInput { title: string; bullets?: string[]; notes?: string }

export interface OfficeReport { file: string; kind: OfficeKind; bytes: number; verified: boolean; facts: string[]; problems: string[]; /** Excel: formula cells Pandesh could not evaluate itself. */ unchecked?: string[]; /** Excel: cells with a function or name Pandesh does not know. */ unknown?: string[] }

const MAX_BLOCKS = 400;
const MAX_ROWS = 5_000;
const MAX_SLIDES = 60;

// ---------------------------------------------------------------- formulas

/** "B12" → [row 12, col 2] (1-based). */
export function cellRef(ref: string): [number, number] | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]), col];
}

export function colName(col: number): string {
  let s = '';
  for (let c = col; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
}

const FUNCS: Record<string, (xs: number[]) => number> = {
  SUM: (xs) => xs.reduce((a, b) => a + b, 0),
  AVERAGE: (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN),
  MIN: (xs) => (xs.length ? Math.min(...xs) : 0),
  MAX: (xs) => (xs.length ? Math.max(...xs) : 0),
  COUNT: (xs) => xs.length,
  PRODUCT: (xs) => xs.reduce((a, b) => a * b, 1),
};

/**
 * Why a formula cannot be what was meant (null when it is well-formed as far as brackets, quotes and its last character go).
 * Mission run 2026-12-13: "SUM(D2:D4" was saved, Excel showed no total, and the file was reported verified.
 */
export function formulaSyntaxProblem(formula: string): string | null {
  const src = String(formula ?? '').replace(/^=/, '').trim();
  if (!src) return 'is empty';
  let depth = 0; let quote = false;
  for (const ch of src) {
    if (ch === '"') quote = !quote;
    else if (!quote && ch === '(') depth += 1;
    else if (!quote && ch === ')') { depth -= 1; if (depth < 0) return 'has a ")" with no "(" before it'; }
  }
  if (quote) return 'has an unclosed quote';
  if (depth !== 0) return `is missing ${depth} closing bracket(s)`;
  if (/[+\-*/^&,(=<>]\s*$/.test(src)) return 'ends with an operator';
  if (/[^\x20-\x7E\u00C0-\u024F]/.test(src.replace(/"[^"]*"/g, ''))) return 'contains characters a formula cannot hold';
  return null;
}

/**
 * Formulas that break the pattern of their column, as Excel's "inconsistent formula" warning does: in a run of at least three
 * formulas of the same shape in one column, one whose references point at other rows or columns than the rest (mission run
 * 2026-12-13: D2 =B2*C2, D3 =B3*C4, D4 =B4*C4, and the total came out wrong). Returns one problem per such cell.
 */
export function inconsistentFormulas(cells: Array<{ row: number; col: number; formula: string; addr?: string }>): string[] {
  const refRe = /(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\w(])/gi;
  const shape = (f: string) => f.replace(/^=/, '').replace(refRe, '#').replace(/\s+/g, '').toUpperCase();
  const relative = (f: string, row: number, col: number) => f.replace(/^=/, '').replace(/\s+/g, '').toUpperCase().replace(refRe, (_m, d1: string, c: string, d2: string, r: string) => {
    const cc = (cellRef(`${c}${r}`) ?? [0, 0])[1];
    return `R${d2 ? `${r}` : Number(r) - row}C${d1 ? `${cc}` : cc - col}`;
  });
  const problems: string[] = [];
  const byCol = new Map<number, typeof cells>();
  for (const c of cells) { if (!/[A-Z]{1,3}\d/i.test(c.formula)) continue; byCol.set(c.col, [...(byCol.get(c.col) ?? []), c]); }
  for (const list of byCol.values()) {
    const groups = new Map<string, typeof cells>();
    for (const c of list) groups.set(shape(c.formula), [...(groups.get(shape(c.formula)) ?? []), c]);
    for (const group of groups.values()) {
      if (group.length < 3) continue;
      const counts = new Map<string, number>();
      for (const c of group) { const k = relative(c.formula, c.row, c.col); counts.set(k, (counts.get(k) ?? 0) + 1); }
      const [common, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      if (n === group.length) continue;
      // No two follow the same pattern (package mission run 2026-12-13: D2 =B2*C2, D3 =B3*C4, D4 =B4*C3): the run as a whole is wrong.
      if (n < 2) { problems.push(`${group.map((c) => `${c.addr ?? `${colName(c.col)}${c.row}`} =${c.formula.replace(/^=/, '')}`).join(', ')} do not follow one pattern: each points at different rows or columns`); continue; }
      const example = group.find((c) => relative(c.formula, c.row, c.col) === common)!;
      for (const c of group) if (relative(c.formula, c.row, c.col) !== common) problems.push(`${c.addr ?? `${colName(c.col)}${c.row}`} =${c.formula.replace(/^=/, '')} breaks the pattern of its column (like ${example.addr ?? `${colName(example.col)}${example.row}`} =${example.formula.replace(/^=/, '')}): it points at another row or column`);
    }
  }
  return problems;
}

/**
 * Evaluates a formula over one sheet: numbers, cell refs, ranges, + - * / ^, parentheses, SUM/AVERAGE/MIN/MAX/COUNT/
 * PRODUCT and ROUND(x, n). Anything else returns null (Excel computes it on open; Pandesh says it is unchecked).
 * `value` throws for a cell whose content is not known here: the formula that needs it is then not known either.
 */
export function evaluateFormula(formula: string, value: (row: number, col: number, inRange?: boolean) => number | null): number | null {
  const src = formula.replace(/^=/, '').trim();
  let i = 0;
  const peek = () => src[i];
  const skip = () => { while (src[i] === ' ') i += 1; };
  const fail = (): never => { throw new Error('unsupported'); };
  const rangeValues = (a: string, b: string): number[] => {
    const p = cellRef(a); const q = cellRef(b);
    if (!p || !q) fail();
    const out: number[] = [];
    for (let r = Math.min(p![0], q![0]); r <= Math.max(p![0], q![0]); r += 1) for (let c = Math.min(p![1], q![1]); c <= Math.max(p![1], q![1]); c += 1) { const v = value(r, c, true); if (v !== null) out.push(v); }
    return out;
  };
  const args = (): number[] => {
    const out: number[] = [];
    skip();
    if (peek() === ')') { i += 1; return out; }
    for (;;) {
      skip();
      const m = /^(\$?[A-Z]{1,3}\$?\d{1,7}):(\$?[A-Z]{1,3}\$?\d{1,7})/i.exec(src.slice(i));
      if (m) { out.push(...rangeValues(m[1], m[2])); i += m[0].length; } else out.push(expr());
      skip();
      if (peek() === ',') { i += 1; continue; }
      if (peek() === ')') { i += 1; return out; }
      fail();
    }
  };
  const atom = (): number => {
    skip();
    if (peek() === '(') { i += 1; const v = expr(); skip(); if (peek() !== ')') fail(); i += 1; return v; }
    if (peek() === '-') { i += 1; return -atom(); }
    if (peek() === '+') { i += 1; return atom(); }
    const num = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) { i += num[0].length; return Number(num[0]); }
    const fn = /^([A-Z]+)\s*\(/i.exec(src.slice(i));
    if (fn) {
      i += fn[0].length;
      const name = fn[1].toUpperCase();
      const xs = args();
      if (name === 'ROUND') { if (xs.length !== 2) fail(); const k = 10 ** xs[1]; const scaled = xs[0] * k; return (scaled < 0 ? -Math.round(-scaled) : Math.round(scaled)) / k; } // Excel rounds halves away from zero; Math.round rounds toward +∞.
      if (!FUNCS[name]) fail();
      return FUNCS[name](xs);
    }
    const ref = /^\$?[A-Z]{1,3}\$?\d{1,7}/i.exec(src.slice(i));
    if (ref) { i += ref[0].length; const rc = cellRef(ref[0])!; const v = value(rc[0], rc[1]); return v ?? 0; }
    return fail();
  };
  const power = (): number => { let v = atom(); skip(); while (peek() === '^') { i += 1; v = v ** atom(); skip(); } return v; };
  const term = (): number => { let v = power(); skip(); while (peek() === '*' || peek() === '/') { const op = src[i]; i += 1; const r = power(); v = op === '*' ? v * r : v / r; skip(); } return v; };
  const expr = (): number => { let v = term(); skip(); while (peek() === '+' || peek() === '-') { const op = src[i]; i += 1; const r = term(); v = op === '+' ? v + r : v - r; skip(); } return v; };
  try {
    const v = expr();
    skip();
    return i === src.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Every formula's result on a sheet, computed in dependency order (repeated passes). null = not known here: a function or a
 * sheet Pandesh does not evaluate, a cycle, or a formula that depends on one of those (2026-12-22: such a cell counted as 0,
 * and a correct workbook with lookups was reported as wrong).
 */
export function computeSheet(rows: CellInput[][]): Map<string, number | null> {
  const results = new Map<string, number | null>();
  const unknown = (): never => { throw new Error('not known here'); };
  const value = (r: number, c: number, inRange = false): number | null => {
    const cell = rows[r - 1]?.[c - 1];
    if (typeof cell === 'number') return cell;
    if (typeof cell === 'string' && /^-?\d+(?:\.\d+)?$/.test(cell.trim())) return Number(cell);
    if (cell && typeof cell === 'object') return results.get(`${r}:${c}`) ?? unknown();
    // Excel skips text and TRUE/FALSE in a range; in arithmetic text is an error and TRUE is 1, which is Excel's to say.
    if (!inRange && (typeof cell === 'boolean' || (typeof cell === 'string' && cell !== ''))) return unknown();
    return null;
  };
  const formulas: Array<[number, number, string]> = [];
  rows.forEach((row, r) => row.forEach((cell, c) => { if (cell && typeof cell === 'object' && typeof cell.formula === 'string') formulas.push([r + 1, c + 1, cell.formula]); }));
  for (let pass = 0; pass < 50; pass += 1) {
    let changed = false;
    for (const [r, c, f] of formulas) {
      const v = evaluateFormula(f, value);
      if (results.get(`${r}:${c}`) !== v) { results.set(`${r}:${c}`, v); changed = true; }
    }
    if (!changed) break;
  }
  return results;
}

// ---------------------------------------------------------------- writers + read-back

function textOf(xml: string): string[] {
  return [...xml.matchAll(/<(?:a|w):t(?:\s[^>]*)?>([^<]*)<\/(?:a|w):t>/g)].map((m) => m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Whether the title stands at the top of the page. Not when the first line says the same, and not over a letter: it begins with who writes to whom
 * (a cancellation had "Cancellation of membership" twice above the sender, 27 Dec 2026). The file still carries it as its title.
 */
export function printsTitle(title: string | undefined, blocks: readonly DocBlock[]): boolean {
  if (!title) return false;
  const first = blocks.find((b) => String(b?.text ?? '').trim()); if (first && norm(String(first.text)) === norm(title)) return false;
  return !blocks.slice(0, 20).some((b) => b?.type === 'paragraph' && GREETING.test(String(b.text ?? '')));
}
const GREETING = /(?:^|\n)\s*(?:sehr geehrte\w*|liebe[rs]?\s|guten tag|dear\s|to whom it may concern)/i;

export async function writeDocx(file: string, title: string | undefined, blocks: DocBlock[]): Promise<OfficeReport> {
  const docx = await import('docx');
  const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, WidthType, TextRun } = docx;
  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  if (title && printsTitle(title, blocks)) children.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE }));
  for (const b of blocks.slice(0, MAX_BLOCKS)) {
    if (b.type === 'heading') children.push(new Paragraph({ text: String(b.text ?? ''), heading: headings[Math.min(Math.max(Number(b.level) || 1, 1), 3) - 1] }));
    else if (b.type === 'paragraph') children.push(new Paragraph({ children: [new TextRun(String(b.text ?? ''))] }));
    else if (b.type === 'bullets' || b.type === 'numbered') for (const item of b.items ?? []) children.push(new Paragraph(b.type === 'bullets' ? { text: String(item), bullet: { level: 0 } } : { text: String(item), numbering: { reference: 'kdk-numbers', level: 0 } }));
    else if (b.type === 'table' && b.rows?.length) {
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: b.rows.slice(0, 500).map((row, ri) => new TableRow({ children: row.map((c) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: String(c ?? ''), bold: ri === 0 })] })] })) })) }));
      children.push(new Paragraph(''));
    }
  }
  const doc = new Document({
    ...(title ? { title } : {}),
    numbering: { config: [{ reference: 'kdk-numbers', levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: 'left' }] }] },
    sections: [{ children }],
  });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
  // Read back from disk: every heading, paragraph, list item and table cell must be in the saved document's text.
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const body = await zip.file('word/document.xml')?.async('string');
  const problems: string[] = [];
  if (!body) return { file, kind: 'docx', bytes: fs.statSync(file).size, verified: false, facts: [], problems: ['the saved file has no document body'] };
  const saved = norm(textOf(body).join(' '));
  const expected = [printsTitle(title, blocks) ? title! : '', ...blocks.flatMap((b) => [b.text ?? '', ...(b.items ?? []), ...(b.rows ?? []).flat()])].map(String).filter((s) => s.trim());
  const missing = expected.filter((t) => !saved.includes(norm(t)));
  if (missing.length) problems.push(`${missing.length} text item(s) are not in the saved file, e.g. "${missing[0].slice(0, 80)}"`);
  const tables = (body.match(/<w:tbl>/g) ?? []).length;
  const wantTables = blocks.filter((b) => b.type === 'table' && b.rows?.length).length;
  if (tables !== wantTables) problems.push(`${tables} table(s) saved, ${wantTables} asked for`);
  const headingCount = blocks.filter((b) => b.type === 'heading').length;
  return { file, kind: 'docx', bytes: fs.statSync(file).size, verified: problems.length === 0, problems, facts: [`${expected.length} text items read back`, `${headingCount} heading(s)`, `${tables} table(s)`] };
}

export const uncheckedFact = (cells: string[]): string => `not checked (Excel computes these when the file opens): ${cells.slice(0, 6).join(', ')}${cells.length > 6 ? ` and ${cells.length - 6} more` : ''}`;

/** title: the workbook's title property. It is not a cell: a heading on a sheet is a row of that sheet. */
export async function writeXlsx(file: string, sheets: SheetInput[], title?: string): Promise<OfficeReport> {
  const ExcelJS = (await import('exceljs')).default ?? (await import('exceljs'));
  const wb = new (ExcelJS as unknown as { Workbook: new () => any }).Workbook();
  const expected = new Map<string, Map<string, number | null>>();
  const refused: string[] = []; const unknown: string[] = []; let marks = 0;
  for (const s of sheets) {
    const ws = wb.addWorksheet(String(s.name || 'Sheet').slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
    const rows = s.rows.slice(0, MAX_ROWS);
    const results = computeSheet(rows);
    const stored = new Map<string, FileFormula>();
    rows.forEach((row, r) => row.forEach((cell, c) => {
      if (!cell || typeof cell !== 'object') return;
      const f = fileFormula(cell.formula); const addr = `${ws.name}!${colName(c + 1)}${r + 1}`;
      if ('problem' in f) { refused.push(`${addr} =${cell.formula.replace(/^=/, '')} ${f.problem}`); return; }
      stored.set(`${r + 1}:${c + 1}`, f);
      if (f.unknown.length) unknown.push(`${addr} uses ${f.unknown.join(', ')}`);
    }));
    // A formula that can fill the cells next to it changes what other formulas here find there: then only Excel can say.
    if ([...stored.values()].some((f) => f.several)) for (const k of results.keys()) results.set(k, null);
    expected.set(ws.name, results);
    rows.forEach((row, r) => row.forEach((cell, c) => {
      const target = ws.getCell(r + 1, c + 1);
      if (cell && typeof cell === 'object') {
        const result = results.get(`${r + 1}:${c + 1}`);
        // The computed result is stored with the formula, so the file shows the right number even before Excel recalculates.
        const f = stored.get(`${r + 1}:${c + 1}`);
        const known = result !== null && result !== undefined;
        if (f?.dynamic && !known) marks += 1;
        target.value = { formula: f?.text ?? cell.formula.replace(/^=/, ''), ...(f?.dynamic && !known ? { shareType: 'array', ref: `${colName(c + 1)}${r + 1}` } : {}), ...(known ? { result } : {}) };
      } else target.value = cell as string | number | boolean | null;
      if (r === 0 && typeof cell === 'string') target.font = { bold: true };
    }));
    // Wide enough for what stands in it: "Holiday flat (nig" is not a table one can share. A lone line (a title) runs over the empty cells beside it.
    const width = new Map<number, number>();
    rows.forEach((row, r) => { if (row.filter((c) => c !== null && c !== '').length < 2) return; row.forEach((cell, c) => { const text = typeof cell === 'string' ? cell : cell && typeof cell === 'object' ? String(Math.round((results.get(`${r + 1}:${c + 1}`) ?? 0) * 100) / 100) : String(cell ?? ''); width.set(c, Math.max(width.get(c) ?? 0, Math.min(60, text.length * (r === 0 ? 1.15 : 1.05) + 2))); }); });
    width.forEach((w, c) => { if (w > 9) ws.getColumn(c + 1).width = Math.ceil(w); });
    (s.columnWidths ?? []).forEach((w, c) => { if (Number(w) > 0) ws.getColumn(c + 1).width = Math.min(Number(w), 100); });
  }
  // A formula that breaks its column's pattern is refused before anything is written.
  const pattern = sheets.flatMap((s) => inconsistentFormulas(s.rows.slice(0, MAX_ROWS).flatMap((row, r) => row.map((cell, c) => (cell && typeof cell === 'object' ? { row: r + 1, col: c + 1, formula: cell.formula, addr: `${String(s.name || 'Sheet')}!${colName(c + 1)}${r + 1}` } : null)).filter((x): x is { row: number; col: number; formula: string; addr: string } => x !== null))));
  if (pattern.length) return { file, kind: 'xlsx', bytes: 0, verified: false, problems: pattern.map((p) => `NOT SAVED (nothing was written): ${p}`), facts: [] };
  if (refused.length) return { file, kind: 'xlsx', bytes: 0, verified: false, problems: refused.slice(0, 12).map((p) => `NOT SAVED (nothing was written): ${p}`), facts: [] };
  wb.calcProperties = { fullCalcOnLoad: true };
  if (title) wb.title = title;
  if (marks) {
    const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer() as ArrayBuffer);
    await markDynamicFormulas(zip);
    fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  } else await wb.xlsx.writeFile(file);
  // Read back from disk with a fresh workbook: every value and formula is where it was put, and each formula's stored
  // result equals Pandesh's own computation.
  const back = new (ExcelJS as unknown as { Workbook: new () => any }).Workbook();
  await back.xlsx.readFile(file);
  const problems: string[] = [];
  const facts: string[] = [];
  let formulas = 0; let checked = 0; const unchecked: string[] = [];
  for (const s of sheets) {
    const name = String(s.name || 'Sheet').slice(0, 31).replace(/[\\/?*[\]:]/g, ' ');
    const ws = back.getWorksheet(name);
    if (!ws) { problems.push(`sheet "${name}" is missing`); continue; }
    const results = expected.get(name)!;
    s.rows.slice(0, MAX_ROWS).forEach((row, r) => row.forEach((cell, c) => {
      const got = ws.getCell(r + 1, c + 1).value as unknown;
      const addr = `${name}!${colName(c + 1)}${r + 1}`;
      if (cell && typeof cell === 'object') {
        formulas += 1;
        const g = got as { formula?: string; result?: unknown } | null;
        if (!g || typeof g !== 'object' || !g.formula) { problems.push(`${addr} lost its formula`); return; }
        const want = results.get(`${r + 1}:${c + 1}`);
        if (want === null || want === undefined) { unchecked.push(addr); return; }
        if (typeof g.result !== 'number' || Math.abs(g.result - want) > 1e-9 * Math.max(1, Math.abs(want))) problems.push(`${addr} = ${String(g.result)}, expected ${want}`);
        else { checked += 1; if (facts.length < 8) facts.push(`${addr} =${cell.formula.replace(/^=/, '')} → ${Number(want.toFixed(6))}`); }
      } else if (cell !== null && cell !== undefined && cell !== '' && String(got ?? '') !== String(cell)) problems.push(`${addr} is "${String(got ?? '')}", expected "${String(cell)}"`);
    }));
  }
  facts.unshift(`${sheets.length} sheet(s), ${formulas} formula(s), ${checked} formula result(s) recomputed by Pandesh and matching`);
  if (title && back.title !== title) problems.push(`the title property is "${String(back.title ?? '')}", expected "${title}"`);
  // Said as something finished: "not on a sheet" made a model write a good workbook again with the title in A1, every row lower (2026-12-22).
  else if (title) facts.push(`the title "${title}" is saved with the file; that is complete, and the cells stay as they are`);
  if (unchecked.length) facts.push(uncheckedFact(unchecked));
  return { file, kind: 'xlsx', bytes: fs.statSync(file).size, verified: problems.length === 0, problems: problems.slice(0, 12), facts, ...(unchecked.length ? { unchecked } : {}), ...(unknown.length ? { unknown } : {}) };
}

export async function writePptx(file: string, title: string | undefined, slides: SlideInput[]): Promise<OfficeReport> {
  const mod = await import('pptxgenjs');
  const PptxGenJS = (mod as unknown as { default: new () => any }).default ?? (mod as unknown as new () => any);
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  if (title) pres.title = title;
  for (const s of slides.slice(0, MAX_SLIDES)) {
    const slide = pres.addSlide();
    slide.addText(String(s.title ?? ''), { x: 0.5, y: 0.35, w: 12.3, h: 1.0, fontSize: 30, bold: true, color: '1F2937' });
    if (s.bullets?.length) slide.addText(s.bullets.map((b) => ({ text: String(b), options: { bullet: true, breakLine: true } })), { x: 0.7, y: 1.6, w: 11.9, h: 5.2, fontSize: 20, color: '374151', valign: 'top' });
    if (s.notes) slide.addNotes(String(s.notes));
  }
  fs.writeFileSync(file, Buffer.from(await pres.write({ outputType: 'nodebuffer' }) as ArrayBuffer));
  // Read back from disk: one slide part per slide, each with its title and bullets in its text.
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const parts = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  const problems: string[] = [];
  const want = slides.slice(0, MAX_SLIDES);
  if (parts.length !== want.length) problems.push(`${parts.length} slide(s) saved, ${want.length} asked for`);
  for (let k = 0; k < Math.min(parts.length, want.length); k += 1) {
    const text = norm(textOf(await zip.file(parts[k])!.async('string')).join(' '));
    const missing = [want[k].title, ...(want[k].bullets ?? [])].filter((t) => t && !text.includes(norm(String(t))));
    if (missing.length) problems.push(`slide ${k + 1} is missing "${String(missing[0]).slice(0, 60)}"`);
  }
  return { file, kind: 'pptx', bytes: fs.statSync(file).size, verified: problems.length === 0, problems, facts: [`${parts.length} slide(s) read back`, `titles: ${want.slice(0, 5).map((s) => `"${s.title}"`).join(', ')}${want.length > 5 ? ' …' : ''}`] };
}

export function formatOfficeReport(r: OfficeReport): string {
  return [
    r.bytes === 0 && !r.verified ? `NOT SAVED: ${r.file} was not written; fix the problem and call again` : `${r.verified ? 'Saved and verified' : 'Saved, but the check FAILED'}: ${r.file} (${r.bytes} bytes, read back from disk by Pandesh)`,
    ...r.facts.map((f) => `- ${f}`),
    ...r.problems.map((p) => `- PROBLEM: ${p}`),
  ].join('\n');
}

export function officeKindOf(file: string): OfficeKind | null {
  const ext = path.extname(file).toLowerCase().slice(1);
  return ext === 'docx' || ext === 'xlsx' || ext === 'pptx' ? ext : null;
}
