import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { computeSheet, evaluateFormula, writeDocx, writePptx, writeXlsx } from '../runtime/officeDocuments';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { groupsForText } from '../runtime/chatToolSelection';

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
