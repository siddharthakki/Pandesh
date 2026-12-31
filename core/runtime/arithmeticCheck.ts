/**
 * Deterministic arithmetic (audit D11).
 *
 * A local model adds numbers "in its head" and gets totals wrong (M2: five extracted amounts summing to 3,770.45 EUR
 * were reported as 3,763.45 EUR). Two parts, both computed by Core, never by the model:
 *
 *   - `evaluateExpression` backs the `calculate` tool: + − × ÷ and parentheses over exact rationals (BigInt), so
 *     0.1 + 0.2 is 0.3 and money adds to the cent;
 *   - `checkStatedTotals` re-adds a reply's list of amounts that is followed by a "total" line, and corrects the stated
 *     total when it is wrong, saying so. It deliberately skips anything that is not a plain sum (profit, net, margin,
 *     balance, average, per-unit lines, tables).
 */

// ── Exact rationals ─────────────────────────────────────────────────────────
interface Rational { n: bigint; d: bigint }
const gcd = (a: bigint, b: bigint): bigint => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a || 1n; };
const norm = (n: bigint, d: bigint): Rational => { if (d === 0n) throw new Error('division by zero'); if (d < 0n) { n = -n; d = -d; } const g = gcd(n, d); return { n: n / g, d: d / g }; };
const add = (a: Rational, b: Rational) => norm(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Rational, b: Rational) => norm(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Rational, b: Rational) => norm(a.n * b.n, a.d * b.d);
const div = (a: Rational, b: Rational) => norm(a.n * b.d, a.d * b.n);
function fromDecimal(text: string): Rational {
  const [int, frac = ''] = text.split('.');
  return norm(BigInt((int || '0') + frac), 10n ** BigInt(frac.length));
}
function toDecimal(r: Rational, places = 10): string {
  const neg = r.n < 0n; const n = neg ? -r.n : r.n;
  const scale = 10n ** BigInt(places);
  const scaled = (n * scale * 2n + r.d) / (2n * r.d); // round half up
  const int = scaled / scale; let frac = (scaled % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return `${neg && scaled !== 0n ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

/**
 * Build 309: clock times and durations written H:MM ("16:25 + 2:35", "11:30 + 0:45", "17:10 - 9:45"). Each H:MM becomes
 * minutes, the expression is evaluated exactly, and a whole-minute result is written back as H:MM (a time of day past
 * midnight wraps, and says so). Master suite v2: the calculator refused "16:25 + 2:35", the model split hours and minutes
 * and answered 19:25 (Gemma alone: 19:00). Anything that is not whole minutes is returned as minutes.
 */
const CLOCK = /(\d{1,3}):([0-5]\d)(?!\d)/g;
export function evaluateClockExpression(expression: string): string | null {
  if (!/\d:[0-5]\d/.test(expression)) return null;
  const minutesExpression = expression.replace(CLOCK, (_m, h: string, mm: string) => `(${Number(h) * 60 + Number(mm)})`);
  const minutes = Number(evaluateNumeric(minutesExpression));
  if (!Number.isFinite(minutes)) throw new Error('the clock expression has no finite result');
  if (!Number.isInteger(minutes)) return `${minutes} minutes`;
  const sign = minutes < 0 ? '-' : '';
  const abs = Math.abs(minutes);
  const hhmm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const wrapped = !sign && abs >= 24 * 60 ? ` (${hhmm(abs % (24 * 60))} on a 24-hour clock, ${Math.floor(abs / (24 * 60)) === 1 ? '1 day' : `${Math.floor(abs / (24 * 60))} days`} later)` : '';
  return `${sign}${hhmm(abs)}${wrapped}`;
}

/**
 * Build 311: the result of `calculate` is a bare number. Holdout 2026-12-09: "10000 / 1000 = 10" was reported as "10 megabytes"
 * for a question that wanted gigabytes, because nothing said the unit had changed. A plain-number result now says it has no
 * unit, so the reply names the unit the question asks for. Clock results (H:MM) carry their own form and get no note.
 */
export const CALCULATION_UNIT_NOTE = ' (no unit: name the unit the question asks for)';
export function calculationUnitNote(expression: string): string {
  return /\d:[0-5]\d/.test(expression) ? '' : CALCULATION_UNIT_NOTE;
}

/** "4*60+20 + 8*60+25" adds up pieces of time, and its result is a bare number: 1615 seconds went onto a page as "26 h 55 min" (31 December 2026). Both readings, for the model; the reply never carries it. */
export const SIXTIES_NOTE = / \(if these are pieces of time: [^()]*\)/g;
export function sixtiesNote(expression: string, result: number): string {
  if ((expression.match(/\d\s*\*\s*60\s*\+\s*[0-5]?\d(?![\d.]|\s*\*)/g) ?? []).length < 2 || !Number.isInteger(result) || result < 60 || result > 1_000_000) return '';
  const two = (n: number) => String(n).padStart(2, '0'); const h = Math.floor(result / 3600), m = Math.floor((result % 3600) / 60);
  return ` (if these are pieces of time: from minutes*60 + seconds, ${result} seconds = ${h ? `${h} h ` : ''}${m} min ${result % 60} s, written ${h ? `${h}:${two(m)}` : m}:${two(result % 60)}; from hours*60 + minutes, ${result} minutes = ${Math.floor(result / 60)} h ${result % 60} min)`;
}

/**
 * Numbers as people write them, put in the one form: "40.013,44", "40.013.44" and "1,250.00" have one reading. "1,250" alone has two
 * (1250 or 1.25) and is asked about; "1.250" is read with a decimal point, as the tool says.
 */
function plainNumbers(expression: string): string {
  return expression.replace(/\d[\d.,]*\d/g, (raw) => {
    if (!raw.includes(',') && (raw.match(/\./g) ?? []).length < 2) return raw;
    const m = /^(\d{1,3}(?:([.,])\d{3})(?:\2\d{3})*)(?:([.,])(\d{1,2}))?$/.exec(raw);
    if (m && (m[3] || (raw.match(/[.,]/g) ?? []).length > 1)) return `${m[1].replace(/[.,]/g, '')}${m[4] ? `.${m[4]}` : ''}`;
    if (/^\d+,\d{1,2}$/.test(raw)) return raw.replace(',', '.');
    throw new Error(`"${raw}" can be read in two ways; write it without separators and with a dot for the decimals, for example "1250" or "1.25"`);
  });
}

/** Splits at the separators that stand outside of parentheses. */
function splitAt(list: string, separates: (at: number) => boolean): string[] {
  const out = ['']; let depth = 0;
  for (let i = 0; i < list.length; i += 1) { const ch = list[i]; if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (depth === 0 && separates(i)) out.push(''); else out[out.length - 1] += ch; }
  return out;
}
/**
 * The values of a call. "sum(1,2)" separates with the comma alone. Where the values stand apart, by ";" or by a comma with a space, a comma inside a
 * number belongs to it: "sum(1,250.00, 2,040.00)" gave 293 without a word (found by Pandesh in its own code, 30 December 2026). "sum(1,2, 3)" has two
 * readings and is asked about.
 */
const GROUPED = /(?<!\d)\d{1,3}(?:(?:,\d{3})+\.\d|(?:,\d{3}){2,}(?!\d))/;
function parts(list: string): string[] {
  const semicolons = splitAt(list, (i) => list[i] === ';'); if (semicolons.length > 1) return semicolons;
  const apart = splitAt(list, (i) => list[i] === ',' && /\s/.test(list[i + 1] ?? '')); if (apart.length < 2) return splitAt(list, (i) => list[i] === ',');
  const unclear = apart.find((p) => splitAt(p, (i) => p[i] === ',').length > 1 && !GROUPED.test(p));
  if (unclear) throw new Error(`"${unclear.trim()}" can be read in two ways; put a space after every comma that separates two values, and write numbers with a dot for the decimals`);
  return apart;
}

const NAMED: Record<string, (values: string[]) => string> = {
  min: (v) => v.reduce((a, b) => (sign(a, b) <= 0 ? a : b)), max: (v) => v.reduce((a, b) => (sign(a, b) >= 0 ? a : b)),
  sum: (v) => evaluateNumeric(v.map((x) => `(${x})`).join('+')), abs: (v) => v[0].replace(/^-/, ''),
  round: (v) => { const n = Number(v[1] ?? 0); if (!Number.isInteger(n) || n < 0 || n > 10) throw new Error('round() takes 0 to 10 decimals'); return toDecimal(readDecimal(v[0]), n); },
};
/** Geometry has no exact decimal value: twelve decimals of what the machine works out. Angles in radians, as in every program. */
const inexact = (fn: (...n: number[]) => number) => (v: string[]): string => {
  const r = fn(...v.map(Number)); if (!Number.isFinite(r) || Math.abs(r) >= 1e21) throw new Error('this has no value');
  return r.toFixed(12).replace(/\.?0+$/, '').replace(/^-0$/, '0');
};
Object.assign(NAMED, {
  sqrt: inexact(Math.sqrt), sin: inexact(Math.sin), cos: inexact(Math.cos), tan: inexact(Math.tan), asin: inexact(Math.asin), acos: inexact(Math.acos), atan: inexact(Math.atan),
  atan2: inexact(Math.atan2), hypot: inexact(Math.hypot), pow: inexact(Math.pow), radians: inexact((d) => d * Math.PI / 180), degrees: inexact((r) => r * 180 / Math.PI),
});
const CALLED = /\b(?:math\.)?(min|max|sum|abs|round|sqrt|sin|cos|tan|asin|acos|atan2|atan|hypot|pow|radians|degrees)\s*\(/i;
const readDecimal = (text: string): Rational => { const r = fromDecimal(text.replace(/^-/, '')); return text.startsWith('-') ? norm(-r.n, r.d) : r; };
const sign = (a: string, b: string): number => { const d = sub(readDecimal(a), readDecimal(b)); return d.n < 0n ? -1 : d.n > 0n ? 1 : 0; };

/**
 * Evaluates + - * / % ( ) over decimal numbers exactly, min max sum abs round, H:MM clock times and durations, and a comparison
 * ("7990 < 8450", "28 % 4 = 0") to true or false. Throws on anything else.
 */
export function evaluateExpression(expression: string): string {
  const text = expression.replace(/["'`“”]/g, '').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/≠/g, '!=').replace(/\s*=\s*\??\s*$/, '').trim();
  const joined = text.split(/\s+and\s+|&&/i);
  const compared = joined.map((part) => /^([^<>=!]+)(<=|>=|!=|==?|<|>)([^<>=!]+)$/.exec(part));
  if (compared.every(Boolean)) {
    return String(compared.every((c) => {
      const minutes = (s: string) => plainExpression(s.replace(CLOCK, (_m, h: string, mm: string) => `(${Number(h) * 60 + Number(mm)})`));
      const d = sign(minutes(c![1]), minutes(c![3]));
      return { '<': d < 0, '>': d > 0, '<=': d <= 0, '>=': d >= 0, '!=': d !== 0 }[c![2]] ?? d === 0;
    }));
  }
  return evaluateClockExpression(text) ?? plainExpression(text);
}

