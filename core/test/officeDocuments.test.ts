import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computeSheet, evaluateFormula, writeDocx, writePptx, writeXlsx } from '../runtime/officeDocuments';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { noteRequest } from '../runtime/fileCommit';
import { groupsForText } from '../runtime/chatToolSelection';
import type { OfficeJob } from '../runtime/officeCom';

describe('create_office_document tool', () => {
  const a = createDocumentToolsAdapter({ browserBin: null });
  const call = (args: Record<string, unknown>) => ({ id: 'c', name: 'create_office_document', arguments: args }) as never;

  it('asks the person before writing, and is chosen for office requests', () => {
    expect(a.classify('create_office_document')).toBe('consequential');
    for (const ask of ['make me a budget spreadsheet', 'create a PowerPoint deck about our Q4', 'write a Word document with the party plan'])
      expect(groupsForText(ask).has('documents'), ask).toBe(true);
  });

  it('writes into the selected folder and refuses what it must not do', async () => {
    const ok = await a.run(call({ output: 'budget.xlsx', sheets: [{ name: 'B', rows: [['x', 'n'], ['a', 2], ['b', 3], ['sum', { formula: 'SUM(B2:B3)' }]] }] }), { cwd: dir } as never);
    expect(ok.status).toBe('succeeded');
    expect(ok.output).toMatch(/Saved and verified: .*budget\.xlsx[\s\S]*B!B4 =SUM\(B2:B3\) → 5/);
    const again = await a.run(call({ output: 'budget.xlsx', sheets: [{ name: 'B', rows: [['x']] }] }), { cwd: dir } as never);
    expect(again.output).toMatch(/already exists/);
    expect((await a.run(call({ output: 'notes.txt', blocks: [{ type: 'paragraph', text: 'x' }] }), { cwd: dir } as never)).output).toMatch(/\.docx \(Word\), \.xlsx/);
    expect((await a.run(call({ output: path.join(dir, 'deck.pptx') }), { cwd: dir } as never)).output).toMatch(/needs "slides"/);
  }, 30_000);

  it('never replaces a file that was made there after the look, and leaves no empty file behind', async () => {
    const file = path.join(dir, 'race.xlsx');
    const args = { output: 'race.xlsx', sheets: [{ name: 'B', rows: [['x']] }], get title() { fs.writeFileSync(file, 'made by the person'); return undefined; } };
    const r = await a.run(call(args as never), { cwd: dir } as never);
    expect(r).toMatchObject({ status: 'failed', resultCategory: 'office_exists' });
    expect(fs.readFileSync(file, 'utf8')).toBe('made by the person');
    const bad = await a.run(call({ output: 'bad.xlsx', sheets: [{ name: 'a/b:c*?[]', rows: [['x']] }, { name: 'a/b:c*?[]', rows: [['x']] }] }), { cwd: dir } as never);
    if (bad.status === 'failed') expect(fs.existsSync(path.join(dir, 'bad.xlsx')) && fs.statSync(path.join(dir, 'bad.xlsx')).size === 0).toBe(false);
  });

  it('a deck title no slide carries becomes the first slide (round 2, 2026-12-13)', async () => {
    const r = await a.run(call({ output: 'review.pptx', title: 'Q4 Review', blocks: [{ type: 'heading', level: 1, text: 'Q4 Review' }], slides: [{ title: 'Totals', bullets: ['Total 17.6'] }] }), { cwd: dir } as never);
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/2 slide/);
    expect(r.output.indexOf('Q4 Review')).toBeLessThan(r.output.indexOf('Totals'));
  }, 30_000);

  // Live acceptance "Create a Word document at docs/launch-summary.docx" failed in every run: the folder did not exist yet.
  it('creates the folder a document is asked into when it does not exist yet (relative and full path), with no refusal before the card', async () => {
    const blocks = [{ type: 'heading', text: 'Launch Summary' }, { type: 'paragraph', text: 'The launch is on 2026-12-01.' }];
    const rel = await a.run(call({ output: 'docs/launch-summary.docx', title: 'Launch Summary', blocks }), { cwd: dir } as never);
    expect(rel.status, rel.output).toBe('succeeded');
    expect(fs.statSync(path.join(dir, 'docs', 'launch-summary.docx')).size).toBeGreaterThan(1000);
    const full = path.join(dir, 'new', 'deeper', 'plan.docx');
    expect(a.precheck!('create_office_document', { output: full, blocks })).toBeNull();
    expect((await a.run(call({ output: full, blocks }), { cwd: dir } as never)).status).toBe('succeeded');
    expect(fs.existsSync(full)).toBe(true);
  }, 30_000);
});

