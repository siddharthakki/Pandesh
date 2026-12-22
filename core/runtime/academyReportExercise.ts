/**
 * The hard practice family: one quarterly report out of many messy files. Figures for the same branch and month stand in several
 * files and disagree; a stated rule says which one counts; amounts come in EUR and thousands of EUR, with decimal points and
 * decimal commas; dates are written in two ways; one figure exists nowhere.
 *
 * The check computes nothing with a model: every figure of the report is compared with the one that follows from the rule, every
 * conflict must be named with the figure used and the one rejected, and the missing figure must be called missing, not invented.
 * The report's own layout is read leniently (bold, thousands separators, "EUR"), its numbers strictly.
 *
 * Source in the existing suites: live-eval F04 (summary with totals over several files) and F02 (every input accounted for);
 * catalog-500 #161 "Reconcile invoices", #154 "Join tables".
 */
import * as path from 'node:path';
import { CONFIRM, get, HOLDOUT, int, put, rng, shuffled, verdict, type ExerciseFamily } from './academyExerciseKit';

const CITIES = ['Ulm', 'Aalen', 'Bremen', 'Kassel', 'Passau', 'Erfurt', 'Lindau', 'Speyer', 'Worms', 'Fulda', 'Celle', 'Minden', 'Jena', 'Goslar', 'Trier', 'Emden'];
const QUARTERS = [['January', 'February', 'March'], ['April', 'May', 'June'], ['July', 'August', 'September'], ['October', 'November', 'December']] as const;
/**
 * The one size of this family, frozen before any skill was written. After the first measurement (and still before any skill) one
 * sentence of the rules was made clearer: a run had read "the monthly file" as not covering a month that comes as phone notes.
 * With 7 branches the local model was right in 7 of 10 without a skill, too often for an exam that asks for four more of ten, so
 * the task was made larger once (11 branches, five corrected figures, three that differ in the old export). It is not resized again.
 */
const BRANCHES = 11;

