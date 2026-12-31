/**
 * "If you change the train price, the total updates automatically" stands only when it is so: one figure is changed in a copy (in memory; the file
 * is never touched) and the total has to change with it. 2026-12-23: every line total was a fixed number, only the last sum was a formula, and the
 * person was told that the sheet recalculates.
 */
import { colName as columnName, computeSheet, type CellInput } from './officeDocuments';

export interface SheetRows { name: string; rows: CellInput[][] }

/** The sheets of a saved workbook, with formulas as formulas. */
export async function readSheets(file: string): Promise<SheetRows[]> {
  const { default: ExcelJS } = await import('exceljs') as unknown as { default: typeof import('exceljs') };
  const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file);
  return book.worksheets.map((ws) => {
    const rows: CellInput[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, r) => {
      const out: CellInput[] = [];
      row.eachCell({ includeEmpty: true }, (cell, c) => {
        const v = cell.value as unknown; const formula = cell.formula;
        out[c - 1] = formula ? { formula } : typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : v && typeof v === 'object' && 'richText' in v ? cell.text : null;
      });
      rows[r - 1] = Array.from(out, (x) => x ?? null);
    });
    return { name: ws.name, rows: Array.from(rows, (x) => x ?? []) };
  });
}

const colName = (c: number): string => columnName(c + 1);
const isFormula = (c: CellInput | undefined): c is { formula: string } => Boolean(c && typeof c === 'object');
const TOTAL = /(?<!\p{L})(?:\p{L}*(?:total|summe|gesamt\p{L}*)|sum|altogether|insgesamt|(?:per|pro)\s+(?:person|head|kopf))(?!\p{L})/iu;
const FIGURE = /(?<!\p{L})(?:\p{L}*(?:price|prices|cost|costs|amount|quantity|rate|preise?|kosten|menge|anzahl|betrag)|qty|units?|how\s+many|each|nights?|days?|hours?|wie\s*viele?|stück)(?!\p{L})/iu;
const words = (s: string): string[] => (s.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !/^(?:the|and|for|you|your|any|other|total|totals|will|with|sum|cost|costs|change|update|automatically|formula|formulas|der|die|das|und|wenn|dann|sich|summe|gesamt|änderst)$/.test(w)).map((w) => (w.length > 4 ? w.replace(/(?:es|s|en|n|e)$/, '') : w));
const share = (a: string, b: readonly string[]): boolean => words(a).some((w) => b.includes(w));

interface Cell { sheet: number; row: number; col: number }
const at = (c: Cell, sheets: readonly SheetRows[]): string => `${sheets.length > 1 ? `${sheets[c.sheet].name}!` : ''}${colName(c.col)}${c.row + 1}`;

