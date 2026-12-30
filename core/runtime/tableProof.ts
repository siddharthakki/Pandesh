/**
 * A table made from letters, one line for each: Core holds every line against its own letter and adds the column up itself. Eighteen letters became
 * four right tables, and the person read "done, but not checked" four times (30 December 2026).
 *
 * It says "checked" only when nothing is left open: every file of the folder has its line, the amount is the only one its letter names as money
 * (one said to be paid already, or to be the last one, does not count), and the total is the sum. Otherwise it says which line to look at.
 */
import * as path from 'node:path';
import { firstRowIsALine, parseCsvRows, separatorOf } from './csvShape';

export interface TableProof { proven: boolean; /** What is open, in words that follow "Not checked:". */ open: string | null }

const TOTAL = /^\W*(?:grand\s+)?(?:total|sum|summe|gesamt\p{L}*|zusammen)\b/iu;
const MONEY = /(?:(?:€|\$|£|\b(?:eur|euros?|usd|gbp))\s*(\d[\d.,'’]*\d|\d))|(?:(\d[\d.,'’]*\d|\d)\s*(?:€|\$|£|(?:eur|euros?|usd|gbp)\b))/giu;
/** Said shortly before an amount: it is not the one to pay now. */
const NOT_THIS_ONE = /\b(?:already|last|previous(?:ly)?|earlier|former(?:ly)?|old|instead\s+of|used\s+to|bereits|schon|letzte\p{L}*|vorige\p{L}*|bisher\p{L}*|statt|alte\p{L}*)\b[^.!?\n]{0,60}$/iu;

/** Cents, or null when it is no amount. "1.234,50" and "1,234.50" are the same; "1.234" alone could be two things and is none. */
export function cents(raw: string): number | null {
  const t = raw.trim().replace(/^(?:€|\$|£|eur|usd|gbp)\s*|\s*(?:€|\$|£|euros?|eur|usd|gbp)$/giu, '').replace(/['’\s\u00a0\u202f]/g, '');
  const m = /^-?(\d{1,3}(?:([.,])\d{3})*|\d+)(?:([.,])(\d{1,2}))?$/.exec(t);
  if (!m || (m[2] && m[3] === m[2]) || (m[2] && !m[3])) return null;
  const whole = Number(m[1]!.replace(/[.,]/g, '')); const part = Number((m[4] ?? '').padEnd(2, '0') || 0);
  return (t.startsWith('-') ? -1 : 1) * (whole * 100 + part);
}

/** The amounts a letter asks for: named as money, and not said to be an earlier one. */
export function amountsAsked(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(MONEY)) { const c = cents((m[1] ?? m[2])!); if (c !== null && !NOT_THIS_ONE.test(text.slice(Math.max(0, m.index - 90), m.index))) out.add(c); }
  return [...out];
}

const show = (c: number) => (c / 100).toFixed(2);

/**
 * Null when the table is not of that kind. `sources`: the files that were read, with their present text. `siblings`: every file that lies in a folder of theirs.
 */
export function proveTable(csv: string, sources: ReadonlyArray<{ file: string; text: string }>, siblings: readonly string[]): TableProof | null {
  const rows = parseCsvRows(csv.replace(/^\uFEFF/, '').trimEnd(), separatorOf(csv)).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2 || sources.length < 2) return null;
  const norm = (f: string) => f.trim().replace(/\\/g, '/').toLowerCase();
  const of = (cell: string) => { const c = norm(cell).replace(/^\.\//, ''); if (!c) return null; const hits = sources.filter((s) => norm(s.file) === c || norm(s.file).endsWith(`/${c}`)); return hits.length === 1 ? hits[0]! : null; };
  const width = rows[0]!.length; const last = rows.at(-1)!; const hasTotal = last.some((c) => TOTAL.test(c)) && !last.some((c) => of(c)); const end = hasTotal ? -1 : undefined; let lines = rows.slice(1, end);
  const nameAt = Array.from({ length: width }, (_, i) => i).find((i) => lines.length > 0 && lines.every((r) => of(r[i] ?? '')));
  if (nameAt === undefined) return null;
  const amountAt = Array.from({ length: width }, (_, i) => width - 1 - i).find((i) => i !== nameAt && lines.every((r) => cents(r[i] ?? '') !== null));
  if (amountAt === undefined) return null;
  if (of(rows[0]![nameAt] ?? '') && firstRowIsALine(rows, amountAt)) lines = rows.slice(0, end); // a table without names for its columns
  if (lines.length < 2) return null;

  const used = lines.map((r) => of(r[nameAt]!)!); const open: string[] = [];
  const twice = used.filter((s, i) => used.indexOf(s) !== i).map((s) => path.basename(s.file)); if (twice.length) open.push(`${[...new Set(twice)].join(', ')} has more than one line`);
  const folders = new Set(used.map((s) => norm(path.dirname(s.file)))); const without = siblings.filter((f) => folders.has(norm(path.dirname(f))) && !used.some((s) => norm(s.file) === norm(f)));
  if (without.length) open.push(`${without.slice(0, 5).map((f) => path.basename(f)).join(', ')} ${without.length > 1 ? 'have' : 'has'} no line`);
  const notThere: string[] = []; const several: string[] = [];
  lines.forEach((r, i) => {
    const c = cents(r[amountAt]!)!; const asked = amountsAsked(used[i]!.text); const name = path.basename(used[i]!.file);
    if (!asked.includes(c)) notThere.push(`${name} (${r[amountAt]!.trim()})`); else if (asked.length > 1) several.push(name);
  });
  if (notThere.length) open.push(`whether the amount is right for ${notThere.slice(0, 5).join(', ')}`);
  if (several.length) open.push(`whether the right one of several amounts was taken from ${several.slice(0, 5).join(', ')}`);
  if (hasTotal) { const said = cents(last[amountAt] ?? ''); const sum = lines.reduce((n, r) => n + cents(r[amountAt]!)!, 0); if (said !== sum) open.push(`the total: it says ${last[amountAt]?.trim() || 'nothing'}, the lines give ${show(sum)}`); }
  return { proven: !open.length, open: open.length ? open.join('; ') : null };
}