describe('formulas only Excel can calculate, in a new workbook (2026-12-22)', () => {
  const sheets = [{ name: 'Products', rows: [['ID', 'Price'], ['P1', 4.5]] }, { name: 'Orders', rows: [['Product', 'Qty', 'Price'], ['P1', 2, '=VLOOKUP(A2,Products!A:B,2,FALSE)'], ['P9', 1, '=VLOOKUP(A3,Products!A:B,2,FALSE)'], ['Sum', '=SUM(B2:B3)', null]] }];
  // One adapter, as in the app: it remembers which new file failed its check.
  let respond: (job: OfficeJob) => Promise<never>;
  const adapter = createDocumentToolsAdapter({ browserBin: null, officeRun: (job) => respond(job) });
  const adapterWith = (run: unknown) => { respond = run as typeof respond; return adapter; };
  const write = (output: string, officeRun: NonNullable<Parameters<typeof createDocumentToolsAdapter>[0]>['officeRun']) => adapterWith(officeRun).run({ id: 'c', name: 'create_office_document', arguments: { output, sheets } } as never, { cwd: dir } as never);
  const answer = (second: unknown) => async (job: OfficeJob) => {
    expect(job.recalc).toEqual([{ sheet: 'Orders', cell: 'C2' }, { sheet: 'Orders', cell: 'C3' }]);
    fs.copyFileSync(job.source!, job.output);
    const cell = (c: string, value: unknown) => ({ sheet: 'Orders', cell: c, kind: 'formula', formula: `=${c}`, value, text: String(value) });
    return { ok: true, output: '', category: '', result: { ok: true, app: 'excel', steps: [], problems: [], released: true, instance: null, after: { cells: [cell('C2', 4.5), cell('C3', second)] } } };
  };
  it('gives the results Excel calculated, and leaves one file', async () => {
    const r = await write('calc.xlsx', answer(7));
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/Orders!B4 =SUM\(B2:B3\) → 3[\s\S]*calculated by Excel and read back: Orders!C2 = 4\.5; Orders!C3 = 7/);
    expect(r.output).not.toMatch(/not checked/);
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('calc'))).toEqual(['calc.xlsx']);
  });
  it('an error is a problem that names the cell; without an answer from Excel nothing is claimed', async () => {
    expect((await write('na.xlsx', answer(-2146826246))).output).toMatch(/check FAILED[\s\S]*PROBLEM: Orders!C3 =C3 shows the error #N\/A/);
    expect((await write('na.xlsx', answer(7))).status).toBe('succeeded'); // corrected under the same name
    const none = await write('none.xlsx', async () => ({ ok: false, output: 'x', category: 'office_app_timeout', result: null }));
    expect(none.status).toBe('succeeded');
    expect(none.output).toMatch(/not checked[^\n]*Orders!C2, Orders!C3[\s\S]*Excel did not answer now, so Excel calculates those cells when the person opens the file: do not state their results/);
  });
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-office-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Office files Pandesh writes and reads back (Build 256)', () => {
  it('evaluates the formulas it can check, and says null for the rest', () => {
    const grid: Record<string, number> = { '1:1': 10, '2:1': 20, '3:1': 30.5 };
    const v = (r: number, c: number) => grid[`${r}:${c}`] ?? null;
    expect(evaluateFormula('=SUM(A1:A3)', v)).toBe(60.5);
    expect(evaluateFormula('=AVERAGE(A1:A2)*2+1', v)).toBe(31);
    expect(evaluateFormula('ROUND(A3/3, 2)', v)).toBe(10.17);
    expect(evaluateFormula('=(A1+A2)^2', v)).toBe(900);
    expect(evaluateFormula('=VLOOKUP(1,A1:B3,2,FALSE)', v)).toBeNull();
    // Chained formulas resolve in order.
    const r = computeSheet([['Item', 'Price'], ['Tea', 4], ['Cake', 6], ['Total', { formula: 'SUM(B2:B3)' }], ['With VAT', { formula: 'B4*1.19' }]]);
    expect(r.get('4:2')).toBe(10);
    expect(r.get('5:2')).toBeCloseTo(11.9);
  });
  it('rounds halves away from zero, as Excel does, also for negative amounts', () => {
    expect(evaluateFormula('ROUND(-1.5,0)', () => null)).toBe(-2);
    expect(evaluateFormula('ROUND(-2.5,0)', () => null)).toBe(-3);
    expect(evaluateFormula('ROUND(1.5,0)', () => null)).toBe(2);
    expect(evaluateFormula('ROUND(-1.25,1)', () => null)).toBe(-1.3);
    // The saved result must be the one Excel shows after it recalculates, or the file changes under the person's eyes.
    expect(evaluateFormula('ROUND(A1,0)', (_r, _c) => -1.5)).toBe(-2);
  });
  it('a cell that depends on something Pandesh cannot evaluate is not known, never 0 (2026-12-22)', () => {
    const f = (formula: string) => ({ formula });
    const r = computeSheet([
      ['Qty', 'Price', 'Net', 'Note'],
      [2, f('VLOOKUP("P1",Products!A:C,3,FALSE)'), f('A2*B2'), 'gift'],
      [3, 5, f('A3*B3'), f('D2+1')],
      [f('SUM(C2:C3)'), f('SUM(A2:A3)'), f('A5'), f('D4')],
      [f('B4+1'), null, f('B5+1'), f('SUM(D1:D2)')],
    ]);
    const at = (k: string) => r.get(k);
    expect([at('2:2'), at('2:3'), at('4:1')]).toEqual([null, null, null]); // the lookup, its product, their total
    expect([at('3:3'), at('4:2'), at('5:1'), at('4:3')]).toEqual([15, 5, 6, 6]); // the rest, also when it stands further down
    expect([at('3:4'), at('4:4')]).toEqual([null, null]); // text in arithmetic; a formula on itself
    expect([at('5:3'), at('5:4')]).toEqual([1, 0]); // an empty cell is 0; text in a range is skipped
  });
  it('a workbook with lookups across sheets is saved and says what it did not check', async () => {
    const f = (formula: string) => ({ formula });
    const r = await writeXlsx(path.join(dir, 'lookups.xlsx'), [
      { name: 'Products', rows: [['ID', 'Price'], ['P1', 4.5]] },
      { name: 'Orders', rows: [['Product', 'Qty', 'Price', 'Net'], ['P1', 2, f('VLOOKUP(A2,Products!A:B,2,FALSE)'), f('B2*C2')]] },
      { name: 'Summary', rows: [['Net', f('SUMIFS(Orders!D:D,Orders!A:A,"P1")')], ['Total', f('SUM(B1:B1)')]] },
    ]);
    expect(r.problems).toEqual([]);
    expect(r.facts.join(' ')).toMatch(/not checked .*Orders!C2, Orders!D2, Summary!B1, Summary!B2/);
  });

  it('writes a Word document and finds every heading, line and table cell in the saved file', async () => {
    const r = await writeDocx(path.join(dir, 'plan.docx'), 'Party plan', [
      { type: 'heading', text: 'Guests', level: 1 },
      { type: 'paragraph', text: 'Twelve people on Saturday.' },
      { type: 'bullets', items: ['Cake', 'Lemonade'] },
      { type: 'numbered', items: ['Buy decorations', 'Send invites'] },
      { type: 'table', rows: [['Task', 'Owner'], ['Cake', 'Anna']] },
    ]);
    expect(r.problems).toEqual([]);
    expect(r.verified).toBe(true);
    expect(r.facts.join(' ')).toMatch(/1 table/);
  }, 30_000);

  it('writes an Excel budget whose formula results are stored and recomputed on read-back', async () => {
    const titled = await writeXlsx(path.join(dir, 'titled.xlsx'), [{ name: 'S', rows: [['a', 1]] }], 'Q4 "Müller & Söhne" <plan>');
    expect(titled.problems).toEqual([]);
    expect(titled.facts.join('\n')).toContain('the title "Q4 "Müller & Söhne" <plan>" is saved with the file; that is complete, and the cells stay as they are');
    const r = await writeXlsx(path.join(dir, 'budget.xlsx'), [{ name: 'Budget', rows: [
      ['Item', 'Cost'], ['Rent', 900], ['Food', 320.5], ['Total', { formula: '=SUM(B2:B3)' }], ['Per week', { formula: 'ROUND(B4/4.33,2)' }], ['Lookup', { formula: 'VLOOKUP("Rent",A2:B3,2,FALSE)' }],
    ] }]);
    expect(r.problems).toEqual([]);
    expect(r.verified).toBe(true);
    expect(r.facts.join(' ')).toMatch(/Budget!B4 =SUM\(B2:B3\) → 1220\.5/);
    expect(r.facts.join(' ')).toMatch(/not checked .*Budget!B6/);
  }, 30_000);

  it('writes a PowerPoint deck and finds every slide title and bullet', async () => {
    const r = await writePptx(path.join(dir, 'deck.pptx'), 'Q4', [
      { title: 'Results', bullets: ['Revenue up 12%', 'Two new clients'] },
      { title: 'Next steps', bullets: ['Hire one designer'], notes: 'Keep it short' },
    ]);
    expect(r.problems).toEqual([]);
    expect(r.verified).toBe(true);
    expect(r.facts[0]).toMatch(/2 slide/);
  }, 30_000);
});

