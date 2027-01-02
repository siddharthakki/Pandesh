/**
 * Lines added to a file that several jobs fill (a register, a log). write_file could only write the whole file: a model that was told to "add one
 * line" sent that one line, and the register of sixteen cases held the last one only (rehearsal, 2 January 2027).
 */
import * as path from 'node:path';

const LINE_FILE = /\.(?:csv|tsv|jsonl|ndjson|log)$/i;
const TABLE = /\.(?:csv|tsv)$/i;
const linesOf = (t: string) => t.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** A table never holds the two characters \n: a model wrote them for a line break. */
export const realLineBreaks = (file: string, text: string): string => (TABLE.test(file) && !/\n/.test(text) ? text.replace(/\\r\\n|\\n/g, '\n') : text);

/** The file with the new text at its end, on a line of its own; null when a table has every one of these lines already. */
export function withAdded(file: string, old: string, add: string): string | null {
  if (TABLE.test(file)) {
    const there = new Set(linesOf(old)); const fresh = linesOf(add).filter((l) => !there.has(l));
    if (!fresh.length) return null;
    add = fresh.join('\n');
  }
  const eol = /\r\n/.test(old) ? '\r\n' : '\n';
  const text = add.replace(/^(?:\r?\n)+/, '').replace(/\r?\n/g, eol);
  return `${old}${old && !old.endsWith('\n') ? eol : ''}${text}${text.endsWith(eol) ? '' : eol}`;
}

/** How many lines a whole rewrite would take away when it holds only a few new ones: it was meant as an addition. 0 when it is a real rewrite. */
export function linesAnAdditionLoses(file: string, old: string, text: string): number {
  if (!LINE_FILE.test(file)) return 0;
  const before = linesOf(old); const now = new Set(linesOf(text));
  return before.length && now.size && now.size <= 3 && before.every((l) => !now.has(l)) ? before.length : 0;
}

/**
 * The line a table has already for what the new line begins with (a case number, a name), when no such beginning stands there twice so far. After a
 * restart an item added its case a second time, with another value (rehearsal, 2 January 2027). Dates and amounts come more than once and are no key.
 */
export function sameKeyLine(file: string, old: string, add: string): string | null {
  if (!TABLE.test(file)) return null;
  const keyOf = (l: string) => l.split(/[;,\t]/)[0].replace(/^["'\s]+|["'\s]+$/g, '').toLowerCase();
  const rows = linesOf(old).slice(1); const keys = rows.map(keyOf);
  if (!rows.length || new Set(keys).size !== keys.length || keys.some((k) => !k || /^[\d.:/ €$-]+$/.test(k))) return null;
  const at = linesOf(add).map(keyOf).map((k) => keys.indexOf(k)).find((i) => i >= 0);
  return at === undefined ? null : rows[at];
}
export const sameKeyText = (file: string, line: string): string => `NOT WRITTEN: ${path.basename(file)} has a line for this already: "${line.slice(0, 300)}". To correct it, call write_file with find (that line) and replace (the right one). Only if a second line is really wanted, send exactly this call once more.`;

export const additionText = (file: string, lines: number): string =>
  `NOT WRITTEN: ${path.basename(file)} has ${lines} line${lines === 1 ? '' : 's'} that are not in your text, so writing it would remove ${lines === 1 ? 'it' : 'them'}. To add your text at the end and keep what is there, call write_file again with append: true. Only if the old lines really must go, send exactly this call once more.`;
