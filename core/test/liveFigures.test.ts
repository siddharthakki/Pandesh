/** A workbook works out itself what can be worked out (holiday budget, 23 December 2026: "the train price can still change"). */
import { describe, expect, it } from 'vitest';
import { bakedInNumbers, circularFormula, liveFiguresNote, pulledIntoColumns, withLiveFigures } from '../runtime/liveFigures';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { computeSheet, writeXlsx, type CellInput } from '../runtime/officeDocuments';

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
  it('numbers inside the formulas of a list are no cells to change; one alone, and formulas that read cells, are fine', () => {
    expect(bakedInNumbers([['What', 'Total', 'Each'], ['Flat', f('118*7'), f('(118*7)/4')], ['Total', f('SUM(B2:B2)'), f('B3/4')]])).toMatch(/^B2, C2 have their numbers inside the formula \(=118\*7\).*"=B2\*C2"/);
    expect(bakedInNumbers([['a', f('24*60')], ['b', f('B1*2')], ['c', f('-5')], ['d', 3]])).toBeNull();
  });
  it('a formula that reads its own cell is named, also through another one; ordinary sheets have none', () => {
    expect(circularFormula([['Item', 'Total'], ['Flat', f('SUM(B2:B7)')], ['Train', f('SUM(B3:B7)')]])).toMatch(/^B2 reads itself: =SUM\(B2:B7\)/);
    expect(circularFormula([[f('B1+1'), f('A1*2')]])).toMatch(/^A1 reads itself/);
    expect(circularFormula([['a', f('Costs!B1:B9')], ['b', f('SUM($B$1:B1)')], ['c', f('IF(A3="B3",1,2)')]])).toBeNull();
    expect(circularFormula(withLiveFigures(HOLIDAY))).toBeNull();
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
  it('a column is as wide as its texts, not as wide as a title above the table; a width that was given stays', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-width-')); const file = path.join(dir, 'a.xlsx');
    try {
      await writeXlsx(file, [{ name: 'A', rows: [['The costs of our holiday at the lake in the summer'], ['Item', 'Price per unit (EUR)'], ['Ferry (there and back)', 31]], columnWidths: [0, 12] }]);
      const wb = new (await import('exceljs')).default.Workbook(); await wb.xlsx.readFile(file); const width = (c: number) => wb.getWorksheet('A')!.getColumn(c).width!;
      expect(width(1)).toBeGreaterThanOrEqual(22); expect(width(1)).toBeLessThan(35); expect(width(2)).toBe(12);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('a total that slipped out of its column', () => {
  const table = (share: string) => [['Item', 'Amount', 'Price', 'Total'], ['Flat', 7, 118, { formula: 'B2*C2' }], ['Train', 4, 64.5, { formula: 'B3*C3' }], ['TOTAL', '', '', '', { formula: 'SUM(D2:D3)' }], ['Per person', '', '', '', { formula: share }]];
  it('goes where the formula below it looks for it', () => {
    const rows = pulledIntoColumns(table('D4/4') as never);
    expect(rows[3]).toEqual(['TOTAL', '', '', { formula: 'SUM(D2:D3)' }]);
    expect(rows[4]).toHaveLength(5); // nothing reads it: it stays where it was put
  });
  it('stays when the formula reads it where it stands', () => { expect(pulledIntoColumns(table('E4/4') as never)).toEqual(table('E4/4')); });
  it('also with a title row above the table: the total goes where the formula looks for it', () => {
    const rows = pulledIntoColumns([
      ['Holiday costs'],
      ['Item', 'Amount', 'Price', 'Total'],
      ['Flat', 7, 118, { formula: 'B3*C3' }],
      ['Train', 4, 64.5, { formula: 'B4*C4' }],
      ['TOTAL', '', '', '', { formula: 'SUM(D3:D4)' }],
      ['Per person', '', '', '', { formula: 'D5/4' }],
    ] as never);
    expect(rows[4]).toEqual(['TOTAL', '', '', { formula: 'SUM(D3:D4)' }]);
    expect(rows[5]).toHaveLength(5); // nothing reads E6: it stays where it was put
  });
});