describe('a deck whose slides were all given (2026-12-23)', () => {
  it('is not called partly done because its title stands on no slide', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-title-'));
    try {
      noteRequest('deck-title', 'Make a presentation with two slides.', Date.now());
      const a = createDocumentToolsAdapter({ browserBin: null });
      const r = await a.run({ id: 't', name: 'create_office_document', arguments: { output: 'trip.pptx', title: 'Trip of class 6b', slides: [{ title: 'Dates', bullets: ['18 May'] }, { title: 'Costs', bullets: ['245 euros'] }] } } as never, { cwd: dir, correlationId: 'deck-title' } as never);
      expect([r.status, r.output]).toEqual(['succeeded', expect.stringContaining('trip.pptx')]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('an edit that does not say which file it means (2026-12-23)', () => {
  it('makes no new file with only the change in it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-nothing-'));
    try {
      const a = createDocumentToolsAdapter({ browserBin: null });
      const r = await a.run({ id: 't', name: 'office_app_edit', arguments: { app: 'excel', operations: [{ op: 'set_cell', cell: 'A1', value: 'Holiday Costs' }], output: 'costs_fixed.xlsx', replace_source: true } } as never, { cwd: dir } as never);
      expect(r.status).toBe('failed'); expect(r.output).toMatch(/no "source" was given and costs_fixed\.xlsx does not exist/);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
