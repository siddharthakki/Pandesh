import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { deductionWorth, fundAdvance, gainsTax, incomeTax, loan, netPay, savingsPlan, tradeSize, workCosts } from '../domain/germanMoney';

/** Answers of the Finance Ministry's own calculator, collected by the MIT project named in the file. */
const official = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'bmfIncomeTax.json'), 'utf8')) as { years: Record<string, Array<[number, 0 | 1, number, number, number]>> };

describe('German income tax', () => {
  for (const [year, rows] of Object.entries(official.years)) {
    it(`${year}: every one of ${rows.length} answers of the Finance Ministry, to the cent`, () => {
      const wrong = rows.flatMap(([taxable, joint, tax, solidarity, marginal]) => {
        const got = incomeTax({ taxable, year: Number(year), joint: joint === 1 });
        const same = got.incomeTax === tax && got.solidarity === solidarity && Math.abs(got.marginalPercent - marginal * 100) <= 0.0101;
        return same ? [] : [{ taxable, joint, want: [tax, solidarity, marginal], got: [got.incomeTax, got.solidarity, got.marginalPercent] }];
      });
      expect(rows.length).toBeGreaterThan(100);
      expect(wrong).toEqual([]);
    });
  }
  it('refuses a year it has no figures for, instead of using another one', () => {
    expect(() => incomeTax({ taxable: 50_000, year: 2031 })).toThrow(/2031 are not in Pandesh/);
  });
  it('church tax is a part of the income tax; only 8 and 9 percent exist', () => {
    expect(incomeTax({ taxable: 50_000, year: 2026, churchPercent: 9 })).toMatchObject({ incomeTax: 10_548, churchTax: 949.32, total: 11_497.32 });
    expect(() => incomeTax({ taxable: 50_000, year: 2026, churchPercent: 7 })).toThrow(/8 .* or 9/);
  });
  it('a deduction is worth the difference of two tax sums, and nothing below the basic allowance', () => {
    const d = deductionWorth({ taxable: 50_000, deduction: 1_000, year: 2026 });
    expect(d.saved).toBe(d.before.incomeTax - d.after.incomeTax);
    expect(d.saved).toBeGreaterThan(340); expect(d.saved).toBeLessThan(360);
    expect(deductionWorth({ taxable: 12_000, deduction: 1_000, year: 2026 }).saved).toBe(0);
  });
});

describe('gross to net', () => {
  it('the sums add up and stand where the law puts them (60,000 gross, 2026, no children)', () => {
    const r = netPay({ gross: 60_000, year: 2026 });
    expect(r).toMatchObject({ pension: 5_580, unemployment: 780, health: 5_250, care: 1_440 });
    expect(r.taxable).toBe(Math.floor(60_000 - 1_230 - 36 - 5_580 - 5_250 * 0.96 - 1_440));
    expect(r.net).toBeCloseTo(60_000 - 5_580 - 780 - 5_250 - 1_440 - r.tax.total, 2);
    expect(r.net).toBeGreaterThan(37_000); expect(r.net).toBeLessThan(38_500);
  });
  it('contributions stop at the ceilings; children, Saxony and the health fund change them; a couple is taxed together', () => {
    const high = netPay({ gross: 150_000, year: 2026 });
    expect(high).toMatchObject({ pension: 9_430.2, unemployment: 1_318.2, health: 6_103.13 });
    expect(netPay({ gross: 60_000, year: 2026, children: 1 }).care).toBe(1_080);
    expect(netPay({ gross: 60_000, year: 2026, children: 3 }).care).toBe(780);
    expect(netPay({ gross: 60_000, year: 2026, children: 1, saxony: true }).care).toBe(1_380);
    expect(netPay({ gross: 60_000, year: 2026, extraHealthPercent: 2.5 }).health).toBe(5_130);
    expect(netPay({ gross: 60_000, year: 2026, partnerTaxable: 0 }).net).toBeGreaterThan(netPay({ gross: 60_000, year: 2026 }).net + 3_000);
  });
  it('2027 says what was not settled, and 2025 is refused', () => {
    expect(netPay({ gross: 60_000, year: 2027 }).note).toMatch(/not yet printed/);
    expect(() => netPay({ gross: 60_000, year: 2025 })).toThrow(/2025 are not in Pandesh/);
  });
});

describe('work costs of an employee', () => {
  it('one way, home office and the flat amount together (Qwen counted the round trip and forgot the flat amount, 2026-12-25)', () => {
    expect(workCosts({ year: 2027, kmOneWay: 23, officeDays: 110, homeDays: 90 })).toMatchObject({ commuting: 961.4, homeOffice: 540, sum: 1_501.4, flat: 1_230, above: 271.4 });
  });
  it('the years differ: 0.30 for the first 20 km until 2025, 5 a day at home in 2022, union fees on top from 2026', () => {
    expect(workCosts({ year: 2025, kmOneWay: 23, officeDays: 110 }).commuting).toBe(785.4);
    expect(workCosts({ year: 2022, homeDays: 200 })).toMatchObject({ homeOffice: 600, flat: 1_200, above: 0 });
    expect(workCosts({ year: 2025, unionFees: 400 })).toMatchObject({ sum: 400, above: 0 });
    expect(workCosts({ year: 2026, unionFees: 400 })).toMatchObject({ sum: 0, above: 400 });
  });
  it('whole kilometres; the cap falls away with one\'s own car; a year has no 400 days', () => {
    expect(workCosts({ year: 2026, kmOneWay: 23.9, officeDays: 110 }).km).toBe(23);
    expect(workCosts({ year: 2026, kmOneWay: 80, officeDays: 220 })).toMatchObject({ commuting: 4_500, capped: true });
    expect(workCosts({ year: 2026, kmOneWay: 80, officeDays: 220, ownCar: true })).toMatchObject({ commuting: 6_688, capped: false });
    expect(() => workCosts({ year: 2026, officeDays: 250, homeDays: 150 })).toThrow(/more than a year/);
  });
});

