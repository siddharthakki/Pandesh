/**
 * An overview written from tables ("the total of each month, and who gets the most"): Core adds the tables up itself and holds every figure of
 * the text against the name it stands with. Four right tables were proven and the overview made from them still said "not checked" (30 December 2026).
 *
 * A figure is proven only together with its name: the right number at the wrong sender is wrong. What this cannot settle (an average, a share, a
 * sentence without a figure) stays open. Nothing is guessed, and no model is asked.
 */
import * as path from 'node:path';
import { firstRowIsALine, parseCsvRows, separatorOf } from './csvShape';
import { cents, type TableProof } from './tableProof';

const TOTAL_ROW = /^\W*(?:grand\s+)?(?:total|sum|summe|gesamt\p{L}*|zusammen)\b/iu;
const ALL = /\b(?:totals?|sums?|all|altogether|overall|together|gesamt\p{L}*|insgesamt|zusammen|summen?|alle[nrs]?)\b/iu;
const MOST = /\b(?:most|highest|largest|biggest|top|meiste\p{L}*|höchste\p{L}*|größte\p{L}*)(?![\p{L}])/iu;
const LEAST = /\b(?:least|lowest|smallest|wenigste\p{L}*|niedrigste\p{L}*|kleinste\p{L}*)(?![\p{L}])/iu;
/** A figure beside such a word is worked out in another way than by adding up. */
const OTHER_MATHS = /\b(?:average|mean|median|per|share|percent|difference|more|less|than|increase|decrease|durchschnitt\p{L}*|anteil|prozent|mehr|weniger|unterschied|pro|je)\b|%/iu;
const FILE_CELL = /\.[a-z0-9]{2,5}$/i;
const DATE = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\.\d{1,2}\.\d{2,4}\b|\b\d{1,2}:\d{2}\b/g;
const NUMBER = /(?<![\p{L}\p{N}_.,])\d(?:[\d.,'’]*\d)?(?![\p{L}\p{N}_])/gu;
/** A name in a line, put in place of its words so that a comma inside it does not part it from its figure. */
const TOKEN = /\uE000(\d+)\uE001/g;

interface Line { table: number; amount: number; names: string[] }
interface Name { kind: 'table' | 'group'; column: string; key: string; shown: string }

const plain = (s: string) => s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
const keyOf = (s: string) => plain(s).toLowerCase();
const show = (c: number) => (c / 100).toFixed(2);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Tables { lines: Line[]; names: Name[]; words: Map<string, number>; count: number; bad: string | null }

/** The tables as lines with one amount each; null when one of them is not of that kind (no amount column, or several). */
function readTables(tables: ReadonlyArray<{ file: string; text: string }>): Tables | null {
  const lines: Line[] = []; const names: Name[] = []; const words = new Map<string, number>(); let bad: string | null = null;
  const add = (n: Name, word: string) => {
    let i = names.findIndex((x) => x.kind === n.kind && x.column === n.column && x.key === n.key); if (i < 0) i = names.push(n) - 1;
    const w = keyOf(word); if (w.length >= 3 && /\p{L}/u.test(w)) { const was = words.get(w); words.set(w, was === undefined || was === i ? i : -1); } // -1: it could be two things
  };
  const all = tables.map((table) => parseCsvRows(table.text.replace(/^\uFEFF/, '').trimEnd(), separatorOf(table.text)).filter((r) => r.some((c) => c.trim())));
  /** The names of the columns of the tables that have none: those of another table with as many. */
  const headed = new Map<number, string[]>();
  for (const [t, table] of tables.entries()) {
    const rows = all[t]!;
    if (rows.length < 2) return null;
    const last = rows.at(-1)!; const hasTotal = rows.length > 2 && last.some((c) => TOTAL_ROW.test(c)); let body = rows.slice(1, hasTotal ? -1 : undefined);
    const numeric = rows[0]!.map((_, i) => i).filter((i) => body.every((r) => cents(r[i] ?? '') !== null));
    if (numeric.length !== 1) return null;
    const at = numeric[0]!; let head = rows[0]!;
    if (firstRowIsALine(rows, at)) { body = rows.slice(0, hasTotal ? -1 : undefined); head = headed.get(head.length) ?? all.find((r) => r[0]?.length === head.length && !firstRowIsALine(r, at))?.[0] ?? head.map((_, i) => String(i)); }
    headed.set(head.length, head);
    const file = path.basename(table.file); const label = file.replace(/\.[^.]+$/, '');
    add({ kind: 'table', column: '', key: String(t), shown: label }, label.replace(/[-_]+/g, ' '));
    let sum = 0;
    for (const r of body) {
      const amount = cents(r[at]!)!; sum += amount; const own: string[] = [];
      for (const [i, cell] of r.entries()) {
        const c = plain(cell); if (i === at || !/\p{L}/u.test(c) || FILE_CELL.test(c) || c.replace(DATE, '').trim() === '') continue;
        const column = keyOf(head[i] ?? String(i)); own.push(`${column}\n${keyOf(c)}`);
        add({ kind: 'group', column, key: keyOf(c), shown: c }, c);
        const short = c.split(',')[0]!.trim(); if (short !== c && short.length >= 5) add({ kind: 'group', column, key: keyOf(c), shown: c }, short);
      }
      lines.push({ table: t, amount, names: own });
    }
    if (hasTotal && cents(last[at] ?? '') !== sum) bad = `the total in ${file}: it says ${last[at]?.trim() || 'nothing'}, its lines give ${show(sum)}`;
  }
  return { lines, names, words, count: tables.length, bad };
}

/**
 * Null when nothing can be said this way (no such tables, or a text without a figure from them). `text` is the overview, `tables` the files it was made from.
 */
export function proveOverview(text: string, tables: ReadonlyArray<{ file: string; text: string }>): TableProof | null {
  if (!tables.length || text.length > 200_000) return null;
  const T = readTables(tables); if (!T || !T.lines.length) return null;
  const known = [...T.words].filter(([, i]) => i >= 0).sort((a, b) => b[0].length - a[0].length);
  if (!known.length) return null;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${known.map(([w]) => escape(w).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const marked = (s: string) => plain(s.replace(/\b[\w-]+\.(?:csv|tsv|md|txt|xlsx)\b/gi, ' ')).replace(DATE, ' ').replace(pattern, (w) => `\uE000${T.words.get(keyOf(w))}\uE001`);
  const has = (l: Line, n: Name) => n.kind === 'table' ? l.table === Number(n.key) : l.names.includes(`${n.column}\n${n.key}`);
  const of = (group: Name | null, table: Name | null) => T.lines.filter((l) => (!group || has(l, group)) && (!table || has(l, table)));
  const add = (ls: Line[]) => ls.reduce((n, l) => n + l.amount, 0);
  const tokens = (s: string) => [...s.matchAll(TOKEN)].map((m) => ({ at: m.index, name: T.names[Number(m[1])]! }));
  /** The nearest name before the place, else the nearest after it. */
  const nearest = (list: Array<{ at: number; name: Name }>, at: number, kind: Name['kind']) => { const l = list.filter((x) => x.name.kind === kind); return (l.filter((x) => x.at < at).at(-1) ?? l.find((x) => x.at > at))?.name ?? null; };

  const wrong: string[] = []; const unsure: string[] = []; let right = 0; let sentences = 0;
  const judge = (raw: string, value: number, where: { segment: string; at: number; around: string[] }, line: string) => {
    let group: Name | null = null; let table: Name | null = null; let from = '';
    for (const [i, s] of [where.segment, ...where.around].entries()) { const l = tokens(s); if (!l.length) continue; const at = i ? s.length : where.at; group = nearest(l, at, 'group'); table = nearest(l, at, 'table'); from = s; break; }
    // A sender in the line and the month over the whole table or in the heading: the month counts too.
    if (group && !table) for (const s of where.around) { const l = tokens(s).filter((x) => x.name.kind === 'table'); if (l.length && !tokens(s).some((x) => x.name.kind === 'group')) { table = l.at(-1)!.name; break; } }
    // "Hansen: 460.05 (January 398.75 + February 61.30)": the month in the bracket belongs to the sender before it.
    const before = !group && table ? where.around.flatMap((s) => tokens(s).filter((x) => x.name.kind === 'group')).at(-1)?.name ?? null : null;
    if (before && add(of(before, table)) === value) { right += 1; return; }
    const several = !group && new Set(tokens(from).filter((x) => x.name.kind === 'table').map((x) => x.name.key)).size > 1;
    const lines = of(group, table); const sum = add(lines); const whole = add(T.lines); const saysAll = ALL.test(line) || where.around.some((s) => ALL.test(s));
    if (group || table) {
      if (value === sum && !several) { right += 1; return; }
      if (several && ALL.test(line) && value === whole) { right += 1; return; }
      if (several && value === sum) { right += 1; return; }
      if (!/[.,]\d{2}$/.test(raw) && value === lines.length * 100) { right += 1; return; } // "electricity x 4": how many lines
    } else if (saysAll && value === whole) { right += 1; return; }
    else if (!/[.,]/.test(raw) && saysAll && (value === T.count * 100 || value === T.lines.length * 100)) { right += 1; return; }
    const who = [group?.shown, table?.shown].filter(Boolean).join(', ');
    if (who && !several && !before && /[.,]\d{2}$/.test(raw) && !OTHER_MATHS.test(line)) wrong.push(`${who}: it says ${raw}, the tables give ${show(sum)}`);
    else unsure.push(raw);
  };

  /** The parts of a sum written out without names ("716.50 + 303.25"): right when they are, all of them, the months, or the lines of the name before them. */
  const partsOfASum = (line: string): Set<number> => {
    const out = new Set<number>();
    for (const m of line.matchAll(/(?<![\p{L}\p{N}_.,])\d[\d.,'’]*(?:\s*(?:€|\$|£|EUR))?(?:\s*\+\s*\d[\d.,'’]*(?:\s*(?:€|\$|£|EUR))?)+/gu)) {
      const numbers = [...m[0].matchAll(NUMBER)]; const values = numbers.map((x) => cents(x[0])); if (values.includes(null)) continue;
      const same = (l: number[]) => l.length === values.length && [...l].sort((a, b) => a - b).join() === (values as number[]).slice().sort((a, b) => a - b).join();
      const group = nearest(tokens(line.slice(0, m.index)), m.index, 'group'); const table = nearest(tokens(line.slice(0, m.index)), m.index, 'table');
      const perTable = (g: Name | null) => Array.from({ length: T.count }, (_, t) => T.lines.filter((l) => l.table === t && (!g || has(l, g)))).filter((l) => l.length).map(add);
      if (group || table ? same(of(group, table).map((l) => l.amount)) || same(perTable(group)) : same(perTable(null))) for (const x of numbers) out.add(m.index + x.index);
    }
    return out;
  };

  let heading = ''; let columns: string[] | null = null; let fence = false;
  const textLines = text.split(/\r?\n/);
  for (const [n, rawLine] of textLines.entries()) {
    if (/^\s*```/.test(rawLine)) { fence = !fence; continue; }
    if (!rawLine.trim()) { columns = null; continue; }
    const isRow = /^\s*\|.*\|\s*$/.test(rawLine); const cellsOf = (s: string) => s.trim().replace(/^\||\|$/g, '').split('|').map(marked);
    if (isRow && /^[\s|:-]+$/.test(rawLine)) continue;
    if (isRow && !columns) { columns = cellsOf(rawLine); if (/^[\s|:-]+$/.test(textLines[n + 1] ?? '')) continue; }
    if (!isRow) columns = null;
    const line = marked(rawLine.replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, '').replace(/^#+\s*/, ''));
    const isHeading = /^#{1,6}\s/.test(rawLine);
    const numbers = [...line.matchAll(NUMBER)].filter((m) => !/^(?:19|20)\d{2}$/.test(m[0]) && line[m.index - 1] !== '\uE000');
    // "The most": the name in the line must be the one with the largest sum of its kind.
    if (MOST.test(line) !== LEAST.test(line)) {
      const first = tokens(line)[0]?.name;
      if (first) {
        const peers = T.names.filter((x) => x.kind === first.kind && x.column === first.column).map((x) => add(first.kind === 'group' ? of(x, null) : of(null, x))); const own = add(first.kind === 'group' ? of(first, null) : of(null, first));
        const edge = MOST.test(line) ? Math.max(...peers) : Math.min(...peers);
        if (own !== edge) wrong.push(`${first.shown} is not the one with the ${MOST.test(line) ? 'most' : 'least'}`); else if (peers.filter((p) => p === edge).length > 1) unsure.push(`whether ${first.shown} stands alone there`); else right += 1;
      } else if (!isHeading && !isRow && !/[:：]\s*$/.test(line)) unsure.push(`"${plain(rawLine).slice(0, 60)}"`);
    }
    if (isRow && columns) {
      const cells = cellsOf(rawLine); const label = cells.find((c) => /\p{L}|\uE000/u.test(c)) ?? '';
      for (const [i, c] of cells.entries()) for (const m of c.matchAll(NUMBER)) if (c[m.index - 1] !== '\uE000' && !/^(?:19|20)\d{2}$/.test(m[0])) {
        const v = cents(m[0]); if (v === null) unsure.push(m[0]); else judge(m[0], v, { segment: c, at: m.index, around: [c === label ? '' : label, columns[i] ?? '', heading].filter(Boolean) }, `${label} ${columns[i] ?? ''} ${c}`);
      }
    } else { const parts = partsOfASum(line); for (const m of numbers) {
      if (parts.has(m.index)) { right += 1; continue; }
      const v = cents(m[0]); if (v === null) { unsure.push(m[0]); continue; }
      const before = line.slice(0, m.index); const cut = Math.max(-1, ...[...before.matchAll(/[;()+]|,\s|\.\s|\s[—–-]\s/g)].map((x) => x.index)); const after = line.slice(m.index + m[0].length); const end = after.search(/[;()+]|,\s|\.\s|\s[—–-]\s/);
      judge(m[0], v, { segment: line.slice(cut + 1, end < 0 ? undefined : m.index + m[0].length + end), at: m.index - cut - 1, around: [before.slice(0, cut + 1), heading].filter(Boolean) }, line);
    } }
    if (isHeading) heading = line;
    else if (!numbers.length && !isRow && !MOST.test(line) && !LEAST.test(line) && line.replace(/\([^)]*\)/g, ' ').replace(TOKEN, ' x ').split(/\s+/).filter((w) => /\p{L}/u.test(w)).length > 6) sentences += 1;
  }
  if (!right && !wrong.length) return null; // nothing of this text comes from these tables
  const open = [...wrong.slice(0, 5), ...(T.bad ? [T.bad] : []), ...(unsure.length ? [`whether these are right: ${[...new Set(unsure)].slice(0, 5).join(', ')}`] : []), ...(sentences ? [`${sentences} sentence${sentences > 1 ? 's' : ''} without a figure`] : [])];
  return { proven: !open.length, open: open.length ? open.join('; ') : null };
}
