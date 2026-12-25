/**
 * Money sums a model must never do in its head: German income tax, tax on gains, the yearly advance tax on funds, what a deduction is worth,
 * loans, savings plans and the size of a trade. Pure functions; each result says the year and the rule it stands on.
 *
 * Every yearly figure is in one table with its rule. A year that is not in the table is refused: last year's figure under this year's name is
 * the mistake this file exists to prevent. The income tax is computed in whole hundredths, because the law cuts off to the euro and a
 * floating point sum can land just below it. Checked against 1:1 results of the Finance Ministry's own calculator (germanMoney.test.ts).
 */

export interface TaxYear {
  /** Section 32a EStG. Coefficients in hundredths, so that every sum stays a whole number. */
  basicAllowance: number;
  zone2: { upTo: number; square: number; linear: number };
  zone3: { upTo: number; square: number; linear: number; plus: number };
  zone4: { upTo: number; minus: number };
  zone5: { minus: number };
  /** Section 3 SolzG: no solidarity surcharge up to this income tax (twice that for a couple). */
  solidarityFrom: number;
  /** Section 18 (4) InvStG, percent; published by the Ministry each January. */
  baseRate: number;
}

const YEARS: Readonly<Record<number, TaxYear>> = {
  2025: {
    basicAllowance: 12_096,
    zone2: { upTo: 17_443, square: 93_230, linear: 140_000 },
    zone3: { upTo: 68_480, square: 17_664, linear: 239_700, plus: 101_513 },
    zone4: { upTo: 277_825, minus: 1_091_192 },
    zone5: { minus: 1_924_667 },
    solidarityFrom: 19_950,
    baseRate: 2.53,
  },
  2026: {
    basicAllowance: 12_348,
    zone2: { upTo: 17_799, square: 91_451, linear: 140_000 },
    zone3: { upTo: 69_878, square: 17_310, linear: 239_700, plus: 103_487 },
    zone4: { upTo: 277_825, minus: 1_113_563 },
    zone5: { minus: 1_947_038 },
    solidarityFrom: 20_350,
    baseRate: 3.2,
  },
};

export const TAX_YEARS: readonly number[] = Object.keys(YEARS).map(Number);

export class MoneyInputError extends Error {}

function yearOf(year: number): TaxYear {
  const found = YEARS[year];
  if (!found) throw new MoneyInputError(`the official figures of ${year} are not in Pandesh yet (it has ${TAX_YEARS.join(' and ')}). Do not use another year in its place; look the figures up on an official page.`);
  return found;
}

function amount(value: unknown, name: string, opts: { zero?: boolean; negative?: boolean; max?: number } = {}): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) throw new MoneyInputError(`${name} is missing or not a number`);
  if (!opts.negative && (n < 0 || (n === 0 && !opts.zero))) throw new MoneyInputError(`${name} must be ${opts.zero ? 'zero or more' : 'more than zero'}`);
  if (Math.abs(n) > (opts.max ?? 1e10)) throw new MoneyInputError(`${name} is too large`);
  return n;
}

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Cut off to the cent; the small push keeps 263.75 from becoming 263.74. */
const cutToCent = (n: number) => Math.floor(n * 100 + 1e-6) / 100;

/** Income tax of one person on whole euros of taxable income, section 32a (1) EStG. */
function basicTariff(income: number, y: TaxYear): number {
  const x = Math.floor(income);
  if (x <= y.basicAllowance) return 0;
  const curve = (from: number, square: number, linear: number, plus: number) => {
    const n = x - from; // ten-thousandths of the law's y and z
    return Math.floor((square * n * n + linear * 10_000 * n + plus * 100_000_000) / 10_000_000_000);
  };
  if (x <= y.zone2.upTo) return curve(y.basicAllowance, y.zone2.square, y.zone2.linear, 0);
  if (x <= y.zone3.upTo) return curve(y.zone2.upTo, y.zone3.square, y.zone3.linear, y.zone3.plus);
  if (x <= y.zone4.upTo) return Math.floor((42 * x - y.zone4.minus) / 100);
  return Math.floor((45 * x - y.zone5.minus) / 100);
}

/** What the next euro costs, percent. */
function marginalRate(income: number, y: TaxYear): number {
  const x = Math.floor(income);
  if (x <= y.basicAllowance) return 0;
  const slope = (from: number, square: number, linear: number) => (2 * square * (x - from) / 10_000 + linear) / 10_000;
  if (x <= y.zone2.upTo) return slope(y.basicAllowance, y.zone2.square, y.zone2.linear);
  if (x <= y.zone3.upTo) return slope(y.zone2.upTo, y.zone3.square, y.zone3.linear);
  return x <= y.zone4.upTo ? 42 : 45;
}

export interface IncomeTax { year: number; incomeTax: number; solidarity: number; churchTax: number; total: number; marginalPercent: number; averagePercent: number }

