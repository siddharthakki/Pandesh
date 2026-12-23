/**
 * Figures in a new sheet that nobody gave and nothing worked out. "Holiday flat (7 nights): 786" was saved for 7 nights at 118: the
 * model had multiplied in its head, wrongly, and every sum below it was wrong with it, although all formulas were right
 * (23 December 2026). Such a sheet goes back once, before any card, with the cells named. Only where the work has a source: figures the
 * person asks the model to think up are its own to choose.
 */
type Args = Record<string, unknown>;

const NUMBER = /(?<![\p{L}\d.]|\d,)-?\d{1,3}(?:[.,' ]\d{3})+(?:[.,]\d{1,2})?(?![\d])|(?<![\p{L}\d.]|\d,)-?\d+(?:[.,]\d+)?(?![\d])/gu;
/** Every way a written number can be meant: 1.250 is 1250 or 1.25, and 118,95 in a table may be two numbers. */
function meanings(raw: string): number[] {
  const s = raw.replace(/[' ]/g, ''); const plain = s.replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  return [Number(plain), Number(s.replace(',', '.')), Number(s.replace(/,/g, '')), ...s.split(',').map(Number)].filter(Number.isFinite).map(Math.abs);
}
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.006;

/** The numbers a call types into cells, with the words of their row; formulas are none. */
function typedIn(args: Args): Array<{ value: number; row: string }> {
  const out: Array<{ value: number; row: string }> = [];
  const cellOf = (v: unknown): number | null => {
    const x = v && typeof v === 'object' && !Array.isArray(v) ? ((v as Args).formula ? null : (v as Args).value) : v;
    if (typeof x === 'number') return x;
    return typeof x === 'string' && /^\s*-?\d[\d.,' ]*\s*(?:€|\$|£|CHF|EUR|USD)?\s*$/.test(x) ? meanings(x.replace(/[^\d.,'-]/g, ''))[0] ?? null : null;
  };
  const rows = (v: unknown): void => {
    if (!Array.isArray(v)) { if (v && typeof v === 'object') Object.values(v as Args).forEach(rows); return; }
    const cells = v.map(cellOf);
    if (cells.some((c) => c !== null)) { const row = v.find((c) => typeof c === 'string' && /\p{L}/u.test(c)); cells.forEach((c) => { if (c !== null) out.push({ value: c, row: String(row ?? '').trim().slice(0, 40) }); }); } else v.forEach(rows);
  };
  rows(args.sheets);
  return out;
}

/**
 * The figures that stand in nothing the turn read, was asked or calculated; empty when there is no source to hold them against.
 * `sources` is what was read and calculated, `request` the person's words.
 */
export function mentalFigures(args: Args, sources: string, request: string): Array<{ value: number; row: string }> {
  const known = [...`${request}\n${sources}`.matchAll(NUMBER)].flatMap((m) => meanings(m[0]));
  if ([...sources.matchAll(NUMBER)].length < 3) return [];
  const seen = new Set<number>();
  // A small whole number is a count or a position, 2026 a year; a figure rounded from a known one is that one.
  return typedIn(args).filter(({ value }) => !(Number.isInteger(value) && (Math.abs(value) <= 12 || (value >= 1900 && value <= 2100))) && !seen.has(value) && Boolean(seen.add(value))
    && !known.some((k) => near(k, Math.abs(value)) || near(Math.round(k), Math.abs(value))));
}

export const mentalFiguresReturn = (found: ReadonlyArray<{ value: number; row: string }>): string => `NOT WRITTEN YET: ${found.slice(0, 8).map((f) => `${f.value}${f.row ? ` ("${f.row}")` : ''}`).join(', ')} ${found.length === 1 ? 'stands' : 'stand'} in no file you read, not in the request and in no calculation, so nothing says that ${found.length === 1 ? 'it is' : 'they are'} right. Let the sheet work out what follows from other figures: give every price, every amount and the number of people from the source a cell of its own, and write the result as a formula that reads these cells, for example ["Flat", 7, 118, {"formula": "B2*C2"}]. Figures that are your own estimate: say so in the sheet, and call the tool again.`;