function plainExpression(expression: string): string {
  let text = expression.replace(/\b(?:math\.)?pi\b|π/gi, '3.14159265358979');
  for (let i = 0; i < 40; i += 1) {
    const call = CALLED.exec(text);
    if (!call) break;
    let depth = 1; let end = call.index + call[0].length;
    while (end < text.length && depth > 0) { if (text[end] === '(') depth += 1; if (text[end] === ')') depth -= 1; end += 1; }
    if (depth) throw new Error('missing )');
    text = `${text.slice(0, call.index)}(${NAMED[call[1].toLowerCase()](parts(text.slice(call.index + call[0].length, end - 1)).map((p) => plainExpression(p.trim())))})${text.slice(end)}`;
  }
  return evaluateNumeric(plainNumbers(text));
}

function evaluateNumeric(expression: string): string {
  const src = expression.replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\s+/g, '').replace(/\*\*/g, '^');
  if (!src || /[^0-9.+\-*/%()^]/.test(src)) throw new Error('only numbers, + - * / % ^, parentheses, min, max, sum, abs, round, sqrt, sin, cos, tan (radians), radians, pi and < > = are allowed, for example "(1250 + 340.50) * 2"');
  let i = 0;
  const peek = () => src[i];
  function number(): Rational {
    const m = /^\d+(?:\.\d+)?|^\.\d+/.exec(src.slice(i));
    if (!m) throw new Error(`expected a number at position ${i + 1}`);
    i += m[0].length;
    return fromDecimal(m[0].startsWith('.') ? `0${m[0]}` : m[0]);
  }
  function factor(): Rational {
    if (peek() === '-') { i += 1; const f = factor(); return norm(-f.n, f.d); }
    if (peek() === '+') { i += 1; return factor(); }
    const base = atom(); if (peek() !== '^') return base;
    i += 1; const to = factor(); const n = Number(to.n) / Number(to.d);
    if (!Number.isInteger(n) || n < 0 || n > 64) return readDecimal(NAMED.pow([toDecimal(base), toDecimal(to)]));
    let v: Rational = { n: 1n, d: 1n }; for (let k = 0; k < n; k += 1) v = mul(v, base); return v;
  }
  function atom(): Rational {
    if (peek() === '(') { i += 1; const v = expr(); if (peek() !== ')') throw new Error('missing )'); i += 1; return v; }
    return number();
  }
  function term(): Rational {
    let v = factor();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = src[i++];
      // "2028 % 4" is the remainder; a % with nothing to divide by is a percentage, which has more than one reading here.
      if (op === '%' && !/[\d.(]/.test(peek() ?? '')) throw new Error('write a percentage as a division, for example "250 * 19 / 100"');
      const r = factor();
      if (op !== '%') { v = op === '*' ? mul(v, r) : div(v, r); continue; }
      const q = div(v, r); let whole = q.n / q.d; if (q.n < 0n && whole * q.d !== q.n) whole -= 1n;
      v = sub(v, mul({ n: whole, d: 1n }, r));
    }
    return v;
  }
  function expr(): Rational {
    let v = term();
    while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = term(); v = op === '+' ? add(v, r) : sub(v, r); }
    return v;
  }
  const value = expr();
  if (i !== src.length) throw new Error(`unexpected "${src[i]}" at position ${i + 1}`);
  return toDecimal(value);
}

