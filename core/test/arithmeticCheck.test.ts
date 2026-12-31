import { describe, expect, it } from 'vitest';
import { SIXTIES_NOTE, calculationUnitNote, sixtiesNote, checkStatedTotals, evaluateExpression, parseAmountNumber } from '../runtime/arithmeticCheck';

// Verbatim M2 reply (Build 159 independent audit, evidence/M2/p1.json): the five amounts add up to 3,770.45 EUR.
const M2 = `I have examined the files in the \`m2_documents\` folder. I found 5 documents that qualify as invoices or receipts.

**Summary of Amounts:**
*   **invoice_2026-0412_brightline.txt:** 1,250.00 EUR
*   **invoice_oct_spicewholesale.csv:** 2,040.00 EUR
*   **receipt_metro_2026-10-28.txt:** 23.45 EUR
*   **receipt_taxi.txt:** 67.10 EUR
*   **Rechnung_Kuehltechnik_Schmid.md:** 389.90 €

**Total Summary:**
I found **5** items in total. The sum of these documents is **3,763.45 EUR**.`;

describe('evaluateExpression (the calculate tool)', () => {
  it('is exact for money', () => {
    expect(evaluateExpression('1250 + 2040 + 23.45 + 67.10 + 389.90')).toBe('3770.45');
    expect(evaluateExpression('0.1 + 0.2')).toBe('0.3');
    expect(evaluateExpression('34 * 2 + 6')).toBe('74');
    expect(evaluateExpression('17.50 × 4')).toBe('70');
    expect(evaluateExpression('310 / 730 * 100')).toBe('42.4657534247');
    expect(evaluateExpression('-(3 - 5) * 2')).toBe('4');
  });

  it('works out geometry: roots, powers, angles in radians and pi', () => {
    expect(evaluateExpression('sqrt(3^2 + 4^2)')).toBe('5');
    expect(evaluateExpression('2 ** 10 - (-2)^2')).toBe('1020');
    expect(evaluateExpression('-2^2')).toBe('-4');
    expect(Number(evaluateExpression('40 * sin(radians(72))'))).toBeCloseTo(38.0423, 3);
    expect(Number(evaluateExpression('Math.cos(pi / 5) * 40'))).toBeCloseTo(32.3607, 3);
    expect(Number(evaluateExpression('2 * π * 40'))).toBeCloseTo(251.3274, 3);
    expect(evaluateExpression('round(hypot(1, 1), 3)')).toBe('1.414');
    for (const bad of ['sqrt(-1)', 'alert(1)', 'sin()x']) expect(() => evaluateExpression(bad), bad).toThrow();
  });

  it('a comma inside an amount does not cut it in two when the values stand apart', () => {
    for (const [sum, value] of [['sum(1,250.00, 2,040.00)', '3290'], ['sum(1.250,00; 2.040,00)', '3290'], ['min(1,250.00, 389.90)', '389.9'], ['sum(12,5; 7,5)', '20'],
      // The comma alone separates, as in every program.
      ['sum(1,2,3)', '6'], ['max(100,200,300)', '300'], ['round(3.14159,2)', '3.14'], ['pow(2,3)', '8'], ['max(4500,4200.50)', '4500'], ['sum(1, -2, .5)', '-0.5'], ['sum(1,-2,3)', '2'], ['sum(1,234,567.00, 3)', '1234570'], ['sum(round(3.14159,2), 5)', '8.14'], ['max(7, 1,234.56)', '1234.56']]) expect(evaluateExpression(sum), sum).toBe(value);
    // 1250 or 1.25: asked, never guessed.
    for (const unclear of ['sum(1,250, 2,040)', 'sum(1,2, 3)']) expect(() => evaluateExpression(unclear), unclear).toThrow(/two ways/);
  });

  it('refuses anything that is not arithmetic', () => {
    expect(() => evaluateExpression('process.exit(1)')).toThrow();
    expect(() => evaluateExpression('1 / 0')).toThrow(/division by zero/);
    expect(() => evaluateExpression('2 +')).toThrow();
  });
});

