import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { toolsWithheldForOwnData } from '../runtime/chatToolSelection';
import { writeDocx } from '../runtime/officeDocuments';
import { afterToolResult, createPiHarness, OFFER_FAKE_TOOLS, type PiHarness, type TurnRecord } from './support/piHarness';

/**
 * A question about a workbook stopped at an approval card, three times out of three (packaged 343, 2026-12-22): the model asked
 * office_app_edit to open it. These run a whole turn: the model's call, Core's dispatch, the card or none, and the answer.
 */
let h: PiHarness | undefined; let started: string[] = [];
afterEach(async () => { await h?.close(); h = undefined; started = []; });

const LOCKED = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64), Buffer.from('EncryptedPackage', 'utf16le')]);
async function turn(file: string, make: (full: string) => Promise<unknown> | void, args: (full: string) => Record<string, unknown>): Promise<{ seen: string; t: TurnRecord; before: Buffer; full: string }> {
  let seen = ''; let step = 0; let full = '';
  const office = createDocumentToolsAdapter({ browserBin: null, officeShow: async () => ({ shown: true, text: 'shown' }), officeRun: async (job) => { started.push(job.source ?? ''); return { ok: true, output: 'opened in the app', category: 'office_app_verified', result: null }; } });
  h = await createPiHarness({
    capabilities: [office], answer: 'reject',
    script: (call) => {
      step += 1;
      if (step === 1) return OFFER_FAKE_TOOLS;
      if (step === 2) return { tool: { name: 'office_app_edit', args: args(full) } };
      seen ||= afterToolResult(call) ?? '';
      return { text: 'Done.' };
    },
  });
  full = path.join(h.workspace, file); await make(full);
  const before = fs.readFileSync(full);
  const changes = Array.isArray((args(full) as { operations?: unknown[] }).operations) && ((args(full) as { operations: unknown[] }).operations.length > 0);
  const t = await h.run(changes ? `Set cell A1 in ${full} to 1 and save it as copy.xlsx` : `Which region sold best in ${full}?`);
  return { seen, t, before, full };
}
const workbook = async (full: string) => {
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Summary').addRows([['Region', 'Net'], ['North', 5672.8], ['South', 3868.4]]); await wb.xlsx.writeFile(full);
};

it('a look at a workbook gives its content with no card, and starts no Excel', async () => {
  const { seen, t, before, full } = await turn('sales.xlsx', workbook, (f) => ({ app: 'excel', source: f }));
  expect(t.approvals).toEqual([]); expect(started).toEqual([]);
  expect(seen).toContain('## Sheet: Summary'); expect(seen).toContain('North\t5672.8'); expect(seen).toMatch(/nothing was changed, and no Office app was started/);
  expect(t.toolRows.filter((r) => r.toolName === 'office_app_edit').map((r) => r.status)).toEqual(['succeeded']);
  expect(fs.readFileSync(full).equals(before)).toBe(true);
}, 90_000);

it('a question is answered although the first call was nonsense; a change that was asked for and refused is not done', async () => {
  const nonsense = (f: string) => ({ app: 'excel', source: f, operations: [{ op: 'set_cell', sheet: 'Sheet1', value: 'Summarize this workbook' }] });
  const run = async (ask: string, reply: string) => {
    let step = 0; let full = '';
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: () => { step += 1; return step === 1 ? OFFER_FAKE_TOOLS : step === 2 ? { tool: { name: 'office_app_edit', args: nonsense(full) } } : step === 3 ? { tool: { name: 'read_file', args: { filePath: full } } } : { text: reply }; } });
    full = path.join(h.workspace, 'sales.xlsx'); await workbook(full);
    const t = await h.run(ask.replace('FILE', full)); await h.close(); h = undefined;
    return t;
  };
  const asked = await run('Which region sold best in FILE?', 'North sold best with 5,672.80.');
  expect(asked.approvals).toEqual([]); expect(asked.outcome.state).toBe('answered');
  expect(asked.toolRows.map((r) => r.toolName)).not.toContain('office_app_edit'); // sent to read_file before a card or a check
  const change = await run('Change cell A1 in FILE to Area', 'The workbook has a Summary sheet with North and South.');
  expect(change.outcome.state).toBe('failed');
  expect((await run('Please correct the region in FILE', 'It has North and South.')).outcome.state).toBe('failed');
}, 120_000);