/** `taxable` is the taxable income (zu versteuerndes Einkommen), never the gross pay. */
export function incomeTax(input: { taxable: number; year: number; joint?: boolean; churchPercent?: number }): IncomeTax {
  const y = yearOf(input.year); const taxable = amount(input.taxable, 'taxable income', { zero: true });
  const church = churchRate(input.churchPercent);
  const each = input.joint ? taxable / 2 : taxable;
  const tax = basicTariff(each, y) * (input.joint ? 2 : 1);
  const free = y.solidarityFrom * (input.joint ? 2 : 1);
  // Whole numbers again: 5.5 % and 11.9 % of whole euros, cut off to the cent.
  const solidarity = tax <= free ? 0 : Math.min(Math.floor(tax * 55 / 10), Math.floor((tax - free) * 119 / 10)) / 100;
  const churchTax = cutToCent(tax * church / 100);
  const total = cents(tax + solidarity + churchTax);
  return {
    year: input.year, incomeTax: tax, solidarity, churchTax, total,
    marginalPercent: Math.round(marginalRate(each, y) * 100) / 100,
    averagePercent: taxable ? Math.round(tax / taxable * 10_000) / 100 : 0,
  };
}

function churchRate(percent: number | undefined): number {
  if (percent === undefined || percent === 0) return 0;
  if (percent !== 8 && percent !== 9) throw new MoneyInputError('church tax is 8 (Bavaria, Baden-Württemberg) or 9 percent (all other states), or 0 without a church');
  return percent;
}

/** What a deduction really brings back: the difference of two tax sums, not deduction × top rate. */
export function deductionWorth(input: { taxable: number; deduction: number; year: number; joint?: boolean; churchPercent?: number }): { before: IncomeTax; after: IncomeTax; saved: number } {
  const deduction = amount(input.deduction, 'deduction');
  const before = incomeTax(input);
  const after = incomeTax({ ...input, taxable: Math.max(0, input.taxable - deduction) });
  return { before, after, saved: cents(before.total - after.total) };
}

/** Part of a fund's profit that stays free of tax for a private person, section 20 InvStG, percent. */
export const FUND_FREE_PERCENT = { none: 0, equity_fund: 30, mixed_fund: 15, property_fund: 60, foreign_property_fund: 80 } as const;
export type FundKind = keyof typeof FUND_FREE_PERCENT;

/** Section 20 (9) EStG, since 2023. */
export const SAVER_ALLOWANCE = 1_000;

export interface GainsTax { taxablePart: number; allowanceUsed: number; base: number; capitalTax: number; solidarity: number; churchTax: number; total: number; net: number }

/** Flat tax on gains, dividends and interest of a private person, section 32d EStG. `profit` is after losses that may be set against it. */
export function gainsTax(input: { profit: number; fund?: FundKind; joint?: boolean; allowanceUsedBefore?: number; foreignTaxCredit?: number; churchPercent?: number }): GainsTax {
  const profit = amount(input.profit, 'profit', { negative: true, zero: true });
  const free = FUND_FREE_PERCENT[input.fund ?? 'none'];
  if (free === undefined) throw new MoneyInputError(`fund must be one of ${Object.keys(FUND_FREE_PERCENT).join(', ')}`);
  const church = churchRate(input.churchPercent) / 100;
  const taxablePart = cents(profit * (100 - free) / 100);
  const left = Math.max(0, SAVER_ALLOWANCE * (input.joint ? 2 : 1) - amount(input.allowanceUsedBefore ?? 0, 'allowance already used', { zero: true }));
  const allowanceUsed = Math.min(left, Math.max(0, taxablePart));
  const base = cents(Math.max(0, taxablePart - allowanceUsed));
  // Section 32d (1): (e - 4q) / (4 + k); without a church and foreign tax that is 25 %.
  const credit = amount(input.foreignTaxCredit ?? 0, 'foreign tax', { zero: true });
  const capitalTax = cutToCent(Math.max(0, (base - 4 * credit) / (4 + church)));
  const solidarity = cutToCent(capitalTax * 0.055);
  const churchTax = cutToCent(capitalTax * church);
  const total = cents(capitalTax + solidarity + churchTax);
  return { taxablePart, allowanceUsed, base, capitalTax, solidarity, churchTax, total, net: cents(profit - total) };
}

/** Yearly advance amount on a fund that keeps its profit (Vorabpauschale), section 18 InvStG. It counts as income on the first working day of the next year. */
export function fundAdvance(input: { year: number; valueStart: number; valueEnd: number; paidOut?: number; monthsHeld?: number; fund?: FundKind }): { baseRate: number; baseReturn: number; advance: number; taxablePart: number; countsIn: number } {
  const y = yearOf(input.year);
  const start = amount(input.valueStart, 'value at the start of the year'); const end = amount(input.valueEnd, 'value at the end of the year', { zero: true });
  const paidOut = amount(input.paidOut ?? 0, 'paid out', { zero: true }); const months = input.monthsHeld ?? 12;
  if (!Number.isInteger(months) || months < 1 || months > 12) throw new MoneyInputError('months held must be a whole number from 1 to 12 (the month of the purchase counts)');
  const full = start * y.baseRate / 100 * 0.7;
  // Never more than the fund really gained in the year, pay-outs included.
  const baseReturn = cents(Math.max(0, Math.min(full, end - start + paidOut)));
  const advance = cents(Math.max(0, baseReturn - paidOut) * months / 12);
  return { baseRate: y.baseRate, baseReturn, advance, taxablePart: cents(advance * (100 - FUND_FREE_PERCENT[input.fund ?? 'none']) / 100), countsIn: input.year + 1 };
}