describe('tax on gains', () => {
  it('25 % and the surcharge after the allowance', () => {
    expect(gainsTax({ profit: 2_000 })).toMatchObject({ allowanceUsed: 1_000, base: 1_000, capitalTax: 250, solidarity: 13.75, total: 263.75, net: 1_736.25 });
  });
  it('an equity fund: 30 % stays free; a couple has twice the allowance; what was used is gone', () => {
    expect(gainsTax({ profit: 2_000, fund: 'equity_fund' })).toMatchObject({ taxablePart: 1_400, base: 400, capitalTax: 100, total: 105.5 });
    expect(gainsTax({ profit: 2_000, joint: true }).total).toBe(0);
    expect(gainsTax({ profit: 1_000, allowanceUsedBefore: 1_000 }).total).toBe(263.75);
  });
  it('church tax lowers the flat tax (section 32d), foreign tax is set against it, a loss costs nothing', () => {
    expect(gainsTax({ profit: 1_000, allowanceUsedBefore: 1_000, churchPercent: 9 })).toMatchObject({ capitalTax: 244.49, churchTax: 22, solidarity: 13.44 });
    expect(gainsTax({ profit: 1_000, allowanceUsedBefore: 1_000, foreignTaxCredit: 150 }).capitalTax).toBe(100);
    expect(gainsTax({ profit: -500 })).toMatchObject({ total: 0, net: -500 });
  });
  it('the yearly advance on a fund: base rate × 70 %, never above the real gain, by months, minus what was paid out', () => {
    expect(fundAdvance({ year: 2026, valueStart: 10_000, valueEnd: 11_000, fund: 'equity_fund' })).toEqual({ baseRate: 3.2, baseReturn: 224, advance: 224, taxablePart: 156.8, countsIn: 2027 });
    expect(fundAdvance({ year: 2026, valueStart: 10_000, valueEnd: 10_100 }).advance).toBe(100);
    expect(fundAdvance({ year: 2026, valueStart: 10_000, valueEnd: 9_000 }).advance).toBe(0);
    expect(fundAdvance({ year: 2026, valueStart: 10_000, valueEnd: 11_000, monthsHeld: 6 }).advance).toBe(112);
    expect(fundAdvance({ year: 2026, valueStart: 10_000, valueEnd: 11_000, paidOut: 300 }).advance).toBe(0);
    expect(fundAdvance({ year: 2022, valueStart: 10_000, valueEnd: 11_000 }).advance).toBe(0); // the base rate was below zero
    expect(() => fundAdvance({ year: 2027, valueStart: 10_000, valueEnd: 11_000 })).toThrow(/published each January/);
  });
});

describe('loans, plans and trades', () => {
  it('a loan: payment, what is left, and a payment that never ends is refused', () => {
    const l = loan({ amount: 300_000, interestPercent: 3.6, repaymentPercent: 2, years: 10 });
    expect(l.monthly).toBe(1_400);
    expect(l.left).toBeGreaterThan(227_000); expect(l.left).toBeLessThan(229_000);
    expect(l.repaid + l.left).toBeCloseTo(300_000, 2);
    expect(l.monthly * 120).toBeCloseTo(l.interestPaid + l.repaid, 0);
    expect(() => loan({ amount: 300_000, interestPercent: 4, monthly: 1_000, years: 10 })).toThrow(/never ends/);
    expect(loan({ amount: 1_200, interestPercent: 0, monthly: 100, years: 5 }).paidOffAfterMonths).toBe(12);
  });
  it('a savings plan: without a return it is what was paid in, costs count, and today\'s money is less', () => {
    expect(savingsPlan({ monthly: 100, years: 10, returnPercent: 0, inflationPercent: 0 })).toEqual({ paidIn: 12_000, end: 12_000, inTodaysMoney: 12_000 });
    const p = savingsPlan({ monthly: 100, years: 10, returnPercent: 5, costPercent: 0.2 });
    expect(p.end).toBeGreaterThan(15_200); expect(p.end).toBeLessThan(15_500);
    expect(p.inTodaysMoney).toBeLessThan(p.end);
  });
  it('a trade: the loss at the stop stays inside the risk with costs, and no trade eats the account', () => {
    const t = tradeSize({ account: 10_000, riskPercent: 1, entry: 50, stop: 45, target: 65, feePerOrder: 1, spreadPercent: 0.2 });
    expect(t).toMatchObject({ pieces: 19, value: 950, limitedBy: 'risk', lossAtStop: 98.9 });
    expect(t.lossAtStop).toBeLessThanOrEqual(100);
    expect(tradeSize({ account: 10_000, riskPercent: 1, entry: 50, stop: 49.9 })).toMatchObject({ pieces: 40, limitedBy: 'size', partPercent: 20 });
    expect(tradeSize({ account: 100, riskPercent: 1, entry: 50, stop: 40, feePerOrder: 1 }).pieces).toBe(0);
    expect(() => tradeSize({ account: 10_000, riskPercent: 1, entry: 50, stop: 55 })).toThrow(/below the entry/);
  });
});
