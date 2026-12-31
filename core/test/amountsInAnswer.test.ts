import { describe, expect, it } from 'vitest';
import { amountsNote, amountsWithoutSource, saidInGerman } from '../runtime/amountsInAnswer';

const mail = 'Invoice March: rent 640.00 EUR, power 71,50 EUR, streaming 9.99 EUR\nInsurance, once a year: 1.236,00 EUR';
const missing = (answer: string, other = '') => amountsWithoutSource(answer, { tools: mail, other });

describe('amounts in an answer that nobody read, told or calculated', () => {
  it('names an invented amount and says nothing about the read ones', () => {
    expect(missing('Rent is 640 €, power 71.50 €, and there is a late fee of 23.40 €.')).toEqual(['23.40 €']);
    expect(amountsNote(['23.40 €'])).toMatch(/^\*\*Checked by Pandesh — amounts:\*\* 23\.40 € is in nothing I read, and I did not calculate it\./);
    expect(amountsNote([])).toBeNull();
  });
  it('knows a sum of its own lines, a month of a yearly amount, rounding, and both ways to write a number', () => {
    expect(missing('- Rent: 640.00 €\n- Power: 71.50 €\n- Streaming: 9.99 €\n- Insurance: 103.00 € a month\n\n**Total: 824.49 €**')).toEqual([]);
    expect(missing('Power is 72 €, the insurance €1,236 a year.')).toEqual([]);
  });
  it('leaves what the person said, and what the answer itself calls a guess', () => {
    expect(missing('With your 455 € you can pay the power bill of 71.50 €.', 'I have 455 euros left')).toEqual([]);
    expect(missing('Next month it will be **about 777 €**, or ~812.30 €.')).toEqual([]);
  });
  it('a figure rounded in its own words counts when it lies near a real one, and only then (27 Dec 2026)', () => {
    const given = { tools: 'at 5 percent: 53,205.18 EUR\nat 2 percent: 41,998.70 EUR', other: '' };
    for (const said of ['Bei 5 % rund 53.200 €, bei 2 % rund 42.000 €: die Differenz sind gut 11.000 €.', 'At 5 % about 53,200 €, at 2 % about 42,000 €, a difference of more than 11,000 €.']) expect(amountsWithoutSource(said, given), said).toEqual([]);
    expect(amountsWithoutSource('Die Differenz sind gut 15.000 €.', given)).toEqual(['15.000 €']); expect(amountsWithoutSource('The difference is 11,000 €.', given)).toEqual(['11,000 €']);
  });
  it('speaks German under a German answer', () => {
    expect(amountsNote(['23,40 €'], true)).toContain('23,40 € steht in nichts, was ich gelesen habe'); expect(saidInGerman('Die Miete ist 640 € und der Strom kostet 71,50 €.')).toBe(true); expect(saidInGerman('The rent for Müller is 640 € and the power is 71.50 €.')).toBe(false);
  });
  it('is silent where the tools returned no amounts, and about code', () => {
    expect(amountsWithoutSource('A good bike costs 899 €.', { tools: 'opened the page', other: '' })).toEqual([]);
    // A cell behind a comma: "Jun,57.40" (31 December 2026).
    expect(amountsWithoutSource('June was 57.40 EUR, June would be 58.40 EUR.', { tools: 'month,amount EUR\nMay,19.99\nJun,57.40\nfrom 1 July 24.99 EUR a month instead of 19.99 EUR', other: '' })).toEqual(['58.40 EUR']);
    expect(missing('```\nprice = 55.55 €\n```')).toEqual([]);
  });
  it('knows several of the amounts together, what is left of the person\'s own money, and a rise by the percentage in the question', () => {
    const list = 'Rent 640.00 EUR\nPower 71.30 EUR\nPhone 24.99 EUR\nInsurance 118.40 EUR per quarter';
    const none = (answer: string, other = '') => amountsWithoutSource(answer, { tools: list, other });
    expect(none('Rent, power and phone are 736.29 € a month.')).toEqual([]);
    expect(none('Rent, power and phone are 763.29 € a month.')).toEqual(['763.29 €']);
    expect(none('You keep 1,263.71 € of your 2,000 €.', 'I earn 2,000 € a month, what is left after rent, power and phone?')).toEqual([]);
    expect(none('With 3 percent more the rent would be 659.20 €.', 'and if the rent goes up by 3 percent?')).toEqual([]);
    expect(none('With 3 percent more the rent would be 668.20 €.', 'and if the rent goes up by 3 percent?')).toEqual(['668.20 €']);
  });
  it('lets hardly any wrong figure through by chance, however many amounts were read', () => {
    let seed = 7; const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const n of [4, 9, 12]) {
      let through = 0;
      for (let k = 0; k < 100; k += 1) {
        const amounts = Array.from({ length: n }, () => (5 + next() * 700).toFixed(2));
        const wrong = (20 + next() * amounts.reduce((s, x) => s + Number(x), 0)).toFixed(2);
        if (!amountsWithoutSource(`It costs ${wrong} EUR.`, { tools: amounts.map((x) => `Item ${x} EUR`).join('\n'), other: '' }).length) through += 1;
      }
      expect(through, `${n} amounts`).toBeLessThanOrEqual(3);
    }
  });
});