// ── Amounts in prose ────────────────────────────────────────────────────────
const CURRENCY = String.raw`(?:€|EUR|eur|\$|USD|£|GBP|CHF|₹|INR)`;
const NUMBER = String.raw`\d{1,3}(?:[.,\s]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const AMOUNT = new RegExp(String.raw`(${CURRENCY})\s?(${NUMBER})|(${NUMBER})\s?(${CURRENCY})`, 'g');

export interface ParsedAmount { raw: string; numberText: string; value: Rational; currency: string; index: number }

function currencyKey(c: string): string {
  return ({ '€': 'EUR', eur: 'EUR', '$': 'USD', '£': 'GBP', '₹': 'INR' } as Record<string, string>)[c] ?? c.toUpperCase();
}

/** "1,250.00", "1.250,00", "389,90", "23.45", "2 040" → exact value. */
export function parseAmountNumber(text: string): Rational {
  const t = text.replace(/\s/g, '');
  const lastComma = t.lastIndexOf(','); const lastDot = t.lastIndexOf('.');
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = /,\d{1,2}$/.test(t) ? t.replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.') : t.replace(/,/g, '');
  } else if (lastDot >= 0) {
    normalized = /\.\d{3}$/.test(t) && !/\.\d{1,2}$/.test(t) ? t.replace(/\./g, '') : t;
  } else normalized = t;
  return fromDecimal(normalized);
}

export function amountsIn(line: string): ParsedAmount[] {
  const out: ParsedAmount[] = [];
  for (const m of line.matchAll(AMOUNT)) {
    const numberText = m[2] ?? m[3];
    out.push({ raw: m[0], numberText, value: parseAmountNumber(numberText), currency: currencyKey(m[1] ?? m[4]), index: m.index ?? 0 });
  }
  return out;
}

/** Writes `value` in the same style as `like` (decimal separator, thousands separator, decimals). */
function formatLike(value: Rational, like: string): string {
  const usesCommaDecimal = /,\d{1,2}$/.test(like.replace(/\s/g, '')) && !/\.\d{1,2}$/.test(like);
  const decimals = (/[.,](\d{1,2})$/.exec(like.replace(/\s/g, ''))?.[1].length) ?? 0;
  const fixed = toDecimal(value, Math.max(decimals, 2));
  let [int, frac = ''] = fixed.split('.');
  frac = frac.padEnd(decimals, '0').slice(0, Math.max(decimals, frac.length > 2 ? 2 : frac.length));
  if (decimals === 0 && frac && /^0+$/.test(frac)) frac = '';
  const thousandsSep = usesCommaDecimal ? (/\./.test(like) ? '.' : '') : (/,/.test(like) ? ',' : '');
  if (thousandsSep) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  const fracOut = decimals ? frac.padEnd(decimals, '0').slice(0, decimals) : frac;
  return fracOut ? `${int}${usesCommaDecimal ? ',' : '.'}${fracOut}` : int;
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;
const TOTAL_LINE = /\b(?:total|sum|altogether|in\s+total|overall|grand\s+total|insgesamt|gesamt(?:summe|betrag)?|summe)\b/i;
const NOT_A_SUM = /\b(?:profit|net|margin|balance|difference|remaining|left|average|mean|per\b|each|unit|rate|vat|tax|discount|saving|change|minus|less)\b/i;

/** A line of the list that is not a part of the total: what came in, a price per piece, an estimate, a calculation. */
const NOT_A_PART = /\b(?:revenue|income|turnover|sales|price|paid|budget|deposit|refund|between|approx\w*|about|roughly|around|einnahmen|umsatz|preis)\b|[~≈×*=]|(?:€|\$|£)\s?\d[\d.,]*\s*(?:-|–|to|bis)\s*\d|\d\s*(?:-|–|to|bis)\s*\d[\d.,]*\s*(?:€|\$|£|EUR|USD)|(?:€|EUR|\d)\s*\/\s*[a-z]/i;

/** A line that comes again and again, or a total over a span of time: then the total is a multiplication, not the sum of the lines. */
const COMES_AGAIN = /^\W*(?:monthly|weekly|daily|yearly|annual(?:ly)?|quarterly|(?:per|each|every|a)\s+(?:day|week|month|quarter|year)|instal?ments?|monatlich\p{L}*|wöchentlich\p{L}*|täglich\p{L}*|jährlich\p{L}*|(?:pro|je|jeden?)\s+(?:tag|woche|monat|quartal|jahr)|(?:monats)?raten?)(?!\p{L})/iu;
const OVER_TIME = /(?<!\p{L})(?:over|after|for|across|über|nach|für|in)\s+(?:the\s+|die\s+)?(?:\d+|two|three|four|five|ten|zwei|drei|vier|fünf|zehn)\s*(?:days?|weeks?|months?|years?|tagen?|wochen|monaten?|jahren?)(?!\p{L})/iu;
/**
 * Whoever adds wrong is near. A stated total that is not even half or more than twice the sum stands for something else: "Upfront 1,500,
 * Monthly 249, Total over 48 months 13,452" was right and was "corrected" to 1,749 (29 December 2026).
 */
const farOff = (sum: Rational, stated: Rational): boolean => { const a = Number(toDecimal(sum)); const b = Number(toDecimal(stated)); return !(a > 0 && b > 0) || a / b > 2 || b / a > 2; };

export interface TotalCorrection { stated: string; computed: string; items: string[] }

/**
 * Re-adds every list of single-amount items that is directly followed (within two lines) by a "total" line holding one
 * amount in the same currency, and corrects the stated total when it differs. It speaks only when every line of the list is
 * plainly a part of that total. One line it cannot place makes the whole list none of its business: it used to leave such a line
 * out and "corrected" right totals to wrong ones (3 of 3 in a measured run, 22 Dec 2026: revenue and unit price added up as costs).
 * The same when the total stands under several parts: food 93, drinks 44, extras 63 and "Total: €200" became "Total: €63", the last
 * part alone (packaged app, 27 Dec 2026). So any amount above that is in a table, a heading or a list without a total of its own, and
 * the total is left as it is.
 */
const HEADING = /^\s*(?:#{1,6}\s|\*\*|__)|:\s*$/;
/** A table with one amount per line and one total at its end. Any other line for a sum, a price per piece or a cell with more in it: none of its business. */
function correctTable(lines: string[], from: number, to: number): TotalCorrection[] {
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const rows = lines.slice(from, to).map((l, k) => ({ at: from + k, cells: cells(l) }));
  if (rows.length < 5 || !/^[\s:|-]+$/.test(lines[from + 1])) return [];
  const head = rows[0].cells; const body = rows.slice(2, -1); const last = rows[rows.length - 1];
  const isSum = (r: { cells: string[] }) => TOTAL_LINE.test(r.cells.join(' ')) || /\bsubtotal|zwischensumme\b/i.test(r.cells.join(' '));
  if (!isSum(last) || NOT_A_SUM.test(last.cells.join(' ')) || body.some((r) => isSum(r) || NOT_A_SUM.test(r.cells.join(' ')) || r.cells.length !== head.length || COMES_AGAIN.test(r.cells[0])) || last.cells.length !== head.length || OVER_TIME.test(last.cells[0])) return [];
  const out: TotalCorrection[] = [];
  head.forEach((name, c) => {
    if (NOT_A_SUM.test(name) || /\b(?:unit|piece|stück|einzel\w*|qty|quantity|menge)\b/i.test(name)) return;
    const only = (cell: string): ParsedAmount | null => { const t = cell.replace(/[*_`]/g, ''); const a = amountsIn(t); return a.length === 1 && t.replace(a[0].raw, '').trim() === '' ? a[0] : null; };
    const parts = body.map((r) => only(r.cells[c])); const stated = only(last.cells[c]);
    if (!stated || parts.length < 2 || parts.some((p) => !p || p.currency !== stated.currency)) return;
    const sum = parts.reduce((acc, p) => add(acc, p!.value), { n: 0n, d: 1n } as Rational); const diff = sub(sum, stated.value);
    // Rounded lines may be a few cents off.
    if (Math.abs(Number(toDecimal(diff))) <= 0.01 * parts.length || farOff(sum, stated.value)) return;
    const fixed = stated.raw.replace(stated.numberText, formatLike(sum, stated.numberText));
    lines[last.at] = lines[last.at].replace(new RegExp(`${stated.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!.*${stated.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`), fixed);
    out.push({ stated: stated.raw, computed: fixed, items: parts.map((p) => p!.raw) });
  });
  return out;
}