describe('parseAmountNumber', () => {
  it('reads English and German number styles', () => {
    expect(evaluateExpression('1')).toBe('1');
    for (const [text, value] of [['1,250.00', 1250], ['1.250,00', 1250], ['389,90', 389.9], ['23.45', 23.45], ['2 040', 2040], ['1.250', 1250]] as const) {
      const r = parseAmountNumber(text);
      expect(Number(r.n) / Number(r.d)).toBeCloseTo(value, 6);
    }
  });
});

describe('checkStatedTotals (audit D11)', () => {
  it('corrects the M2 total and says so', () => {
    const result = checkStatedTotals(M2);
    expect(result.corrections).toHaveLength(1);
    expect(result.text).toContain('**3,770.45 EUR**');
    expect(result.text).not.toContain('3,763.45 EUR**.');
    expect(result.text).toContain('Corrected by Pandesh');
    expect(result.text).toContain('3,763.45 EUR');
  });

  it('leaves a correct total, German formatting and non-sum lines alone', () => {
    const ok = '- Ingredients: €340\n- Packaging: €45\n- Delivery: €35\n\n**Total Expenses:** €420';
    expect(checkStatedTotals(ok)).toEqual({ text: ok, corrections: [] });
    const de = '- Miete: 1.200,00 €\n- Strom: 89,50 €\n\nGesamtsumme: 1.289,50 €';
    expect(checkStatedTotals(de).corrections).toEqual([]);
    const profit = '- Revenue: €730\n- Costs: €420\n\n**Net profit total:** €310';
    expect(checkStatedTotals(profit).corrections).toEqual([]);
    const mixed = '- Hotel: €200\n- Flight: $300\n\nTotal: €500';
    expect(checkStatedTotals(mixed).corrections).toEqual([]);
    const code = '```\n- a: €1\n- b: €2\nTotal: €4\n```';
    expect(checkStatedTotals(code).corrections).toEqual([]);
  });

  // Right answers that were changed to wrong ones (Build 343, evaluation journeys MS-51 and CI-046, 22 Dec 2026).
  it.each([
    ['revenue, a unit price and a calculation in one list', '- **Guests:** 35\n- **Price per person:** €10\n- **Revenue:** €350\n- **Food cost:** €5/person × 35 = €175\n- **Packaging (one-off):** €30\n- **Total cost:** €205\n- **Gross profit:** €145'],
    ['a cost line with several amounts', '- Guests: **30**\n- Price per guest: **€12**\n- **Revenue: €360**\n- Food cost: 30 × €6 = €180; plus packaging €30 → **total cost €210**'],
    ['estimates and ranges', '*   **Budget:** ~€25 per liter\n*   **Mid-range:** ~€40 per liter\n*   **Tools:** roughly **€40–€80**\n*   **Total DIY Estimate:** typically between **€100 and €300**'],
    ['a part without a currency', '- Room: €200\n- Breakfast: €30\n- Parking: 15\n\nTotal: €245'],
    ['a refund', '- Room: €200\n- Taxi: €40\n- Refund: €20\n\nTotal: €220'],
  ])('says nothing about %s', (_what, reply) => expect(checkStatedTotals(reply)).toEqual({ text: reply, corrections: [] }));

  it('still adds up a plain list of parts, and each list by itself', () => {
    expect(checkStatedTotals('- Food: €175\n- Packaging: €30\n- **Total cost:** €215').corrections).toEqual([{ stated: '€215', computed: '€205', items: ['€175', '€30'] }]);
    // 10 + 175 + 30 is 215: with an amount above that belongs to no total, nobody can say that it is wrong.
    expect(checkStatedTotals('- Price: €10\n\nThe costs:\n- Food: €175\n- Packaging: €30\n\nTotal: €215').corrections).toHaveLength(0);
    expect(checkStatedTotals('The costs:\n- Food: €175\n- Packaging: €30\n\nTotal: €215').corrections).toHaveLength(1);
  });

  it('corrects a German-format total in the same style', () => {
    const result = checkStatedTotals('- Miete: 1.200,00 €\n- Strom: 89,50 €\n\nGesamtsumme: 1.280,50 €');
    expect(result.text).toContain('Gesamtsumme: 1.289,50 €');
  });
});

