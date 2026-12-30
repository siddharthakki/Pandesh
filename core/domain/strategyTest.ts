/**
 * A trading rule against simply holding the same thing, on past daily prices. Built so that it cannot flatter:
 * - A day's rule sees closing prices up to that day only, and is carried out at the NEXT day's opening price (its close when the file has none).
 * - Every purchase and sale pays its cost. Gains are taxed when they are made, losses are carried forward; holding is taxed once, at the end.
 * - The last part of the prices is judged on its own, the settings beside the chosen ones are tried as well, and the same days in the market are
 *   moved to other dates: a rule that is no better than most of these had luck.
 * It calculates. It buys nothing and predicts nothing.
 */
import { FUND_FREE_PERCENT, MoneyInputError, SAVER_ALLOWANCE, type FundKind } from './germanMoney';

export interface Price { day: string; open: number | null; close: number }
export const STRATEGY_RULES = ['average_cross', 'above_average', 'breakout', 'momentum', 'rsi'] as const;
export type StrategyRule = (typeof STRATEGY_RULES)[number];
/** What the two settings of a rule mean, and what they are when left out. */
export const RULE_SETTINGS: Record<StrategyRule, { a: string; b: string | null; defaults: [number, number]; says: (a: number, b: number) => string }> = {
  average_cross: { a: 'days of the short average', b: 'days of the long average', defaults: [50, 200], says: (a, b) => `in while the ${a}-day average is above the ${b}-day average` },
  above_average: { a: 'days of the average', b: null, defaults: [200, 0], says: (a) => `in while the price is above its ${a}-day average` },
  breakout: { a: 'days for the high to buy', b: 'days for the low to sell', defaults: [55, 20], says: (a, b) => `in at a new ${a}-day high, out at a new ${b}-day low` },
  momentum: { a: 'days to look back', b: null, defaults: [252, 0], says: (a) => `in while the price is higher than ${a} trading days ago` },
  rsi: { a: 'buy when the 14-day RSI is below', b: 'sell when it is above', defaults: [30, 55], says: (a, b) => `in when the 14-day RSI falls below ${a}, out when it rises above ${b}` },
};
const TAX = 0.26375;
const DAYS_A_YEAR = 365.25;

