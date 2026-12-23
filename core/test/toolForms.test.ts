import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveTimeExpression } from '../domain/timeResolution';
import { evaluateExpression } from '../runtime/arithmeticCheck';
import { createDocumentToolsAdapter, normalizeDocBlocks } from '../runtime/documentToolsCapability';
import { blocksToMarkdown, contentToCsv } from '../runtime/officeMarkdown';

// Forms that a local model really sent and that were refused (recorded runs, December 2026).
describe('forms that have one meaning are taken', () => {
  it('calculate', () => {
    for (const [expression, value] of [['round(1220 * 0.94)', '1147'], ['2028 % 4', '0'], ['28 % 4 = 0', 'true'], ['112515.06 - 112515.06 + 40.013.44', '40013.44'], ['15.895,77 + 0', '15895.77'], ['1,250.00 + 1', '1251'],
      ['"14:30" + "0:30"', '15:00'], ['min(8450, 7990, 9120)', '7990'], ['max(1.5; (2 + 1) * 2)', '6'], ['7990 < 8450 and 7990 < 9120', 'true'], ['9:05 > 10:00', 'false'], ['round(10 / 3, 2)', '3.33'], ['-7 % 3', '2'], ['1250 + 40 =', '1290'], ['12,5 * 2', '25']]) expect(evaluateExpression(expression), expression).toBe(value);
  });
  it('calculate still says no where a number can be read in two ways', () => {
    expect(() => evaluateExpression('1,250 + 1')).toThrow(/two ways/);
    expect(() => evaluateExpression('200 + 19%')).toThrow(/percentage/);
    expect(() => evaluateExpression('(12 * 2')).toThrow(/missing \)/);
    expect(() => evaluateExpression('process.exit(1)')).toThrow(/only numbers/);
  });
  it('resolve_time', () => {
    const at = (e: string) => { const r = resolveTimeExpression(e, Date.UTC(2026, 11, 23), 'Europe/Berlin'); return 'error' in r ? r.error : r.date; };
    expect([at('February 2028'), at('end of Q4 2026'), at('beginning of Q4 2026'), at('end of February 2028')]).toEqual(['2028-02-01', '2026-12-31', '2026-10-01', '2028-02-29']);
  });
  it('blocks of a document', () => {
    const blocks = (raw: unknown) => { const r = normalizeDocBlocks(raw); return 'problem' in r ? r.problem : r.blocks; };
    expect(blocks([{ type: 'bullets', items: [{ text: 'Tent' }, 'Pad'] }])).toEqual([{ type: 'bullets', items: ['Tent', 'Pad'] }]);
    expect(blocks([{ type: 'bullets', text: '1. Passport' }, { type: 'bullets', text: '2. Charger' }, { type: 'paragraph', text: 'x' }])).toEqual([{ type: 'bullets', items: ['Passport', 'Charger'] }, { type: 'paragraph', text: 'x' }]);
    expect(blocks([{ type: 'bullets', text: 'To pack:', items: ['Passport'] }])).toEqual([{ type: 'paragraph', text: 'To pack:' }, { type: 'bullets', items: ['Passport'] }]);
    expect(blocks([{ type: 'bullets', items: [{ name: 'a', price: 'b' }] }])).toMatch(/every entry of "items" is one text/);
    expect(blocks([{ type: 'table', content: '| a | b |\n| :--- | --- |\n| 1 | 2 |' }])).toEqual([{ type: 'table', rows: [['a', 'b'], ['1', '2']] }]);
  });
  it('the same content as Markdown and as CSV', () => {
    expect(blocksToMarkdown([{ type: 'heading', level: 2, text: 'Trip' }, { type: 'numbered', items: ['a', 'b'] }, { type: 'table', rows: [['x', 'y|z'], ['1', '2']] }], 'Plan')).toBe('# Plan\n\n## Trip\n\n1. a\n2. b\n\n| x | y\\|z |\n| --- | --- |\n| 1 | 2 |\n');
    expect(contentToCsv({ sheets: [{ rows: [['No', 'Total, EUR'], ['1', 12.5]] }] })).toBe('No,"Total, EUR"\n1,12.5\n');
    expect(contentToCsv({ sheets: [{ rows: [['1', { formula: 'A1' }]] }] })).toBeNull();
  });
});
it('an Excel step that is only a cell and what goes in it sets that cell', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-cell-'));
  try {
    const check = (step: unknown) => createDocumentToolsAdapter({}).precheck!('office_app_edit', { app: 'excel', output: path.join(dir, 'b.xlsx'), operations: [step] });
    expect([check({ cell: 'B2', value: 12 }), check({ sheet: 'Costs', cell: 'B3', formula: 'SUM(B1:B2)' })]).toEqual([null, null]);
    for (const step of [{ cell: 'B2' }, { cell: 'B2', value: 1, formula: 'A1' }, { cell: 'B2', value: 1, colour: 'red' }]) expect(check(step), JSON.stringify(step)).toMatch(/^NOT DONE: (?!NOT DONE)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