describe('a calculate result without a unit says so (Build 311, holdout 2026-12-09: "10000 / 1000 = 10" became "10 megabytes")', () => {
  it('adds the no-unit note to a plain number and leaves clock results alone', () => {
    const note = sixtiesNote('(4*60+20) + (8*60+25) + (3*60+15) + (7*60+0) + (3*60+55)', 1615);
    expect(note).toContain('1615 seconds = 26 min 55 s, written 26:55'); expect(note).toContain('1615 minutes = 26 h 55 min'); expect(`= 1615${note}`.replace(SIXTIES_NOTE, '')).toBe('= 1615');
    expect(sixtiesNote('(61*60+5) + (2*60+3)', 3788)).toContain('1 h 3 min 8 s, written 1:03:08');
    for (const [e, r] of [['3*60 + 2*60', 300], ['4*60+20', 260], ['3*60+15*2 + 2*60+5*3', 345], ['1.5*60+20 + 2*60+0.5', 230.5]] as const) expect(sixtiesNote(e, r), e).toBe('');
    expect(calculationUnitNote('10000 / 1000')).toMatch(/no unit/);
    expect(calculationUnitNote('8.75 * 40')).toMatch(/unit the question asks for/);
    expect(calculationUnitNote('16:25 + 2:35')).toBe('');
  });
});

describe('a total under several parts is not the sum of the last one (packaged app, 27 Dec 2026)', () => {
  const extras = '- Charcoal — €5\n- Plates — €9\n- Ice — €3\n- Decor — €12\n- Heater — €25\n- Reserve — €9';
  const untouched = (text: string) => expect(checkStatedTotals(text)).toEqual({ text, corrections: [] });
  it('parts in a table, in headings, in lists before it', () => {
    untouched(`**Food — €93**\n\n| Item | Price |\n|---|---|\n| Bread | €93 |\n\n**Drinks — €44**\n- Beer — €14\n- Wine — €30\n\n**Extras — €63**\n${extras}\n\n**Total: €200**`);
    untouched(`Food\n- Bread — €50\n- Cheese — €43\n\nExtras\n${extras}\n\nTotal: €156`);
    untouched(`| Rent | €700 |\n\n${extras}\n\nTotal: €763`);
  });
  it('one list with its own wrong total is still put right, also after another one with a right total', () => {
    expect(checkStatedTotals(`${extras}\n\nTotal: €60`).corrections).toHaveLength(1);
    expect(checkStatedTotals(`- a — €1\n- b — €2\nTotal: €3\n\nOther costs:\n${extras}\nTotal: €60`).corrections).toHaveLength(1);
  });
});

describe('a total that is no sum of its lines is left alone', () => {
  const TABLE = '| | Loan (buy) | Lease |\n|---|---|---|\n| Upfront | €0 | €1,500 |\n| Monthly | €278.53 | €249 |\n| Total over 48 months | €13,369.50 | €13,452 |';
  it('upfront, monthly and a total over 48 months, in a table and in a list', () => {
    expect(checkStatedTotals(TABLE)).toEqual({ text: TABLE, corrections: [] });
    for (const t of [TABLE.replace(' over 48 months', ''), TABLE.replace('| Monthly |', '| Payment |'), '- Upfront: €1,500\n- Monthly: €249\n\nTotal over 48 months: €13,452', '- Anzahlung: 1.500 €\n- Monatlich: 249 €\n\nGesamt: 13.452 €', '- Down: €1,500\n- Payment: €249\n\nTotal: €13,452']) expect(checkStatedTotals(t), t).toEqual({ text: t, corrections: [] });
  });
  it('a real slip is still put right', () => {
    expect(checkStatedTotals('| Item | Cost |\n|---|---|\n| Rent | €700 |\n| Food | €310 |\n| Bus | €49 |\n| Total | €1,049 |').text).toContain('| Total | €1,059 |');
    expect(checkStatedTotals('- Rent: €700\n- Food: €310\n- Bus: €49\n\nTotal: €1,049').text).toContain('Total: €1,059');
  });
});
