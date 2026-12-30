/** A trading rule against holding (strategyTest.ts): hand-worked sums, no look into the future, and no praise for luck. All prices are made up. */
import { describe, expect, it } from 'vitest';
import { carryOut, readPrices, STRATEGY_RULES, testStrategy, wants, type Price } from '../domain/strategyTest';
import { strategyAnswer } from '../runtime/moneyTool';

const day = (i: number) => new Date(Date.UTC(2016, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const series = (n: number, f: (i: number) => number): Price[] => Array.from({ length: n }, (_, i) => ({ day: day(i), open: f(i), close: f(i) }));
const csvOf = (p: Price[]) => `Date,Open,Close\n${p.map((x) => `${x.day},${x.open!.toFixed(4)},${x.close.toFixed(4)}`).join('\n')}`;
/** Repeatable "random" steps. */
const walk = (n: number, seed: number, drift = 0) => { let s = seed, v = 100; return series(n, () => { s = (s * 1103515245 + 12345) % 2147483648; v *= 1 + drift + (s / 2147483648 - 0.5) * 0.03; return v; }); };
const FREE = { costPercent: 0, fee: 0, capital: 10_000, taxable: 1 };

describe('the sums', () => {
  it('holding something that doubles: 10,000 gain, 1,000 free, 26.375 % of the rest', () => {
    const p = series(300, (i) => 100 + (100 * i) / 299); const r = carryOut(p, p.map(() => true), 1, { ...FREE, taxable: 0 });
    const buy = p[1].open!; expect(r.end).toBeCloseTo((10_000 / buy) * 200, 6);
    const gain = (10_000 / buy) * 200 - 10_000; expect(carryOut(p, p.map(() => true), 1, FREE).end).toBeCloseTo((10_000 / buy) * 200 - (gain - 1_000) * 0.26375, 6);
  });
  it('one per cent in and one per cent out of a price that never moves', () => {
    const p = series(300, () => 50); const r = carryOut(p, p.map(() => true), 1, { ...FREE, costPercent: 1 });
    expect(r.end).toBeCloseTo(9_801, 6); expect(r.trades).toBe(1); expect(r.won).toBe(0);
  });
  it('a loss is carried forward and pays for a later gain; the free amount comes back each year', () => {
    // 100 -> 80 (sold), 80 -> 120 (sold): -2,000, then 8,000 * 0.5 = +4,000; 4,000 - 2,000 - 1,000 = 1,000 taxed.
    const p = series(12, (i) => [100, 100, 100, 80, 80, 80, 80, 120, 120, 120, 120, 120][i]); const w = [true, true, false, false, false, true, false, false, false, false, false, false].map((v, i) => (i === 4 ? true : i === 5 ? true : i === 6 ? false : v));
    const r = carryOut(p, w, 1, FREE); expect(r.trades).toBe(2); expect(r.end).toBeCloseTo(12_000 - 1_000 * 0.26375, 6);
  });
  it('a fund for shares is taxed on 70 %', () => {
    const p = series(300, (i) => (i < 5 ? 100 : 200)); expect(carryOut(p, p.map(() => true), 1, { ...FREE, taxable: 0.7 }).end).toBeCloseTo(20_000 - (7_000 - 1_000) * 0.26375, 6);
  });
});

describe('no look into the future', () => {
  it('what the rule wants on a day does not change with the prices after it', () => {
    const a = walk(700, 7), b = a.map((x, i) => (i > 500 ? { ...x, close: x.close * 3, open: x.open! * 3 } : x));
    for (const rule of STRATEGY_RULES) expect(wants(b, rule, rule === 'rsi' ? 30 : 20, rule === 'rsi' ? 55 : 50).slice(0, 501)).toEqual(wants(a, rule, rule === 'rsi' ? 30 : 20, rule === 'rsi' ? 55 : 50).slice(0, 501));
  });
  it('a jump that starts the signal is missed: the purchase is at the next opening', () => {
    const p = series(600, (i) => (i < 300 ? 100 : 200)); const r = testStrategy(p, { rule: 'above_average', a: 50, costPercent: 0 });
    expect(r.hold.end).toBeGreaterThan(17_000); expect(r.rule.end).toBeCloseTo(10_000, 6);
  });
});

describe('the verdict', () => {
  it('chance prices: whatever comes out, luck is named', () => {
    let praised = 0; for (let seed = 1; seed <= 12; seed += 1) { const t = strategyAnswer(csvOf(walk(2_000, seed * 7919)), 'x.csv', { rule: 'average_cross', setting_a: 10, setting_b: 40 }).text; if (/^Verdict: better than holding in this file, also/.test(t)) praised += 1; }
    expect(praised).toBeLessThanOrEqual(1);
  });
  it('a steady rise: holding wins, and it says so first', () => {
    const t = strategyAnswer(csvOf(walk(2_500, 11, 0.001)), 'etf.csv', { rule: 'rsi' }).text; expect(t).toMatch(/^Verdict: NOT better than simply holding/); expect(t).toContain('Past prices promise nothing');
  });
  it('long waves that really can be ridden are found', () => {
    const p = series(3_600, (i) => 100 * Math.exp(0.6 * Math.sin((i / 600) * 2 * Math.PI))); const r = testStrategy(p, { rule: 'above_average', a: 60 });
    expect(r.rule.end).toBeGreaterThan(r.hold.end * 2); expect(r.luck).toBeLessThan(0.05); expect(r.beside.betterThanHolding).toBe(r.beside.tried);
  });
  it('gives the same answer twice', () => { const c = csvOf(walk(1_500, 5)); expect(strategyAnswer(c, 'a', { rule: 'breakout' })).toEqual(strategyAnswer(c, 'a', { rule: 'breakout' })); });
});

describe('the file', () => {
  it('German headings and numbers, newest day first', () => {
    const r = readPrices('Datum;Erster;Hoch;Tief;Schlusskurs;Stücke\n03.01.2025;1.250,50;1.300,00;1.200,00;1.260,25;100\n02.01.2025;1.200,00;1.250,00;1.190,00;1.240,00;90\nkaputt;;;;;\n');
    expect(r).toEqual({ prices: [{ day: '2025-01-02', open: 1200, close: 1240 }, { day: '2025-01-03', open: 1250.5, close: 1260.25 }], unread: 1 });
  });
  it('an adjusted close also adjusts the opening price', () => {
    expect(readPrices('Date,Open,High,Low,Close,Adj Close,Volume\n2024-06-03,200,210,190,200,100,1\n').prices).toEqual([{ day: '2024-06-03', open: 100, close: 100 }]);
  });
  it('"1.300" is thirteen hundred in a file with decimal commas, and 1.3 in every other', () => {
    const closes = (csv: string) => readPrices(csv).prices.map((p) => p.close);
    expect(closes('Datum;Kurs\n03.01.2025;1.250,50\n04.01.2025;1.300\n')).toEqual([1250.5, 1300]); expect(closes('Datum,Kurs\n03.01.2025,"1.250,50"\n04.01.2025,"1.300"\n')).toEqual([1250.5, 1300]);
    // The comma between date and price is no decimal comma: these would have been a thousand times too high.
    expect(closes('Date,Close\n2025-01-03,12.500\n2025-01-04,1.300\n')).toEqual([12.5, 1.3]); expect(closes('Date;Close\n2025-01-03;1.300\n')).toEqual([1.3]);
  });
  it('says what is missing', () => {
    expect(() => readPrices('a,b\n1,2')).toThrow(/no heading/); const p = csvOf(walk(300, 3));
    expect(() => strategyAnswer(p, 'x', { rule: 'average_cross' })).toThrow(/a year after them/); expect(() => strategyAnswer(p, 'x', {})).toThrow(/rule is missing/);
    expect(() => strategyAnswer(p, 'x', { rule: 'average_cross', setting_a: 50, setting_b: 20 })).toThrow(/fewer days/);
  });
});