const plain = (line: string) => line.replace(/\*\*|__|`/g, '');
export function checkStatedTotals(reply: string): { text: string; corrections: TotalCorrection[] } {
  const lines = reply.split('\n');
  const corrections: TotalCorrection[] = [];
  let inFence = false;
  let run: Array<{ amount: ParsedAmount }> = [];
  let sinceRun = 0; let unclear = false; let otherParts = false;
  // The sums of the lists above that had no total of their own; null once something stood there that cannot be placed.
  let parts: Rational[] | null = []; let doubt: string | null = null;
  const total = (of: typeof run) => of.reduce((acc, r) => add(acc, r.amount.value), { n: 0n, d: 1n } as Rational);
  const drop = () => { if (run.length || unclear) otherParts = true; if (unclear) parts = null; else if (run.length) parts?.push(total(run)); run = []; unclear = false; };
  for (let i = 0; i < lines.length; i += 1) if (/^\s*\|/.test(lines[i])) { let end = i; while (end < lines.length && /^\s*\|/.test(lines[end])) end += 1; corrections.push(...correctTable(lines, i, end)); i = end; }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inFence = !inFence; drop(); continue; }
    if (inFence || /^\s*\|/.test(line)) { drop(); if (/\d/.test(line)) { otherParts = true; parts = null; } continue; }
    const amounts = amountsIn(line);
    const isTotal = TOTAL_LINE.test(line) && !NOT_A_SUM.test(line);
    if (isTotal && amounts.length === 1 && !NOT_A_PART.test(plain(line).replace(LIST_ITEM, '')) && run.length >= 2 && !unclear && !otherParts && sinceRun <= 2) {
      const stated = amounts[amounts.length - 1];
      const currency = run[0].amount.currency;
      if (run.every((r) => r.amount.currency === currency) && stated.currency === currency) {
        const sum = run.reduce((acc, r) => add(acc, r.amount.value), { n: 0n, d: 1n } as Rational);
        const diff = sub(sum, stated.value);
        if (diff.n !== 0n && !farOff(sum, stated.value) && !OVER_TIME.test(plain(line))) {
          const fixedNumber = formatLike(sum, stated.numberText);
          const fixedRaw = stated.raw.replace(stated.numberText, fixedNumber);
          lines[i] = line.slice(0, stated.index) + fixedRaw + line.slice(stated.index + stated.raw.length);
          corrections.push({ stated: stated.raw, computed: fixedRaw, items: run.map((r) => r.amount.raw) });
        }
      }
      run = []; unclear = false;
      continue;
    }
    // One total under several lists: it may stand for all of them or for the last ones. When it is none of these, it is said, not changed.
    if (isTotal && amounts.length === 1 && otherParts && parts?.length && run.length && !unclear && sinceRun <= 2 && !NOT_A_PART.test(plain(line).replace(LIST_ITEM, '')) && run.every((r) => r.amount.currency === amounts[0].currency)) {
      const sums: Rational[] = []; let sum = total(run); sums.push(sum); for (const p of [...parts].reverse()) { sum = add(sum, p); sums.push(sum); }
      if (!sums.some((s) => sub(s, amounts[0].value).n === 0n) && !farOff(sum, amounts[0].value) && !OVER_TIME.test(plain(line))) doubt = `the lists above add up to ${amounts[0].raw.replace(amounts[0].numberText, formatLike(sum, amounts[0].numberText))}, not ${amounts[0].raw}`;
      run = []; parts = null; continue;
    }
    if (LIST_ITEM.test(line)) {
      // A list that starts after other text is a new one.
      if (sinceRun > 0) drop();
      sinceRun = 0;
      const text = plain(line).replace(LIST_ITEM, '');
      if (amounts.length === 1 && !TOTAL_LINE.test(line) && !NOT_A_SUM.test(text) && !NOT_A_PART.test(text) && !COMES_AGAIN.test(text)) run.push({ amount: amounts[0] });
      else if (amounts.length || /\d/.test(text)) unclear = true;
      continue;
    }
    if (HEADING.test(line) && amounts.length) { otherParts = true; parts = null; }
    if ((run.length || unclear) && line.trim()) {
      sinceRun += 1;
      if (sinceRun > 2) drop();
    }
  }
  if (!corrections.length) return { text: doubt ? `${reply.trimEnd()}\n\n**Checked by Pandesh:** ${doubt}.` : reply, corrections };
  const note = corrections.map((c) => `the reply stated ${c.stated}, but ${c.items.join(' + ')} = ${c.computed}`).join('; ');
  return { text: `${lines.join('\n').trimEnd()}\n\n**Corrected by Pandesh:** ${note} (added up exactly by Pandesh, not by the model).`, corrections };
}
