import { describe, expect, it } from 'vitest';
import { checkStatedTotals } from '../runtime/arithmeticCheck';
import { ungroundedValues } from '../runtime/outputChecks';
import { amountsWithoutSource } from '../runtime/amountsInAnswer';

// A note under a right answer is worse than no note. Every case here has a right twin that must stay as it was written.
const lists = (total: string) => `Food:\n- Bread: €4\n- Cheese: €9\n\nDrinks:\n- Juice: €6\n- Water: €3\n\nTotal: ${total}`;
const table = (total: string) => `| Item | Price |\n|---|---|\n| Lamp | €30 |\n| Rug | €45 |\n| **Total** | **${total}** |`;

describe('a total under several lists', () => {
  it('stays when it is all of them, and stays when it is only the last ones', () => {
    for (const right of ['€22', '€9']) expect(checkStatedTotals(lists(right)).text).toBe(lists(right));
  });
  it('is not changed when it fits nothing: the person is told what the lists add up to', () => {
    expect(checkStatedTotals(lists('€32')).text).toBe(`${lists('€32')}\n\n**Checked by Pandesh:** the lists above add up to €22, not €32.`);
  });
});

describe('a total at the end of a table', () => {
  it('stays when it is right', () => { expect(checkStatedTotals(table('€75')).text).toBe(table('€75')); });
  it('is corrected in its cell when it is wrong', () => {
    const { text, corrections } = checkStatedTotals(table('€85'));
    expect(text).toContain('| **Total** | **€75** |'); expect(text).toContain('**Corrected by Pandesh:**'); expect(corrections).toHaveLength(1);
  });
  it('is left alone with prices per piece, a subtotal, or a line that is no plain amount', () => {
    for (const t of ['| Item | Unit price |\n|---|---|\n| Lamp | €30 |\n| Rug | €45 |\n| Total | €85 |', '| Item | Price |\n|---|---|\n| Lamp | €30 |\n| Rug | €45 |\n| Subtotal | €75 |\n| Delivery | €9 |\n| Total | €85 |', '| Item | Price |\n|---|---|\n| Lamp | €30 |\n| Rug | 2 x €45 |\n| Total | €85 |']) expect(checkStatedTotals(t).text).toBe(t);
  });
});

describe('figures in a written page that were not read', () => {
  const bill = 'Tyres 346.00 EUR\nNet 406.00 EUR\nVAT 77.14 EUR\nTotal 483.14 EUR';
  it('knows opening hours and a share of two read figures', () => {
    expect(ungroundedValues('Open 8.30 to 17.15', bill)).toEqual([]);
    expect(ungroundedValues('Tyres are 85.2 percent of the net price', bill)).toEqual([]);
  });
  it('still names a wrong figure and a wrong share', () => {
    expect(ungroundedValues('Net 406.00, tax 77.41', bill)).toEqual(['77.41']);
    expect(ungroundedValues('Tyres are 58.2 percent of the net price', bill)).toEqual(['58.2']);
  });
});

// A follow-up that reads nothing: "your costs drop from A to B" was worked out in the head and was wrong, and nothing looked at it.
describe('a change worked out in the head', () => {
  const before = 'The fixed costs are 210.40 € a month: Gym 31.50 €, Films 11.90 €, Phone 17.00 €, Power 150.00 €.';
  const says = (answer: string) => amountsWithoutSource(answer, { tools: '', other: before });
  const rows = '| Films | 11.90 € |\n| Gym | 31.50 € |\n\n';
  it('is named when it fits nothing in the answer', () => {
    expect(says(`${rows}Your fixed costs drop from 210.40 € to ~180.40 € (after Films).`)).toEqual(['180.40 €']);
    expect(says(`${rows}Die Kosten sinken von **210.40 €** auf **189.50 €** ohne Films.`)).toEqual(['189.50 €']);
  });
  it('stays when it is right: one of them, both of them, a percentage, half', () => {
    for (const right of ['210.40 € to ~198.50 €', '210.40 € per month to 167.00 €', '210.40 € → **178.90 €**']) expect(says(`${rows}It drops from ${right}.`)).toEqual([]);
    expect(says('With 10 % off it drops from 210.40 € to 189.36 €.')).toEqual([]);
    expect(says('Shared by two it drops from 210.40 € to 105.20 €.')).toEqual([]);
  });
  it('is not asked of a guess, a price range or a figure the person gave', () => {
    for (const other of ['It could drop from 210.40 € to about 180 €.', 'A gym costs from 19.90 € to 44.90 € a month.', 'Power went from 150.00 € to 31.50 €.', 'Phone 17.00 €. Films 11.90 €. A new plan costs 9.99 €.']) expect(says(other)).toEqual([]);
  });
});