/** The cells a formula reads, on its own or another sheet. */
function readsOf(formula: string, own: number, sheets: readonly SheetRows[]): (c: Cell) => boolean {
  const areas: Array<{ sheet: number; r1: number; r2: number; c1: number; c2: number }> = [];
  const col = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  for (const m of formula.matchAll(/(?:(?:'([^']+)'|([\p{L}\d_.]+))!)?\$?([A-Z]{1,3})\$?(\d+)?(?::\$?([A-Z]{1,3})\$?(\d+)?)?(?![\p{L}\d(])/giu)) {
    if (!m[4] && !m[5]) continue;
    const name = m[1] ?? m[2]; const sheet = name ? sheets.findIndex((s) => s.name.toLowerCase() === name.toLowerCase()) : own; if (sheet < 0) continue;
    const c1 = col(m[3]); const c2 = m[5] ? col(m[5]) : c1; const r1 = m[4] ? Number(m[4]) - 1 : 0; const r2 = m[5] ? (m[6] ? Number(m[6]) - 1 : 1e6) : r1;
    areas.push({ sheet, r1: Math.min(r1, r2), r2: Math.max(r1, r2), c1: Math.min(c1, c2), c2: Math.max(c1, c2) });
  }
  return (c) => areas.some((a) => a.sheet === c.sheet && c.row >= a.r1 && c.row <= a.r2 && c.col >= a.c1 && c.col <= a.c2);
}

/** Changing `input` in a copy changes `total`. A formula Pandesh cannot compute is followed by the cells it reads. */
function moves(sheets: readonly SheetRows[], input: Cell, total: Cell): boolean {
  if (input.sheet === total.sheet) {
    const rows = sheets[input.sheet].rows; const key = `${total.row + 1}:${total.col + 1}`; const before = computeSheet(rows).get(key);
    const copy = rows.map((r) => [...r]); copy[input.row][input.col] = Number(rows[input.row][input.col]) * 1.5 + 7; const after = computeSheet(copy).get(key);
    if (typeof before === 'number' && typeof after === 'number') return before !== after;
  }
  const formulas = sheets.flatMap((s, i) => s.rows.flatMap((r, row) => r.flatMap((c, col) => (isFormula(c) ? [{ sheet: i, row, col, reads: readsOf(c.formula, i, sheets) }] : []))));
  const reached: Cell[] = [input]; const seen = new Set<string>();
  while (reached.length) {
    const from = reached.pop()!;
    for (const f of formulas) { const k = `${f.sheet}:${f.row}:${f.col}`; if (!seen.has(k) && f.reads(from)) { seen.add(k); reached.push(f); } }
  }
  return seen.has(`${total.sheet}:${total.row}:${total.col}`);
}

export interface RecalcFinding { input: string; label: string; total: string | null }
/** Null when what the sentence says about the workbook is true; otherwise the first figure whose change does not reach the total. */
export function recalcGap(sheets: readonly SheetRows[], sentence: string): RecalcFinding | null {
  const said = words(sentence); const inputs: Array<Cell & { row_: string; col_: string }> = []; const formulas: Array<Cell & { label: string; head: string }> = [];
  sheets.forEach((s, sheet) => {
    const headAt = s.rows.findIndex((r) => r.filter((c) => typeof c === 'string' && c.trim()).length >= 2); const heads = headAt >= 0 ? s.rows[headAt] : [];
    s.rows.forEach((r, row) => {
      const label = String(r.find((c) => typeof c === 'string' && c.trim()) ?? '');
      r.forEach((c, col) => {
        const head = String(typeof heads[col] === 'string' ? heads[col] : '');
        if (isFormula(c)) formulas.push({ sheet, row, col, label, head });
        else if (typeof c === 'number' && row > headAt && !TOTAL.test(head) && !TOTAL.test(label)) inputs.push({ sheet, row, col, row_: label, col_: head });
      });
    });
  });
  if (!inputs.length) return null;
  const name = (c: (typeof inputs)[number]) => [c.row_, c.col_].filter(Boolean).join(', ');
  if (!formulas.length) return { input: at(inputs[0], sheets), label: name(inputs[0]), total: null };
  const grand = formulas.filter((f) => TOTAL.test(f.label)); const totals = grand.length ? grand : formulas.filter((f) => TOTAL.test(f.head)).length ? formulas.filter((f) => TOTAL.test(f.head)) : formulas;
  const inRow = inputs.filter((c) => share(c.row_, said)); const rows = inRow.length ? inRow : inputs;
  const named = rows.filter((c) => share(c.col_, said)); const figures = named.length ? named : rows.filter((c) => FIGURE.test(c.col_));
  // Nothing says which figures count: then at least one has to reach a total.
  if (!figures.length) return rows.some((c) => totals.some((t) => moves(sheets, c, t))) ? null : { input: at(rows[0], sheets), label: name(rows[0]), total: at(totals[0], sheets) };
  // A figure under the last total (what was paid, a discount) is worked with below it, never in it: it counts when a formula follows it. The change
  // of a till receipt was right, and the person was told that the sheet does not recalculate (31 December 2026).
  const under = (c: Cell) => { const own = totals.filter((t) => t.sheet === c.sheet); return own.length > 0 && own.every((t) => c.row > t.row); };
  const still = figures.slice(0, 400).find((c) => !totals.some((t) => moves(sheets, c, t)) && !(under(c) && formulas.some((f) => moves(sheets, c, f))));
  return still ? { input: at(still, sheets), label: name(still), total: at(totals[0], sheets) } : null;
}

const LIVE = new RegExp([
  String.raw`\b(?:totals?|sums?|sheet|spreadsheet|table|figures|numbers|costs?|per\s+person|everything|rest|cells?|it|they)\b[^.!?\n]{0,60}\b(?:updates?|recalculates?|adjusts?|changes?|re-?computes?)\b[^.!?\n]{0,20}\b(?:automatically|accordingly|by\s+(?:itself|themselves)|on\s+(?:its|their)\s+own|instantly|too|as\s+well)\b`,
  String.raw`\b(?:automatically|instantly)\s+(?:updates?|recalculates?|adjusts?|re-?computes?)\b`,
  String.raw`\b(?:if|when|whenever|once)\s+you\s+(?:\w+\s+)?(?:change|update|edit|adjust|enter|modify)\b[^.!?\n]{0,120}\b(?<!\b(?:I|we)\s+(?:will|would|shall|can|could)\s+)(?<!\bI['’](?:ll|d)\s+)(?:updates?|recalculates?|adjusts?|changes?|follows?)\b`,
  String.raw`\blive\s+formulas?\b`, String.raw`\b(?:recalculates?|updates?)\s+(?:itself|automatically)\b`,
  String.raw`(?:aktualisier|berechne|rechne|änder|pass)\p{L}*\s[^.!?\n]{0,60}(?:automatisch|von\s+selbst|von\s+allein\p{L}*|neu)`, String.raw`(?:automatisch|von\s+selbst)\s+(?:\p{L}+\s+)?(?:aktualisiert|(?:neu\s+)?berechnet|angepasst)`,
].join('|'), 'iu');
const NOT_SO = /\b(?:not|never|won['’]t|doesn['’]t|don['’]t|cannot|can['’]t|nicht|kein\p{L}*)\b/iu;
export const saysItRecalculates = (sentence: string): boolean => LIVE.test(sentence) && !NOT_SO.test(sentence) && !/\?\s*$/.test(sentence);

/** The workbook the sentences are about: the one the reply names, otherwise the last one made. */
const meant = (reply: string, files: readonly string[]): string => { const named = files.filter((f) => reply.toLowerCase().includes((f.split(/[\\/]/).pop() ?? '').toLowerCase())); return (named.length ? named : files).at(-1)!; };
const liveSentences = (reply: string): string[] => reply.split('\n').flatMap((l) => l.split(/(?<=[.!?])\s+/)).filter(saysItRecalculates);

export interface SheetGap extends RecalcFinding { file: string; sentence: string }
/** While the turn can still put it right: the first sentence that promises more than the workbook does. Null when all are true. */
export async function sheetGapOf(reply: string, files: readonly string[]): Promise<SheetGap | null> {
  const sentences = files.length ? liveSentences(reply) : []; if (!sentences.length) return null;
  const file = meant(reply, files); let sheets: SheetRows[]; try { sheets = await readSheets(file); } catch { return null; }
  for (const sentence of sentences) { const gap = recalcGap(sheets, sentence); if (gap) return { ...gap, file, sentence: sentence.trim().slice(0, 200) }; }
  return null;
}

/** Each such sentence about a workbook of this turn, checked; a false one is replaced by what is so. */
export async function withholdRecalcClaims(reply: string, files: readonly string[]): Promise<{ text: string; withheld: string[] }> {
  const sentences = liveSentences(reply);
  if (!files.length || !sentences.length) return { text: reply, withheld: [] };
  const file = meant(reply, files);
  let sheets: SheetRows[]; try { sheets = await readSheets(file); } catch { return { text: reply, withheld: [] }; }
  let text = reply; const withheld: string[] = [];
  for (const sentence of sentences) {
    const gap = recalcGap(sheets, sentence); if (!gap) continue;
    const german = /(?<!\p{L})(?:die|der|das|wenn|sich|und)(?!\p{L})/iu.test(sentence); const where = `${gap.input}${gap.label ? ` (${gap.label})` : ''}`;
    const plain = withheld.length ? '' : german
      ? `Von selbst rechnet die Tabelle nicht neu: In einer Kopie ${where} geändert, ${gap.total ? `und ${gap.total} blieb gleich` : 'und es gibt keine Formel darin'}. Dort stehen feste Zahlen; sag Bescheid, wenn ich Formeln einsetzen soll.`
      : `The sheet does not recalculate this by itself: Pandesh changed ${where} in a copy, and ${gap.total ? `${gap.total} stayed the same` : 'there is no formula in it'}. Those are fixed numbers; tell me if I should put formulas in.`;
    text = text.replace(sentence, () => plain); withheld.push(sentence.slice(0, 160));
  }
  return { text, withheld };
}

/** For the model, when it has just written the workbook: figures worked out by hand that will not follow a change. Null when there are none. */
export function fixedFiguresNote(sheets: readonly { rows: CellInput[][] }[]): string | null {
  for (const s of sheets) {
    const hits: string[] = []; let example = '';
    s.rows.forEach((r, row) => {
      const n = r.map((c, i) => (typeof c === 'number' ? i : -1)).filter((i) => i >= 0); const last = n[n.length - 1];
      if (n.length < 3) return;
      for (const a of n) for (const b of n) if (a < b && b < last && !hits.includes(`${colName(last)}${row + 1}`) && Number(r[a]) > 1 && Number(r[b]) > 1 && Math.abs(Number(r[a]) * Number(r[b]) - Number(r[last])) < 0.005) { hits.push(`${colName(last)}${row + 1}`); example ||= `${colName(a)}${row + 1}*${colName(b)}${row + 1}`; }
    });
    if (hits.length >= 2) return `${hits.slice(0, 8).join(', ')} are fixed numbers although each is one figure times another: changing a price or a quantity will NOT change them or a total made from them. Do not say the sheet recalculates. If the person wants to change figures later, write the sheet again with formulas there, e.g. {"formula": "${example}"}, and overwrite=true`;
  }
  return null;
}
