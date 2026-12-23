/** A sheet whose figures nobody gave and nothing worked out goes back once. */
import { describe, expect, it } from 'vitest';
import { mentalFigures, mentalFiguresReturn } from '../runtime/mentalFigures';

const SOURCE = 'item,price,unit\nFlat,118,per night\nTrain,64.50,per person\nFood,95,per day\nTotal of last year: 1.250,00\n64.50 * 4 = 258';
const ASKED = 'We are 4 people for 7 nights. Make an Excel file with what everything costs.';
const values = (rows: unknown[], source = SOURCE, asked = ASKED) => mentalFigures({ output: 'a.xlsx', sheets: [{ name: 'Costs', rows }] }, source, asked).map((f) => f.value);

describe('figures from nowhere', () => {
  it('names what was multiplied in the head, with its row', () => {
    const found = mentalFigures({ sheets: [{ rows: [['Item', 'Total'], ['Flat (7 nights)', 786], ['Train', 258], ['Food', '665 €']] }] }, SOURCE, ASKED);
    expect(found).toEqual([{ value: 786, row: 'Flat (7 nights)' }, { value: 665, row: 'Food' }]);
    expect(mentalFiguresReturn(found)).toMatch(/^NOT WRITTEN YET: 786 \("Flat \(7 nights\)"\), 665 \("Food"\) stand in no file/);
  });
  it('is quiet about figures that were read, asked, calculated, rounded, small, or worked out by the sheet', () => {
    expect(values([['Flat', 118, 7, { formula: 'B2*C2' }], ['Train', 64.5, 4, '=B3*C3'], ['Train together', 258], ['Last year', 1250], ['Year', 2026], ['Train, about', 65], ['x', { value: 95 }]])).toEqual([]);
    expect(values([['a', 118], ['b', 95], ['c', 48.5]], 'a,b,c\n118,95,48.5')).toEqual([]);
  });
  it('is quiet when there is no source: the figures are the model\'s to choose', () => {
    expect(values([['Cake', 45], ['Drinks', 80]], '', 'Make a sample budget for a party.')).toEqual([]);
  });
});
