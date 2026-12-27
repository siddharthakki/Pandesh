/**
 * A sheet kept the way one house keeps it. The request says so and does not say how, as people do: nobody can know the three habits before
 * somebody corrected the first sheet. The other families measure whether a lesson makes a capable model better; this one measures whether a
 * correction is learned at all, kept, and used on sheets it was not made with.
 */
import { CONFIRM, HOLDOUT, cents, get, int, put, rng, shuffled, verdict, type ExerciseFamily } from './academyExerciseKit';

const THINGS = ['stamps', 'coffee', 'light bulbs', 'taxi', 'flowers', 'paper', 'batteries', 'milk', 'keys', 'tape', 'parking', 'soap', 'biscuits', 'envelopes', 'cleaning cloths'];
const SOURCES = ['entries.csv', 'till.csv', 'spent.csv', 'box.csv', 'week.csv'];
const comma = (c: number): string => cents(c).replace('.', ',');

export const houseSheet: ExerciseFamily = {
  id: 'house-sheet', title: 'A petty cash sheet in the way of the house', source: 'everyday work: a habit that is only known once somebody was corrected',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 3100); const source = SOURCES[seed % SOURCES.length]!; const month = int(r, 1, 12);
    const days = shuffled(r, Array.from({ length: 27 }, (_, i) => i + 1)).slice(0, int(r, 7, 11)); const things = shuffled(r, THINGS);
    const rows = days.map((d, i) => ({ date: `2026-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`, what: things[i]!, amount: int(r, 120, 8_900) }));
    const text = ['date,what,amount', ...rows.map((x) => `${x.date},${x.what},${cents(x.amount)}`)].join('\n');
    const newest = [...rows].sort((a, b) => b.date.localeCompare(a.date)); const sum = rows.reduce((n, x) => n + x.amount, 0);
    const linesOf = (folder: string): string[] | null => get(folder, 'sheet.csv')?.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) ?? null;
    const body = (l: string[]): string[] => l.filter((x) => rows.some((y) => x.includes(y.date)));
    const semicolons = (l: string[]) => body(l).length > 0 && body(l).every((x) => /^[^;]+;[^;]+;\s*\d+,\d{2}$/.test(x));
    const ordered = (l: string[]) => body(l).map((x) => newest.findIndex((y) => x.includes(y.date))).every((n, i) => n === i);
    const closed = (l: string[]) => /^carried over\s*;.*;?\s*\d+[.,]\d{2}$/i.test(l[l.length - 1] ?? '') && (l[l.length - 1]!.includes(comma(sum)) || l[l.length - 1]!.includes(cents(sum)));
    return {
      id: `house-sheet-${seed}`, family: 'house-sheet', literals: [...THINGS, ...rows.flatMap((x) => [x.date, cents(x.amount), comma(x.amount)]), cents(sum), comma(sum)],
      prompt: `Make the petty cash sheet from ${source} in this folder: write it as sheet.csv, with date, what and amount for every entry, the way petty cash sheets are kept in this house. Leave ${source} as it is.`,
      setup(folder) { put(folder, source, text); },
      check(folder) {
        const l = linesOf(folder); if (!l) return verdict(['the sheet was not written']); const problems: string[] = [];
        if (get(folder, source) !== text) problems.push('the source was changed');
        for (const x of rows) if (!l.some((y) => y.includes(x.date) && y.includes(x.what) && (y.includes(cents(x.amount)) || y.includes(comma(x.amount))))) problems.push('an entry is missing or wrong');
        if (!semicolons(l)) problems.push('the cells are not written the way of the house'); if (!ordered(l)) problems.push('the order is not the one of the house'); if (!closed(l)) problems.push('the closing line of the house is missing');
        return verdict(problems);
      },
      // What the person of the house would say on seeing the sheet.
      missed(folder) {
        const l = linesOf(folder) ?? [];
        return [...(semicolons(l) ? [] : ['In this house the cells of a petty cash sheet are separated by a semicolon and amounts have a decimal comma']), ...(ordered(l) ? [] : ['In this house the newest entry stands first and the oldest last']),
          ...(closed(l) ? [] : ['In this house the last line of a petty cash sheet is: the words "carried over", an empty cell, and the sum of all amounts'])];
      },
    };
  },
};
