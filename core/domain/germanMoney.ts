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
  /** Section 18 (4) InvStG, percent; published by the Ministry each January, so it is missing until then. */
  baseRate: number | null;
  /** What a person must know about this year's figures. */
  note?: string;
}

const YEAR_2026: TaxYear = {
  basicAllowance: 12_348,
  zone2: { upTo: 17_799, square: 91_451, linear: 140_000 },
  zone3: { upTo: 69_878, square: 17_310, linear: 239_700, plus: 103_487 },
  zone4: { upTo: 277_825, minus: 1_113_563 },
  zone5: { minus: 1_947_038 },
  solidarityFrom: 20_350,
  baseRate: 3.2,
};

const YEARS: Readonly<Record<number, TaxYear>> = {
  2022: {
    basicAllowance: 10_347,
    zone2: { upTo: 14_926, square: 108_867, linear: 140_000 },
    zone3: { upTo: 58_596, square: 20_643, linear: 239_700, plus: 86_932 },
    zone4: { upTo: 277_825, minus: 933_645 },
    zone5: { minus: 1_767_120 },
    solidarityFrom: 16_956,
    baseRate: -0.05,
  },
  2023: {
    basicAllowance: 10_908,
    zone2: { upTo: 15_999, square: 97_918, linear: 140_000 },
    zone3: { upTo: 62_809, square: 19_259, linear: 239_700, plus: 96_653 },
    zone4: { upTo: 277_825, minus: 997_298 },
    zone5: { minus: 1_830_773 },
    solidarityFrom: 17_543,
    baseRate: 2.55,
  },
  2024: {
    basicAllowance: 11_784,
    zone2: { upTo: 17_005, square: 95_480, linear: 140_000 },
    zone3: { upTo: 66_760, square: 18_119, linear: 239_700, plus: 99_121 },
    zone4: { upTo: 277_825, minus: 1_063_631 },
    zone5: { minus: 1_897_106 },
    solidarityFrom: 18_130,
    baseRate: 2.29,
  },
  2025: {
    basicAllowance: 12_096,
    zone2: { upTo: 17_443, square: 93_230, linear: 140_000 },
    zone3: { upTo: 68_480, square: 17_664, linear: 239_700, plus: 101_513 },
    zone4: { upTo: 277_825, minus: 1_091_192 },
    zone5: { minus: 1_924_667 },
    solidarityFrom: 19_950,
    baseRate: 2.53,
  },
  2026: YEAR_2026,
  // Section 32a says "from 2026", so the same tariff is the law for 2027 until another one is passed.
  2027: { ...YEAR_2026, baseRate: null, note: 'A lower tariff for 2027 was planned in December 2026 but not passed; it may be put in force later, back to 1 January. Check before you rely on it.' },
};

export const TAX_YEARS: readonly number[] = Object.keys(YEARS).map(Number);
export const yearNote = (year: number): string => YEARS[year]?.note ?? '';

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

/** Work costs of an employee: section 9 (commuting), 4 (5) no. 6c (home office) and 9a EStG (flat amount). */
interface WorkRules { nearKm: number; farKm: number; homeDay: number; homeMost: number; flat: number; unionExtra: boolean }
const WORK_2023: WorkRules = { nearKm: 30, farKm: 38, homeDay: 6, homeMost: 1_260, flat: 1_230, unionExtra: false };
const WORK_2026: WorkRules = { ...WORK_2023, nearKm: 38, unionExtra: true };
const WORK: Readonly<Record<number, WorkRules>> = { 2022: { ...WORK_2023, homeDay: 5, homeMost: 600, flat: 1_200 }, 2023: WORK_2023, 2024: WORK_2023, 2025: WORK_2023, 2026: WORK_2026, 2027: WORK_2026 };
const COMMUTING_CAP = 4_500;

export interface WorkCosts { km: number; commuting: number; capped: boolean; homeOffice: number; other: number; union: number; sum: number; flat: number; above: number; unionCounted: boolean }