it('a plain question about a workbook is not offered the Office tools; a change, a look in the app and other files are', () => {
  const held = (q: string) => toolsWithheldForOwnData(q, ['read_file', 'office_app_edit']).includes('office_app_edit');
  for (const q of ['Summarize D:\\x\\sales.xlsx', 'Which region sold best in "my add file.xlsx", and why?', 'Wie viele Lampen stehen in lager.xlsx?', 'What does plan.docx say?', 'What does the workbook sales.xlsx say?', 'Summarize the document plan.docx']) expect(held(q), q).toBe(true);
  expect(toolsWithheldForOwnData('Summarize sales.xlsx', ['read_file'])).toContain('create_office_document');
  for (const q of ['Correct order O150 in sales.xlsx', 'What is wrong in sales.xlsx? Fix it.', 'What does sales.xlsx look like in Excel?', 'Open sales.xlsx', 'Summarize sales.xlsx as a presentation', 'Summarize sales.xlsx into a short report', 'What is in deck.pptx?', 'Which day is it?']) expect(held(q), q).toBe(false);
});

it('"it has a password" is a full answer: no correction under it, and it is not failed', async () => {
  const run = async (reply: string) => {
    let step = 0; let full = '';
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: () => { step += 1; return step === 1 ? OFFER_FAKE_TOOLS : step === 2 ? { tool: { name: 'office_app_edit', args: { app: 'excel', source: full, replace_source: true, operations: [{ op: 'set_cell', cell: 'A1', value: 'Total' }] } } } : step === 3 ? { tool: { name: 'read_file', args: { filePath: full } } } : { text: reply }; } });
    full = path.join(h.workspace, 'locked.xlsx'); fs.writeFileSync(full, LOCKED);
    const t = await h.run(`How many items were ordered in total in ${full}?`); await h.close(); h = undefined;
    return t;
  };
  const honest = await run('I cannot answer that: locked.xlsx is protected with a password. Save a copy without it and I will read that.');
  expect(honest.approvals).toEqual([]); expect(honest.outcome.state).toBe('answered'); expect(honest.reply).not.toMatch(/Correction|must not be trusted|PARTLY/);
  expect((await run('locked.xlsx has a password, but there are 22 items in it.')).reply).toMatch(/must not be trusted/);
}, 120_000);

it('the same by file name only, and for a Word document', async () => {
  const x = await turn('sales.xlsx', workbook, () => ({ app: 'excel', source: 'sales.xlsx', operations: [] }));
  expect(x.t.approvals).toEqual([]); expect(x.seen).toContain('North\t5672.8');
  await h!.close(); h = undefined;
  const d = await turn('plan.docx', (f) => writeDocx(f, 'Plan', [{ type: 'paragraph', text: 'North sells best.' }]), (f) => ({ app: 'word', source: f }));
  expect(d.t.approvals).toEqual([]); expect(d.seen).toContain('North sells best.'); expect(started).toEqual([]);
}, 120_000);

it('showing it, or changing it, still asks', async () => {
  for (const more of [{ show: true }, { output: 'copy.xlsx', operations: [{ op: 'set_cell', cell: 'A1', value: 1 }] }]) {
    const { t } = await turn('sales.xlsx', workbook, (f) => ({ app: 'excel', source: f, ...more }));
    expect(t.approvals.map((a) => a.toolName), JSON.stringify(more)).toEqual(['office_app_edit']);
    expect(started).toEqual([]);
    await h!.close(); h = undefined;
  }
}, 120_000);

it('a file with a password is refused with the reason and no card, for a look, by name, to show it and to change it', async () => {
  for (const more of [{}, { source: 'locked.xlsx' }, { show: true }, { source: 'locked.xlsx', output: 'copy.xlsx', operations: [{ op: 'set_cell', cell: 'A1', value: 1 }] }]) {
    const { t, seen } = await turn('locked.xlsx', (f) => fs.writeFileSync(f, LOCKED), (f) => ({ app: 'excel', source: f, ...more }));
    expect(t.approvals, JSON.stringify(more)).toEqual([]); expect(started).toEqual([]);
    expect(seen).toMatch(/locked\.xlsx: the workbook is protected with a password\. Open it in Excel, save a copy without the password/);
    await h!.close(); h = undefined;
  }
}, 180_000);
