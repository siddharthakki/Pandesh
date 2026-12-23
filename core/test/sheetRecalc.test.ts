/** "Change a price and the total follows" is tried out in a copy before it may be said (23 Dec 2026: the line totals were fixed numbers). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { writeXlsx, type CellInput } from '../runtime/officeDocuments';
import { fixedFiguresNote, recalcGap, saysItRecalculates, withholdRecalcClaims } from '../runtime/sheetRecalc';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';

const f = (formula: string) => ({ formula });
const HEAD = ['Item', 'Quantity', 'Price each', 'Total'];
const fixed: CellInput[][] = [HEAD, ['Chairs', 4, 30, 120], ['Lamps', 2, 25, 50], ['Total', null, null, f('SUM(D2:D3)')]];
const live: CellInput[][] = [HEAD, ['Chairs', 4, 30, f('B2*C2')], ['Lamps', 2, 25, f('B3*C3')], ['Total', null, null, f('SUM(D2:D3)')]];
const half: CellInput[][] = [HEAD, ['Chairs', 4, 30, f('B2*C2')], ['Lamps', 2, 25, 50], ['Total', null, null, f('SUM(D2:D3)')]];
const sheet = (rows: CellInput[][], name = 'Costs') => [{ name, rows }];

describe('one figure changed in a copy', () => {
  it('fixed line totals: the sum does not follow; formulas: it does', () => {
    expect(recalcGap(sheet(fixed), 'If you change the lamp price, the total updates.')).toEqual({ input: 'C3', label: 'Lamps, Price each', total: 'D4' });
    expect(recalcGap(sheet(live), 'If you change the lamp price, the total updates.')).toBeNull(); expect(recalcGap(sheet(live), 'The total updates automatically.')).toBeNull();
    expect(recalcGap(sheet([HEAD, ['Chairs', 4, 30, 120]]), 'It updates automatically.')).toMatchObject({ total: null });
  });
  it('the figure that is named counts; "any price" means all of them', () => { expect(recalcGap(sheet(half), 'Change the chair price and the total updates.')).toBeNull(); expect(recalcGap(sheet(half), 'If you change a price, the total updates.')).toMatchObject({ input: 'C3' }); });
  it('a formula only Excel computes, and one on another sheet, are followed by what they read', () => {
    const two = [...sheet(live), { name: 'Sum up', rows: [['Total for all', f('SUMIF(Costs!D2:D3,">0")')]] as CellInput[][] }];
    expect(recalcGap([two[0], two[1]], 'Change the lamp price and the total updates.')).toBeNull(); expect(recalcGap([{ name: 'Costs', rows: fixed.slice(0, 3) }, two[1]], 'Change the lamp price and the total updates.')).toMatchObject({ input: 'Costs!C3' });
  });
  it('a sheet of single amounts', () => expect(recalcGap(sheet([['What', 'Amount'], ['Rent', 900], ['Food', 300], ['Total', f('SUM(B2:B3)')]]), 'The total updates automatically when you change an amount.')).toBeNull());
});
it.each(['If you update the lamp price, the total will update automatically.', 'It has live formulas.', 'The totals recalculate automatically.', 'Wenn du einen Preis änderst, wird die Summe automatisch aktualisiert.', 'Die Summe berechnet sich automatisch neu.'])('says it recalculates: %s', (s) => expect(saysItRecalculates(s)).toBe(true));
it.each(['The total is 170.', 'I updated the table.', 'The total does not update automatically.', 'Should the total update automatically?', 'If you change your mind, tell me.'])('does not: %s', (s) => expect(saysItRecalculates(s)).toBe(false));
it('the model is told at once which figures are fixed', () => { expect(fixedFiguresNote([{ rows: fixed }])).toMatch(/D2, D3 are fixed numbers.*"B2\*C2"/); expect(fixedFiguresNote([{ rows: live }])).toBeNull(); expect(fixedFiguresNote([{ rows: [['Year', 'A', 'B'], [2025, 10, 12], [2026, 11, 14]] }])).toBeNull(); });

describe('with a real file', () => {
  let h: PiHarness | undefined; let dir = ''; afterEach(async () => { await h?.close(); h = undefined; if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ''; });
  it('the false sentence is replaced, the rest and the file stay', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recalc-')); const file = path.join(dir, 'costs.xlsx'); await writeXlsx(file, sheet(fixed)); const bytes = fs.readFileSync(file);
    const r = await withholdRecalcClaims('The file costs.xlsx is ready. If you change the lamp price, the total updates automatically. The total is 170.', [file]);
    expect(r.withheld).toHaveLength(1); expect(r.text).toMatch(/^The file costs\.xlsx is ready\. The sheet does not recalculate this by itself: .*C3 \(Lamps, Price each\).*D4 stayed the same.* The total is 170\.$/); expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    await writeXlsx(file, sheet(live)); expect((await withholdRecalcClaims('If you change the lamp price, the total updates automatically.', [file])).withheld).toEqual([]);
  });
  it('in a whole turn: what Pandesh can put right itself is right, and may be said', async () => {
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: sequence([{ tool: { name: 'create_office_document', args: { output: 'costs.xlsx', sheets: sheet(fixed) } } }], { text: 'I created costs.xlsx. If you change a price, the total updates automatically.' }) });
    const t = await h.run('Make an Excel file costs.xlsx with four chairs at 30 and two lamps at 25, and the total.');
    expect(JSON.stringify(t.modelCalls[1].messages)).toMatch(/follow when a figure is changed: D2 \(=B2\*C2\)/); expect(t.reply).toMatch(/updates automatically/);
  }, 90_000);
  it('in a whole turn: not said, and the turn is not "done"', async () => {
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: sequence([{ tool: { name: 'create_office_document', args: { output: 'costs.xlsx', sheets: sheet([HEAD, ['Chairs', 4, 30, 120], ['Total', null, null, f('SUM(D2:D2)')]]) } } }], { text: 'I created costs.xlsx. If you change a price, the total updates automatically.' }) });
    const t = await h.run('Make an Excel file costs.xlsx with four chairs at 30 and two lamps at 25, and the total.');
    expect(JSON.stringify(t.modelCalls[1].messages)).toContain('wrote as a number or inside a text does not follow'); expect(t.reply).toMatch(/does not recalculate this by itself/); expect(t.reply).not.toMatch(/updates automatically/); expect(getTurnReceipt(h.db, t.attemptId)!.state).toBe('PARTIAL');
  }, 90_000);
});