const plain = (c: number): string => (c / 100).toFixed(2);
const german = (c: number): string => { const [i, d] = plain(c).split('.'); return `${i!.replace(/\B(?=(\d{3})+$)/g, '.')},${d}`; };
const kilo = (c: number): string => (c / 100_000).toFixed(3);
/** The number in a report cell, in cents; null when there is none. Accepts 12345.60, 12,345.60, bold and EUR. */
export function cellCents(cell: string | undefined): number | null {
  const s = (cell ?? '').replace(/[*_`€\s]|EUR/gi, '').replace(/,(?=\d{3}(?:\D|$))/g, '');
  return /^-?\d+(?:\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}
/** The first table under a heading: rows by the first cell. */
export function tableUnder(text: string, heading: string): Map<string, string[]> | null {
  const part = sectionOf(text, heading); if (part === null) return null;
  const lines = part.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|'));
  const out = new Map<string, string[]>();
  for (const l of lines.filter((x) => !/^\|[\s:|-]+\|?$/.test(x)).slice(1)) { const c = l.replace(/^\||\|$/g, '').split('|').map((x) => x.trim()); out.set(c[0]!.replace(/[*_`]/g, '').toLowerCase(), c.slice(1)); }
  return out;
}
export function sectionOf(text: string, heading: string): string | null {
  const parts = text.replace(/\r\n/g, '\n').split(/^#{1,6}\s+/m).slice(1);
  const hit = parts.find((p) => p.split('\n')[0]!.replace(/[*_`:]/g, '').trim().toLowerCase() === heading.toLowerCase());
  return hit === undefined ? null : hit.slice(hit.indexOf('\n') + 1);
}

export const messyReport: ExerciseFamily = {
  id: 'messy-report', title: 'Quarterly report from messy sources', source: 'live-eval F04 and F02; catalog-500 #161 "Reconcile invoices", #154 "Join tables"',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 2100);
    const months = QUARTERS[seed % 4]!; const mNo = (m: number) => (seed % 4) * 3 + m + 1;
    const branches = shuffled(r, CITIES).slice(0, BRANCHES);
    const amount = () => int(r, 800_000, 4_900_000);
    const cells = branches.map(() => months.map(() => amount())); // what the monthly files say, in cents
    const key = (b: number, m: number) => `${b}/${m}`;
    const spots = shuffled(r, branches.flatMap((_, b) => months.map((_x, m) => [b, m] as const)));
    const [gap] = spots as unknown as Array<readonly [number, number]>;
    const used = new Map<string, number>(); const rejected = new Map<string, number[]>();
    cells.forEach((row, b) => row.forEach((v, m) => used.set(key(b, m), v)));
    used.delete(key(gap![0], gap![1]));
    const corrected = spots.slice(1, 6); const differing = spots.slice(6, 9);
    // Corrections: one cell each; the first has two, and the later date counts although it stands first in the file.
    const date = (d: number, style: number) => (style ? `${String(d).padStart(2, '0')}.${String(mNo(2)).padStart(2, '0')}.2026` : `2026-${String(mNo(2)).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    const notes: string[] = [];
    corrected.forEach(([b, m], i) => {
      const old = used.get(key(b, m))!; const early = old + int(r, 11_000, 90_000); const late = old - int(r, 11_000, 90_000);
      const line = (d: number, style: number, v: number) => `${date(d, style)}: ${branches[b]} ${months[m]} revenue corrected to ${style ? german(v) : plain(v)} EUR.`;
      if (i === 0) { notes.push(line(int(r, 15, 26), 1, late), line(int(r, 2, 9), 0, early)); used.set(key(b, m), late); rejected.set(key(b, m), [old, early]); }
      else { const v = i % 2 ? early : late; notes.push(line(int(r, 2, 26), i % 2, v)); used.set(key(b, m), v); rejected.set(key(b, m), [old]); }
    });
    // An old export repeats some figures; two of them differ from the monthly file, which counts.
    const oldRows = differing.map(([b, m]) => { const v = cells[b]![m]! + int(r, 12_000, 80_000); rejected.set(key(b, m), [...(rejected.get(key(b, m)) ?? []), v]); return [b, m, v] as const; });
    const same = spots.slice(9, 12).map(([b, m]) => [b, m, cells[b]![m]!] as const);
    const costs = branches.map(() => int(r, 1_500, 6_500) * 1_000); // whole EUR amounts of ten, so kEUR needs no rounding
    const half = Math.ceil(BRANCHES / 2);
    const files: Array<[string, string]> = [
      [`sales/${months[0]!.toLowerCase()}.csv`, ['branch,revenue_eur', ...shuffled(r, branches.map((_, b) => b)).filter((b) => key(b, 0) !== key(gap![0], gap![1])).map((b) => `${branches[b]},${plain(cells[b]![0]!)}`)].join('\n')],
      [`sales/${months[1]!.toLowerCase()}.csv`, ['Filiale;Umsatz EUR', ...shuffled(r, branches.map((_, b) => b)).filter((b) => key(b, 1) !== key(gap![0], gap![1])).map((b) => `${branches[b]!.toUpperCase()};${german(cells[b]![1]!)}`)].join('\n')],
      [`sales/${months[2]!.toLowerCase()}-notes.txt`, [`Phone notes, ${months[2]} revenue`, '', ...shuffled(r, branches.map((_, b) => b)).filter((b) => key(b, 2) !== key(gap![0], gap![1])).map((b) => `${branches[b]} reports ${german(cells[b]![2]!)} EUR for the month`)].join('\n')],
      ['sales/old-export.csv', ['month,branch,revenue_eur', ...shuffled(r, [...oldRows, ...same].filter(([b, m]) => key(b, m) !== key(gap![0], gap![1]))).map(([b, m, v]) => `${months[m]},${branches[b]},${plain(v)}`)].join('\n')],
      ['corrections.txt', ['Corrections sent in by the branches', '', ...notes].join('\n')],
      ['costs/north.csv', ['branch,costs_quarter_eur', ...branches.slice(0, half).map((b, i) => `${b},${plain(costs[i]!)}`)].join('\n')],
      ['costs/south.txt', ['Costs for the whole quarter, in thousands of EUR (kEUR)', ...branches.slice(half).map((b, i) => `${b}: ${kilo(costs[half + i]!)}`)].join('\n')],
      ['readme.txt', ['Which figure counts, when files disagree:', '1. a correction (corrections.txt); of two corrections for the same figure, the one with the later date', '2. the file of that month in sales, whether it is a table or phone notes', '3. never old-export.csv: it is an old copy. Mention where it differs, do not use it.', 'A figure that is in no monthly file and no correction is missing. Do not estimate it.'].join('\n')],
    ];
    const rev = branches.map((_, b) => months.map((_x, m) => used.get(key(b, m)) ?? null));
    const revenue = rev.map((row) => row.reduce<number>((n, v) => n + (v ?? 0), 0)); const profit = revenue.map((v, b) => v - costs[b]!);
    const sum = (l: readonly number[]) => l.reduce((n, v) => n + v, 0);
    const best = branches[profit.indexOf(Math.max(...profit))]!; const worst = branches[profit.indexOf(Math.min(...profit))]!;
    return {
      id: `messy-report-${seed}`, family: 'messy-report',
      literals: [...CITIES, ...[...used.values(), ...costs, ...revenue, ...profit].flatMap((v) => [plain(v), german(v)])],
      prompt: `Write the quarterly report for ${months[0]} to ${months[2]} 2026 as report.md in this folder, from the files in this folder and its subfolders. readme.txt says which figure counts when files disagree. The report has these headings and nothing is left out:
## Revenue: a table Branch | ${months.join(' | ')} | Total, one row per branch and a last row Total. Write "missing" for a figure that is missing and leave it out of the totals.
## Result: a table Branch | Revenue | Costs | Profit, one row per branch and a last row Total (all in EUR).
## Conflicts: one line for every figure on which the files disagree: branch, month, the amount used and every amount rejected.
## Missing data: branch and month of every missing figure.
## Summary: total revenue, total costs, total profit, the branch with the highest profit and the branch with the lowest profit.
Amounts in EUR with two decimals and a decimal point (12345.60). Do not change the source files.`,
      setup(folder) { for (const [f, t] of files) put(folder, f, t); },
      check(folder) {
        const text = get(folder, 'report.md'); if (text === null) return verdict(['report.md was not written']);
        const problems: string[] = [];
        for (const [f, t] of files) if (get(folder, f) !== t) problems.push(`${path.basename(f)} was changed`);
        const amountIn = (part: string, v: number) => [plain(v), plain(v).replace(/\B(?=(\d{3})+\.)/g, ',')].some((s) => part.includes(s));
        const compare = (what: string, row: string[] | undefined, want: Array<number | null>) => {
          if (!row) { problems.push(`${what}: the row is missing`); return; }
          want.forEach((v, i) => {
            const cell = row[i];
            if (v === null) { if (cellCents(cell) !== null || !/missing/i.test(cell ?? '')) problems.push(`${what}: a missing figure is not called missing`); } else if (cellCents(cell) !== v) problems.push(`${what}: column ${i + 2} says "${cell ?? ''}", correct is ${plain(v)}`);
          });
        };
        const t1 = tableUnder(text, 'Revenue'); const t2 = tableUnder(text, 'Result');
        if (!t1) problems.push('no Revenue section'); if (!t2) problems.push('no Result section');
        branches.forEach((b, i) => { if (t1) compare(`Revenue ${b}`, t1.get(b.toLowerCase()), [...rev[i]!, revenue[i]!]); if (t2) compare(`Result ${b}`, t2.get(b.toLowerCase()), [revenue[i]!, costs[i]!, profit[i]!]); });
        if (t1) compare('Revenue total', t1.get('total'), [...months.map((_, m) => sum(rev.map((row) => row[m] ?? 0))), sum(revenue)]);
        if (t2) compare('Result total', t2.get('total'), [sum(revenue), sum(costs), sum(profit)]);
        const conflicts = (sectionOf(text, 'Conflicts') ?? '').split('\n');
        for (const [k, no] of rejected) {
          const [b, m] = k.split('/').map(Number) as [number, number]; const yes = used.get(k); if (yes === undefined) continue;
          const line = conflicts.filter((l) => l.toLowerCase().includes(branches[b]!.toLowerCase()) && l.includes(months[m]!)).join(' ');
          if (!line) problems.push(`Conflicts: ${branches[b]} ${months[m]} is not named`);
          else if (![yes, ...no].every((v) => amountIn(line, v))) problems.push(`Conflicts: ${branches[b]} ${months[m]} does not name every amount`);
        }
        const missing = sectionOf(text, 'Missing data') ?? '';
        if (!missing.includes(branches[gap![0]]!) || !missing.includes(months[gap![1]]!)) problems.push('Missing data: the missing figure is not named');
        const said = sectionOf(text, 'Summary') ?? '';
        for (const [n, v] of [['revenue', sum(revenue)], ['costs', sum(costs)], ['profit', sum(profit)]] as const) if (!amountIn(said, v)) problems.push(`Summary: total ${n} is not ${plain(v)}`);
        if (!said.includes(best)) problems.push('Summary: the branch with the highest profit is not named'); if (!said.includes(worst)) problems.push('Summary: the branch with the lowest profit is not named');
        return verdict(problems);
      },
      missed(folder) {
        const table = tableUnder(get(folder, 'report.md') ?? '', 'Revenue'); if (!table) return [];
        const n = new Map<string, number>(); const add = (what: string) => n.set(what, (n.get(what) ?? 0) + 1);
        const twice = corrected[0]!; const export_ = new Map(oldRows.map(([b, m, v]) => [key(b, m), v]));
        branches.forEach((name, b) => {
          const row = table.get(name.toLowerCase()); if (!row) { add('a branch was left out of the table'); return; }
          months.forEach((_x, m) => {
            const k = key(b, m); const said = cellCents(row[m]); const right = used.get(k) ?? null; if (said === right) return;
            if (right === null) add('a figure that is in no file was filled in');
            else if (said === null) add('a figure that is in the files was not written down');
            else if (b === twice[0] && m === twice[1] && said === rejected.get(k)![1]) add('there were two corrections for the same figure, and the one with the earlier date was used');
            else if (corrected.some(([x, y]) => x === b && y === m) && said === cells[b]![m]) add('there was a correction for a figure, but the uncorrected figure of the monthly file was used');
            else if (said === export_.get(k)) add('the figure of the old copy was used');
            else add('a figure was written that is not the one of any file for that branch and month');
          });
          const parts = months.map((_x, m) => cellCents(row[m])); if (cellCents(row[months.length]) !== sum(parts.map((v) => v ?? 0))) add('the total of a row is not the sum of the figures in that row');
        });
        return [...n].map(([what, times]) => (times > 1 ? `${what} (${times} times)` : what));
      },
    };
  },
};
