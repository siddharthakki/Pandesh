import { describe, expect, it } from 'vitest';
import { checkStatedTotals } from '../runtime/arithmeticCheck';
import { ungroundedValues } from '../runtime/outputChecks';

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