/** One way, whole kilometres, days really driven; everything together against the flat amount, which an employee gets without any proof. */
export function workCosts(input: { year: number; kmOneWay?: number; officeDays?: number; homeDays?: number; other?: number; unionFees?: number; ownCar?: boolean }): WorkCosts {
  yearOf(input.year); const w = WORK[input.year];
  const get = (v: number | undefined, name: string, max: number) => amount(v ?? 0, name, { zero: true, max });
  const km = Math.floor(get(input.kmOneWay, 'km one way', 1_000)); const days = get(input.officeDays, 'office days', 366); const home = get(input.homeDays, 'home days', 366);
  if (days + home > 366) throw new MoneyInputError('office days and home days together are more than a year');
  const full = days * (Math.min(km, 20) * w.nearKm + Math.max(0, km - 20) * w.farKm) / 100;
  // The cap is for bus, train and bicycle; with one's own car the whole amount counts.
  const capped = !input.ownCar && full > COMMUTING_CAP;
  const commuting = cents(capped ? COMMUTING_CAP : full); const homeOffice = Math.min(w.homeMost, home * w.homeDay);
  const other = cents(get(input.other, 'other work costs', 1e7)); const union = cents(get(input.unionFees, 'union fees', 1e6));
  const sum = cents(commuting + homeOffice + other + (w.unionExtra ? 0 : union));
  return { km, commuting, capped, homeOffice, other, union, sum, flat: w.flat, above: cents(Math.max(0, sum - w.flat) + (w.unionExtra ? union : 0)), unionCounted: w.unionExtra };
}

/** Holidays in all of Germany; Easter by the usual rule of Gauss and Butcher. */
function publicHoliday(day: Date): boolean {
  const y = day.getUTCFullYear(); const a = y % 19; const b = Math.floor(y / 100); const c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  const from = Math.round((day.getTime() - easter) / 86_400_000);
  return [-2, 1, 39, 50].includes(from) || ['1-1', '5-1', '10-3', '12-25', '12-26'].includes(`${day.getUTCMonth() + 1}-${day.getUTCDate()}`);
}
function nextWorkingDay(day: Date): Date {
  const d = new Date(day); while (d.getUTCDay() % 6 === 0 || publicHoliday(d)) d.setUTCDate(d.getUTCDate() + 1); return d;
}

/**
 * Last day to object to a German tax assessment: sent + 4 days (section 122 AO, since 2025), then one month (section 355 AO); an end on a weekend or a
 * holiday moves to the next working day (section 108 (3) AO). Only holidays of the whole country are known here, so a state's own holiday can only make it later.
 */
export function objectionDeadline(letterDate: string): { arrives: string; lastDay: string } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(letterDate.trim()); const sent = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !sent || sent.toISOString().slice(0, 10) !== m[0]) throw new MoneyInputError('letter_date must be a real day written YYYY-MM-DD');
  if (Number(m[1]) < 2025) throw new MoneyInputError('for a letter before 2025 another rule applied (three days), and its time to object is over');
  const arrives = nextWorkingDay(new Date(sent.getTime() + 4 * 86_400_000));
  // One month on; a day the next month does not have becomes its last one (section 188 (3) BGB).
  const end = new Date(Date.UTC(arrives.getUTCFullYear(), arrives.getUTCMonth() + 1, 1));
  end.setUTCDate(Math.min(arrives.getUTCDate(), new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate()));
  return { arrives: arrives.toISOString().slice(0, 10), lastDay: nextWorkingDay(end).toISOString().slice(0, 10) };
}

/**
 * Last days for an income tax return. Someone who need not file has four years (sections 46 (2) no. 8 EStG, 169 AO); someone who must has the
 * months of section 149 AO, longer for 2022 to 2024 (article 97 section 36 EGAO, read on 26 December 2026).
 */