/** `german`: the file writes its decimals with a comma, so "1.300" in it is thirteen hundred. */
function amountOf(raw: string, german = false): number | null {
  let s = raw.replace(/["'\s€$£]/g, '');
  if (german && /^\d{1,3}(?:\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); else if (/^-?\d{1,3}(?:\.\d{3})*,\d+$/.test(s) || /^-?\d+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); else s = s.replace(/,(?=\d{3}(?:\D|$))/g, '');
  const n = Number(s); return s && Number.isFinite(n) && n > 0 ? n : null;
}
function dayOf(raw: string): string | null {
  const s = raw.replace(/["']/g, '').trim(); const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s); if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s); return de ? `${de[3]}-${de[2].padStart(2, '0')}-${de[1].padStart(2, '0')}` : null;
}
const cells = (line: string, sep: string): string[] => { const out: string[] = []; let cur = '', quoted = false; for (const ch of line) { if (ch === '"') quoted = !quoted; else if (ch === sep && !quoted) { out.push(cur); cur = ''; } else cur += ch; } return [...out, cur]; };

/** Daily prices from a CSV of a broker or price site: a date column and a close, German or English headings and numbers, any order. */
export function readPrices(csv: string): { prices: Price[]; unread: number } {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const at = lines.findIndex((l) => /\b(?:date|datum|day|tag)\b/i.test(l) && /close|schluss|kurs|price|last|zuletzt/i.test(l));
  if (at < 0) throw new MoneyInputError('the file has no heading with a date and a closing price (for example "Date,Open,Close" or "Datum;Schlusskurs")');
  const sep = [';', '\t', ','].sort((x, y) => lines[at].split(y).length - lines[at].split(x).length)[0];
  const head = cells(lines[at], sep).map((h) => h.trim().toLowerCase()); const find = (...res: RegExp[]) => { for (const re of res) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) return i; } return -1; };
  const iDay = find(/^(?:date|datum|day|tag)\b/), iAdj = find(/^adj/), iClose = iAdj >= 0 ? iAdj : find(/^(?:close|schluss|zuletzt|last)/, /kurs|price/), iRaw = find(/^close/), iOpen = find(/^(?:open|eröffnung|erster|erö)/);
  if (iDay < 0 || iClose < 0) throw new MoneyInputError('the file has no column with a date or none with a closing price');
  // Read from the cells, not from the lines: in "2025-01-03,12.500" the comma separates. Three digits after a comma say nothing ("1,250" is English too).
  const german = lines.slice(at + 1).some((l) => cells(l, sep).some((c) => /^-?(?:\d+|\d{1,3}(?:\.\d{3})+),(?:\d{1,2}|\d{4,})$/.test(c.replace(/["'\s€$£]/g, ''))));
  const byDay = new Map<string, Price>(); let unread = 0;
  for (const line of lines.slice(at + 1)) {
    const c = cells(line, sep); const day = dayOf(c[iDay] ?? ''); const close = amountOf(c[iClose] ?? '', german);
    if (!day || close === null) { unread += 1; continue; }
    // With an adjusted close the opening price is adjusted by the same factor: a dividend or a split is no gain of the rule.
    const raw = iAdj >= 0 && iRaw >= 0 ? amountOf(c[iRaw] ?? '', german) : null; const open = iOpen >= 0 ? amountOf(c[iOpen] ?? '', german) : null;
    byDay.set(day, { day, open: open === null || (iAdj >= 0 && raw === null) ? null : raw ? open * close / raw : open, close });
  }
  return { prices: [...byDay.values()].sort((x, y) => (x.day < y.day ? -1 : 1)), unread };
}

/** For each day whether the rule wants to be in, from the closes up to and including that day. Null while it has too few of them. */
export function wants(prices: readonly Price[], rule: StrategyRule, a: number, b: number): Array<boolean | null> {
  const c = prices.map((p) => p.close); const n = c.length; const out: Array<boolean | null> = new Array(n).fill(null);
  const sums = [0]; for (const x of c) sums.push(sums[sums.length - 1] + x); const mean = (i: number, d: number) => (i + 1 >= d ? (sums[i + 1] - sums[i + 1 - d]) / d : null);
  if (rule === 'average_cross') for (let i = 0; i < n; i += 1) { const x = mean(i, a), y = mean(i, b); out[i] = x === null || y === null ? null : x > y; }
  if (rule === 'above_average') for (let i = 0; i < n; i += 1) { const x = mean(i, a); out[i] = x === null ? null : c[i] > x; }
  if (rule === 'momentum') for (let i = a; i < n; i += 1) out[i] = c[i] > c[i - a];
  if (rule === 'breakout') { let on = false; const need = Math.max(a, b); for (let i = need; i < n; i += 1) { if (!on && c[i] > Math.max(...c.slice(i - a, i))) on = true; else if (on && c[i] < Math.min(...c.slice(i - b, i))) on = false; out[i] = on; } }
  if (rule === 'rsi') {
    let up = 0, down = 0, on = false; const N = 14;
    for (let i = 1; i < n; i += 1) {
      const d = c[i] - c[i - 1]; const u = Math.max(d, 0), w = Math.max(-d, 0);
      if (i <= N) { up += u / N; down += w / N; } else { up = (up * (N - 1) + u) / N; down = (down * (N - 1) + w) / N; }
      if (i < N) continue;
      const rsi = down === 0 ? 100 : 100 - 100 / (1 + up / down); if (!on && rsi < a) on = true; else if (on && rsi > b) on = false; out[i] = on;
    }
  }
  return out;
}

/** `end` is the money at the end, with everything sold and the tax of the run paid. */
export interface Run { end: number; worstFall: number; trades: number; won: number; daysIn: number; days: number; from: string; to: string }
interface Costs { costPercent: number; fee: number; capital: number; taxable: number }

/** Carries the wishes out: what is wanted at the close of a day happens at the next opening. The first day of the span is its first purchase at the earliest. */
export function carryOut(prices: readonly Price[], want: ReadonlyArray<boolean | null>, from: number, k: Costs): Run {
  let cash = k.capital, pieces = 0, paid = 0, top = k.capital, worstFall = 0, trades = 0, won = 0, daysIn = 0;
  let pot = 0, free = SAVER_ALLOWANCE, year = prices[from].day.slice(0, 4), tax = 0;
  const gain = (g: number) => {
    const part = g * k.taxable; if (part <= 0) { pot += -part; return; }
    let left = part; const fromPot = Math.min(pot, left); pot -= fromPot; left -= fromPot; const fromFree = Math.min(free, left); free -= fromFree; left -= fromFree; tax += left * TAX;
  };
  const sell = (price: number) => { const got = pieces * price * (1 - k.costPercent / 100) - k.fee; gain(got - paid); trades += 1; if (got > paid) won += 1; cash += got; pieces = 0; paid = 0; };
  for (let i = from; i < prices.length; i += 1) {
    const p = prices[i]; if (p.day.slice(0, 4) !== year) { year = p.day.slice(0, 4); free = SAVER_ALLOWANCE; }
    const wish = i > 0 ? want[i - 1] : null; const price = p.open ?? p.close;
    if (wish === true && pieces === 0 && cash > k.fee) { paid = cash; pieces = (cash - k.fee) * (1 - k.costPercent / 100) / price; cash = 0; }
    else if (wish === false && pieces > 0) { const before = tax; sell(price); cash -= tax - before; }
    if (pieces > 0) daysIn += 1;
    const worth = cash + pieces * p.close; top = Math.max(top, worth); worstFall = Math.max(worstFall, 1 - worth / top);
  }
  const last = prices[prices.length - 1]; const before = tax; if (pieces > 0) sell(last.close);
  return { end: cash - (tax - before), worstFall, trades, won, daysIn, days: prices.length - from, from: prices[from].day, to: last.day };
}

export interface StrategyInput { rule: StrategyRule; a?: number; b?: number; costPercent?: number; fee?: number; capital?: number; fund?: FundKind }
export interface StrategyResult {
  rule: Run; hold: Run; /** The same two without any tax. */ ruleUntaxed: number; holdUntaxed: number; laterRule: Run; laterHold: Run; beside: { tried: number; betterThanHolding: number; best: number; worst: number };
  /** Share of the shifted copies (same days in the market, other dates) that ended at least as well. */
  luck: number; a: number; b: number; years: number; says: string;
}

export function testStrategy(prices: readonly Price[], input: StrategyInput): StrategyResult {
  const spec = RULE_SETTINGS[input.rule]; if (!spec) throw new MoneyInputError(`rule must be one of ${STRATEGY_RULES.join(', ')}`);
  const whole = (v: number | undefined, d: number, what: string, min: number, max: number) => { const x = v ?? d; if (!Number.isInteger(x) || x < min || x > max) throw new MoneyInputError(`${what} must be a whole number from ${min} to ${max}`); return x; };
  const isRsi = input.rule === 'rsi'; const a = whole(input.a, spec.defaults[0], `setting_a (${spec.a})`, isRsi ? 1 : 2, isRsi ? 99 : 500); const b = spec.b ? whole(input.b, spec.defaults[1], `setting_b (${spec.b})`, isRsi ? 1 : 2, isRsi ? 99 : 500) : 0;
  if (input.rule === 'average_cross' && a >= b) throw new MoneyInputError('the short average (setting_a) must have fewer days than the long one (setting_b)');
  if (isRsi && a >= b) throw new MoneyInputError('the RSI to buy at (setting_a) must be below the one to sell at (setting_b)');
  const costPercent = input.costPercent ?? 0.1, fee = input.fee ?? 0, capital = input.capital ?? 10_000;
  if (!(costPercent >= 0 && costPercent <= 5) || !(fee >= 0) || !(capital > 0) || fee * 20 > capital) throw new MoneyInputError('cost_percent must be from 0 to 5, and amount and fee must fit together');
  const freePart = FUND_FREE_PERCENT[input.fund ?? 'none']; if (freePart === undefined) throw new MoneyInputError(`fund must be one of ${Object.keys(FUND_FREE_PERCENT).join(', ')}`);
  const k: Costs = { costPercent, fee, capital, taxable: 1 - freePart / 100 };
  const want = wants(prices, input.rule, a, b); const start = want.findIndex((w) => w !== null) + 1;
  if (start < 1 || prices.length - start < 250) throw new MoneyInputError(`the file has ${prices.length} days; this rule needs ${start < 1 ? 'more' : `${start - 1} to begin with`}, and a year after them at the least`);
  const always = prices.map(() => true); const later = start + Math.floor((prices.length - start) * 0.7);
  const rule = carryOut(prices, want, start, k), hold = carryOut(prices, always, start, k);
  const near = (x: number, f: number) => Math.max(2, Math.round(x * f)); const seen = new Set([`${a}/${b}`]); const ends: number[] = [];
  for (const fa of [0.7, 0.85, 1, 1.15, 1.3]) for (const fb of spec.b ? [0.7, 0.85, 1, 1.15, 1.3] : [1]) {
    const x = near(a, fa), y = spec.b ? near(b, fb) : 0; const id = `${x}/${y}`; if (seen.has(id) || (spec.b && input.rule !== 'breakout' && x >= y) || (isRsi && y > 99)) continue; seen.add(id);
    const w = wants(prices, input.rule, x, y); if (w.findIndex((v) => v !== null) + 1 > start) for (let i = 0; i < w.length; i += 1) w[i] ??= false;
    ends.push(carryOut(prices, w, start, k).end);
  }
  // The same wishes, moved in a circle over the same span. No chance numbers: the same file gives the same answer.
  const span = want.slice(start - 1, prices.length - 1).map((w) => w === true); let asGood = 0, shifts = 0; const step = Math.max(1, Math.floor(span.length / 200));
  for (let s = step; s < span.length; s += step) { const moved = [...want]; for (let i = 0; i < span.length; i += 1) moved[start - 1 + i] = span[(i + s) % span.length]; shifts += 1; if (carryOut(prices, moved, start, k).end >= rule.end) asGood += 1; }
  return {
    rule, hold, ruleUntaxed: carryOut(prices, want, start, { ...k, taxable: 0 }).end, holdUntaxed: carryOut(prices, always, start, { ...k, taxable: 0 }).end, laterRule: carryOut(prices, want, later, k), laterHold: carryOut(prices, always, later, k), luck: shifts ? asGood / shifts : 1, a, b,
    beside: { tried: ends.length, betterThanHolding: ends.filter((e) => e > hold.end).length, best: ends.length ? Math.max(...ends) : rule.end, worst: ends.length ? Math.min(...ends) : rule.end },
    years: (Date.parse(rule.to) - Date.parse(rule.from)) / 86_400_000 / DAYS_A_YEAR, says: spec.says(a, b),
  };
}
