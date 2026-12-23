/** A workbook works out itself what can be worked out (holiday budget, 23 December 2026: "the train price can still change"). */
import { describe, expect, it } from 'vitest';
import { liveFiguresNote, withLiveFigures } from '../runtime/liveFigures';
import { computeSheet, type CellInput } from '../runtime/officeDocuments';

const f = (formula: string) => ({ formula });
const HOLIDAY: CellInput[][] = [['Holiday costs'], [''], ['Item', 'How many', 'Each', 'Total'], ['Flat', 7, 118, 826], ['Train', 4, 64.5, 258], ['Ferry', 4, 31, 124], ['Bike hire', 1, 48, 48], ['', '', 'Altogether', 1256]];

describe('figures that follow', () => {
  it('quantity times price, and the total below: formulas with the same values', () => {
    const live = withLiveFigures(HOLIDAY);
    expect(live.slice(3).map((r) => r[3])).toEqual([f('B4*C4'), f('B5*C5'), f('B6*C6'), f('B7*C7'), f('SUM(D4:D7)')]);
    expect(live.slice(3).map((r) => r.slice(0, 3))).toEqual(HOLIDAY.slice(3).map((r) => r.slice(0, 3)));
    expect(computeSheet(live).get('8:4')).toBe(1256);
    expect(withLiveFigures(live)).toEqual(live);
    // The model made the line totals formulas and wrote the sum by hand.
    expect(withLiveFigures([...live.slice(0, 7), HOLIDAY[7]])).toEqual(live);
    expect(liveFiguresNote([{ rows: live }])).toMatch(/D4 \(=B4\*C4\).*D8 \(=SUM\(D4:D7\)\)/);
  });
  it('a product written out in numbers reads the cells instead; any other formula stays', () => {
    const rows: CellInput[][] = [['Item', 'n', 'Each', 'Total'], ['Flat', 7, 118, f('7*118')], ['Train', 4, 64.5, f('4*64.50')], ['Sum', '', '', f('SUM(D2:D3)')], ['Each of us', '', '', f('D4/4')]];
    expect(withLiveFigures(rows).slice(1).map((r) => r[3])).toEqual([f('B2*C2'), f('B3*C3'), f('SUM(D2:D3)'), f('D4/4')]);
    expect(withLiveFigures([['a', f('2+3')], ['b', f('NOW()')]])).toEqual([['a', f('2+3')], ['b', f('NOW()')]]);
  });
  it('a total under single amounts, also after an empty row', () => {
    expect(withLiveFigures([['Rent', 900], ['Food', 300], ['Total', 1200]])[2][1]).toEqual(f('SUM(B1:B2)'));
    expect(withLiveFigures([['Rent', 900], ['Food', 300], [], ['Total', 1200]])[3][1]).toEqual(f('SUM(B1:B2)'));
  });
  it('nothing is made up: one row, one row that does not fit, numbers that only happen to stand there', () => {
    for (const rows of [
      [['Item', 'n', 'each', 'total'], ['Flat', 7, 118, 826]],
      [['Flat', 7, 118, 826], ['Train', 4, 64.5, 258], ['Ferry', 4, 31, 120]],
      [['a', 1, 5, 5], ['b', 1, 7, 7]],
      [['Year', 2024], ['Year', 2025], ['Year', 2026]],
      [['x', 3], ['y', 4], ['z', 9]],
      [['x', 3], ['y', 4], ['z', 7]],
      [['only text']],
    ] as CellInput[][][]) expect(withLiveFigures(rows)).toEqual(rows);
    expect(liveFiguresNote([{ rows: [['a', 1]] }])).toBeNull();
  });
});