export function filingDeadline(year: number): { voluntary: string; alone: string; withAdviser: string } {
  if (!Number.isInteger(year) || year < 2022 || year > 2030) throw new MoneyInputError('year must be the tax year of the return, 2022 or later');
  const endOf = (y: number, month: number) => nextWorkingDay(new Date(Date.UTC(y, month, 0))).toISOString().slice(0, 10);
  const months: Record<number, number> = { 2022: 9, 2023: 8 }; const adviser: Record<number, number> = { 2022: 7, 2023: 5, 2024: 4 };
  return { voluntary: endOf(year + 4, 12), alone: endOf(year + 1, months[year] ?? 7), withAdviser: endOf(year + 2, adviser[year] ?? 2) };
}

/** Employee contributions, percent of the pay up to the ceilings of the year. */
interface Contributions { pension: number; unemployment: number; health: number; extraAverage: number; care: number; careChildless: number; careSaxonyMore: number; childDiscount: number; healthCeiling: number; pensionCeiling: number; employeeFlat: number; note?: string }
const PAY_2026: Contributions = { pension: 9.3, unemployment: 1.3, health: 7.3, extraAverage: 2.9, care: 1.8, careChildless: 0.6, careSaxonyMore: 0.5, childDiscount: 0.25, healthCeiling: 69_750, pensionCeiling: 101_400, employeeFlat: 1_230 };
const PAY: Readonly<Record<number, Contributions>> = {
  2026: PAY_2026,
  2027: { ...PAY_2026, healthCeiling: 76_500, pensionCeiling: 106_200, careChildless: 0.9, note: 'The care insurance change of 2027 (0.9 points more without children, higher ceiling) had passed both chambers on 25 December 2026 but was not yet printed in the Federal Law Gazette.' },
};

export interface NetPay { net: number; perMonth: number; pension: number; unemployment: number; health: number; care: number; taxable: number; tax: IncomeTax; note: string }

/** What is left of a yearly gross pay of an employee in the public health insurance, as the year's assessment would tax it (not the monthly wage tax). */
export function netPay(input: { gross: number; year: number; children?: number; saxony?: boolean; extraHealthPercent?: number; churchPercent?: number; partnerTaxable?: number }): NetPay {
  const p = PAY[input.year]; if (!p) throw new MoneyInputError(`the social insurance figures of ${input.year} are not in Pandesh (it has ${Object.keys(PAY).join(' and ')})`);
  const gross = amount(input.gross, 'gross pay'); const children = input.children ?? 0;
  if (!Number.isInteger(children) || children < 0 || children > 20) throw new MoneyInputError('children must be a whole number');
  const inHealth = Math.min(gross, p.healthCeiling); const inPension = Math.min(gross, p.pensionCeiling);
  const pension = cents(inPension * p.pension / 100); const unemployment = cents(inPension * p.unemployment / 100);
  const health = cents(inHealth * (p.health + amount(input.extraHealthPercent ?? p.extraAverage, 'extra health rate', { zero: true, max: 10 }) / 2) / 100);
  // From the second to the fifth child a quarter point less each.
  const care = cents(inHealth * (p.care + (input.saxony ? p.careSaxonyMore : 0) + (children ? 0 : p.careChildless) - Math.max(0, Math.min(children, 5) - 1) * p.childDiscount) / 100);
  // Section 10 EStG: pension in full; health less 4 % for sick pay; care in full. More does not count once these are above 1,900 a year.
  const basic = health * 0.96 + care; const other = Math.max(basic, Math.min(1_900, health + care + unemployment));
  const taxable = Math.max(0, Math.floor(gross - p.employeeFlat - 36 - pension - other));
  const joint = input.partnerTaxable !== undefined;
  const tax = incomeTax({ taxable: taxable + (joint ? amount(input.partnerTaxable, 'taxable income of the partner', { zero: true }) : 0), year: input.year, joint, churchPercent: input.churchPercent });
  const net = cents(gross - pension - unemployment - health - care - tax.total);
  return { net, perMonth: cents(net / 12), pension, unemployment, health, care, taxable, tax, note: p.note ?? '' };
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
  if (y.baseRate === null) throw new MoneyInputError(`the Ministry's base rate for ${input.year} is not known to Pandesh yet; it is published each January. Look it up on bundesfinanzministerium.de`);
  const full = Math.max(0, start * y.baseRate / 100 * 0.7);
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