/** A loan with equal monthly payments: German offers name the interest and the first year's repayment, both percent of the loan. */
export function loan(input: { amount: number; interestPercent: number; repaymentPercent?: number; monthly?: number; years: number }): { monthly: number; interestPaid: number; repaid: number; left: number; paidOffAfterMonths: number | null } {
  const sum = amount(input.amount, 'loan'); const interest = amount(input.interestPercent, 'interest', { zero: true, max: 100 });
  const months = Math.round(amount(input.years, 'years', { max: 60 }) * 12);
  if (input.monthly === undefined && input.repaymentPercent === undefined) throw new MoneyInputError('give the monthly payment or the first repayment in percent');
  const monthly = input.monthly !== undefined ? amount(input.monthly, 'monthly payment') : cents(sum * (interest + amount(input.repaymentPercent, 'repayment', { max: 100 })) / 100 / 12);
  if (monthly <= sum * interest / 1200) throw new MoneyInputError('the monthly payment does not even cover the interest, so the loan never ends');
  let left = sum; let paid = 0; let over: number | null = null;
  for (let m = 1; m <= months; m++) {
    const part = cents(left * interest / 1200); paid += part;
    left = cents(left + part - Math.min(monthly, left + part));
    if (left === 0) { over = m; break; }
  }
  return { monthly, interestPaid: cents(paid), repaid: cents(sum - left), left, paidOffAfterMonths: over };
}

/** A savings plan paid at the start of each month. The yearly return is an assumption, so three are shown by the caller, never one as a promise. */
export function savingsPlan(input: { start?: number; monthly: number; years: number; returnPercent: number; costPercent?: number; inflationPercent?: number }): { paidIn: number; end: number; inTodaysMoney: number } {
  const start = amount(input.start ?? 0, 'start', { zero: true }); const monthly = amount(input.monthly, 'monthly amount', { zero: true });
  const months = Math.round(amount(input.years, 'years', { max: 80 }) * 12);
  const yearly = (amount(input.returnPercent, 'yearly return', { negative: true, zero: true, max: 50 }) - amount(input.costPercent ?? 0, 'yearly cost', { zero: true, max: 20 })) / 100;
  const factor = (1 + yearly) ** (1 / 12);
  let value = start;
  for (let m = 0; m < months; m++) value = (value + monthly) * factor;
  const inflation = amount(input.inflationPercent ?? 2, 'inflation', { zero: true, max: 50 }) / 100;
  return { paidIn: cents(start + monthly * months), end: cents(value), inTodaysMoney: cents(value / (1 + inflation) ** (months / 12)) };
}

/** How many pieces fit a fixed loss: money at risk ÷ (distance to the stop + costs), and never more than a set part of the account. */
export function tradeSize(input: { account: number; riskPercent: number; entry: number; stop: number; target?: number; feePerOrder?: number; spreadPercent?: number; maxPartPercent?: number }): { pieces: number; value: number; partPercent: number; lossAtStop: number; limitedBy: 'risk' | 'size'; gainAtTarget: number | null; breakEven: number } {
  const account = amount(input.account, 'account'); const risk = amount(input.riskPercent, 'risk percent', { max: 100 });
  const entry = amount(input.entry, 'entry price'); const stop = amount(input.stop, 'stop price', { zero: true });
  if (stop >= entry) throw new MoneyInputError('the stop must be below the entry price (this sum is for a bought position)');
  if (input.target !== undefined && input.target <= entry) throw new MoneyInputError('the target must be above the entry price');
  const fees = 2 * amount(input.feePerOrder ?? 0, 'fee per order', { zero: true });
  const spread = entry * amount(input.spreadPercent ?? 0, 'spread', { zero: true, max: 50 }) / 100;
  const byRisk = Math.floor((account * risk / 100 - fees) / (entry - stop + spread) + 1e-9);
  const bySize = Math.floor(account * amount(input.maxPartPercent ?? 20, 'largest part of the account', { max: 100 }) / 100 / entry + 1e-9);
  const pieces = Math.max(0, Math.min(byRisk, bySize));
  const value = cents(pieces * entry);
  return {
    pieces, value, partPercent: Math.round(value / account * 10_000) / 100,
    lossAtStop: pieces ? cents(pieces * (entry - stop + spread) + fees) : 0,
    limitedBy: byRisk <= bySize ? 'risk' : 'size',
    gainAtTarget: input.target !== undefined && pieces ? cents(pieces * (input.target - entry - spread) - fees) : null,
    breakEven: pieces ? Math.round((entry + spread + fees / pieces) * 10_000) / 10_000 : entry,
  };
}
