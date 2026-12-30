import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { dispatchCapability, resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { checkOfficeResult, type OfficeComResult, type OfficeJob, type OfficeOp, type OfficeRunOutcome } from '../runtime/officeCom';
import { excelDay, excelOpsForWorker, excelOpsProblem, planCell } from '../runtime/officeExcelOps';
import { undoReceipt } from '../runtime/undoReceipts';

describe('Excel operations are checked before anything opens', () => {
  const ok = (...ops: unknown[]) => excelOpsProblem(ops as OfficeOp[]);
  it('accepts the operations a workbook needs', () => {
    expect(ok({ op: 'append_rows', sheet: 'Orders', rows: [{ Order: 'O1', Qty: 2 }, { Order: 'O2', Date: '2026-03-01' }] }, { op: 'set_range', sheet: 'S', cell: 'A1', rows: [['a', 1], ['b', '=B1*2']] },
      { op: 'fill_down', sheet: 'S', cell: 'K2', formula: 'E2*H2' }, { op: 'number_format', range: 'C:D', format: '0.00' }, { op: 'add_sheet', sheet: 'Top 5' }, { op: 'rename_sheet', sheet: 'S', to: 'Sales' }, { op: 'totals_row' })).toBeNull();
    // A 200-row table is one operation, and 200 single cells are not refused either.
    expect(ok({ op: 'set_range', cell: 'A1', rows: Array.from({ length: 200 }, (_, i) => [`O${i}`, i]) })).toBeNull();
    expect(ok(...Array.from({ length: 200 }, (_, i) => ({ op: 'set_cell', cell: `A${i + 1}`, value: i })))).toBeNull();
  });
  it('refuses what cannot work, with the reason', () => {
    expect(ok({ op: 'append_rows', sheet: 'S' })).toMatch(/needs "rows"/);
    expect(ok({ op: 'append_rows', sheet: 'S', rows: [{ a: 1 }, [2]] })).toMatch(/list of rows|mixes rows/);
    expect(ok({ op: 'set_range', cell: 'here', rows: [[1]] })).toMatch(/top left cell/);
    expect(ok({ op: 'set_range', cell: 'A1', rows: [['=SUM(A2']] })).toMatch(/row 1, cell 1: =SUM\(A2 is missing 1/);
    expect(ok({ op: 'add_sheet', sheet: 'a/b' })).toMatch(/cannot be a sheet name/);
    expect(ok({ op: 'rename_sheet', sheet: 'S', to: 'x'.repeat(32) })).toMatch(/cannot be a sheet name/);
    expect(ok({ op: 'set_range', cell: 'A1', rows: Array.from({ length: 5001 }, () => [1, 2, 3, 4]) })).toMatch(/20004 cells/);
    expect(ok({ op: 'delete_rows' })).toMatch(/Excel supports set_cell, set_range/);
    // A block is held to its column's pattern like single cells are.
    expect(ok({ op: 'set_range', sheet: 'S', cell: 'D2', rows: [['=B2*C2'], ['=B3*C4'], ['=B4*C4'], ['=B5*C5']] })).toMatch(/S!D3 =B3\*C4 breaks the pattern/);
  });
  it('refuses a set_cell value that no cell can hold, before the card', () => {
    // planCell says why such a value cannot be a cell; the pre-check must say it too, not let it reach the worker.
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: [1, 2] })).toMatch(/is not text, a number/);
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: { note: 'see sheet' } })).toMatch(/is not text, a number/);
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: NaN })).toMatch(/is not a finite number/);
    // The forms a cell does take still pass, however they are written.
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: 'Tea' })).toBeNull();
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: 7 })).toBeNull();
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: { formula: 'B2*C2' } })).toBeNull();
    expect(ok({ op: 'set_cell', sheet: 'S', cell: 'A1', value: '2026-03-01' })).toBeNull();
  });
  it('hands a cell to Excel so that it stays what was asked', () => {
    const send = (v: unknown) => { const c = planCell(v); return 'problem' in c ? c.problem : c.send; };
    expect([send('12.5'), send(3), send(true), send(''), send(null)]).toEqual([12.5, 3, true, null, null]);
    expect([send('Tea'), send('C05'), send('=B2*2'), send({ formula: 'B2*2' }), send({ value: 7 })]).toEqual(['Tea', 'C05', '=B2*2', '=B2*2', 7]);
    // Typed into Excel these would become a number, a date or a formula.
    expect([send('0049 170'), send('007'), send('1-2'), send('+49 1'), send('@home'), send('May 5')]).toEqual(["'0049 170", "'007", "'1-2", "'+49 1", "'@home", "'May 5"]);
    expect([excelDay('2026-01-01'), excelDay('2026-01-01 12:00'), excelDay('2026-02-30'), excelDay('soon')]).toEqual([46023, 46023.5, null, null]);
    expect(excelOpsForWorker([{ op: 'append_rows', sheet: 'S', rows: [{ Day: '2026-01-01' }, { Qty: 2 }] }])).toEqual([{ op: 'append_rows', i: 0, sheet: 'S', cells: [[46023, null], [null, 2]], titles: ['Day', 'Qty'], dates: [[0, 0]] }]);
  });
});

describe('the reopened workbook is compared with every cell asked for', () => {
  const NA = -2146826246;
  const run = (operations: unknown[], after: OfficeComResult['after'], more: Partial<OfficeComResult> = {}) => checkOfficeResult({ app: 'excel', source: 'a', output: 'b', operations: operations as OfficeOp[] } as OfficeJob, { ok: true, app: 'excel', steps: [], problems: [], released: true, instance: null, after, ...more });
  const rows = { op: 'append_rows', sheet: 'Orders', rows: [{ Qty: 3, Order: 'O5' }] };
  it('a date is given back as a date, not as the number Excel stores', () => {
    const block = { i: 0, sheet: 'Orders', cell: 'A6', rows: 1, cols: 2, columns: [2, 1], formulas: ['46082', '3'], values: [46082, 3] };
    expect(run([{ ...rows, rows: [{ Qty: 3, Day: '2026-03-01' }] }], { cells: [], blocks: [block] }).facts[0]).toMatch(/now show: 2026-03-01 \| 3$/);
  });
  it('added rows: values by column title, the formula of the column kept, and the results elsewhere', () => {
    const block = { i: 0, sheet: 'Orders', cell: 'A6', rows: 1, cols: 3, columns: [2, 1], formulas: ['O5', '3', '=B6*2'], values: ['O5', 3, 6] };
    const c = run([rows], { cells: [], blocks: [block], fills: [{ sheet: 'Orders', range: 'C5:C6', formula: '=B5*2', uniform: true }], results: [{ sheet: 'Summary', cell: 'B1', value: 16, text: '16' }] }, { resultsBefore: [{ sheet: 'Summary', cell: 'B1', value: 10, text: '10' }] });
    expect(c.problems).toEqual([]);
    expect(c.facts).toEqual(['added 1 row(s): Orders!A6:C6, which now show: O5 | 3 | 6', 'Orders!C5:C6 all follow =B5*2', 'results on other sheets that changed: Summary!B1 10 → 16']);
    expect(run([rows], { cells: [], blocks: [{ ...block, values: ['O5', 4, 8] }] }).problems).toEqual(['Orders!B6 shows "4", not "3"']);
    expect(run([rows], { cells: [] }).problems.join()).toMatch(/were not read back/);
  });
  it('a total that did not follow the new rows is said', () => {
    const c = run([rows], { cells: [], blocks: [{ i: 0, sheet: 'Orders', cell: 'A6', rows: 1, cols: 2, columns: [2, 1], formulas: ['O5', '3'], values: ['O5', 3] }], results: [{ sheet: 'Summary', cell: 'B1', value: 10, text: '10' }] }, { resultsBefore: [{ sheet: 'Summary', cell: 'B1', value: 10, text: '10' }] });
    expect(c.facts.join()).toMatch(/its range must be extended/);
  });
  it('the last operation on a cell decides, and a block names its errors', () => {
    const range = { op: 'set_range', sheet: 'S', cell: 'A1', rows: [['a', '=X1'], ['b', 2]] };
    const block = { i: 0, sheet: 'S', cell: 'A1', rows: 2, cols: 2, formulas: ['z', '=X1', 'b', '2'], values: ['z', NA, 'b', 2] };
    const c = run([range, { op: 'set_cell', sheet: 'S', cell: 'A1', value: 'z' }], { cells: [{ i: 1, sheet: 'S', cell: 'A1', kind: 'value', formula: 'z', value: 'z', text: 'z' }], blocks: [block], errors: [{ sheet: 'S', cells: 'B1' }] });
    expect(c.problems).toEqual(['S!B1 =X1 shows the error #N/A']);
  });
  it('a formula filled past a row that already showed an error is not blamed for it', () => {
    const c = run([{ op: 'fill_down', sheet: 'O', cell: 'K2', formula: 'I2*2' }], { cells: [], fills: [{ sheet: 'O', range: 'K2:K9', formula: '=I2*2', uniform: true }], errors: [{ sheet: 'O', cells: 'I5,K5' }] }, { errorsBefore: [{ sheet: 'O', cells: 'I5' }] });
    expect(c.problems).toEqual([]);
    expect(c.facts.join('\n')).toMatch(/1 new cell\(s\) show an error because their row already did: O!K5/);
  });
  it('sheets that were added or renamed are there', () => {
    const ops = [{ op: 'add_sheet', sheet: 'Top' }, { op: 'rename_sheet', sheet: 'A', to: 'B' }];
    expect(run(ops, { cells: [], sheets: [{ i: 0, present: true }, { i: 1, present: false }] })).toEqual({ facts: ['the workbook has the sheet "Top"'], problems: ['the saved workbook has no sheet "B"'] });
  });
});

describe('changing the person\'s own workbook (replace_source)', () => {
  let dir: string; let file: string; let jobs: OfficeJob[];
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-replace-')); file = path.join(dir, 'sales.xlsx'); fs.writeFileSync(file, 'BEFORE'); jobs = []; });
  afterEach(() => { try { fs.chmodSync(file, 0o666); } catch { /* gone */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const adapter = (during: () => void = () => {}, ok = true) => createDocumentToolsAdapter({ dataDir: path.join(dir, 'data'), officeRun: async (job): Promise<OfficeRunOutcome> => {
    jobs.push(job); fs.writeFileSync(job.output, 'AFTER'); during();
    return { ok, output: `${ok ? 'Saved' : 'NOT DONE: x'} ${job.output}\nSource ${job.source}: unchanged (same SHA-256 as before).`, category: 'office_app_verified', result: null };
  } });
  const args = { app: 'excel', replace_source: true, operations: [{ op: 'set_cell', sheet: 'S', cell: 'A1', value: 1 }] };
  const call = (a: ReturnType<typeof adapter>, more = {}) => a.run({ id: '1', name: 'office_app_edit', arguments: { ...args, source: file, ...more } } as never, { cwd: dir, correlationId: 'conv', attemptId: 'att' } as never);
  const left = () => fs.readdirSync(dir).filter((n) => n !== 'data').sort();

  it('a checked copy takes its place, and undo puts the version before back', async () => {
    const r = await call(adapter());
    expect(r.status).toBe('succeeded');
    expect(jobs[0].source).toBe(file); expect(jobs[0].output).not.toBe(file);
    expect(r.output).toMatch(/^Changed .*sales\.xlsx itself\. The version before is kept: "undo that"/);
    expect(r.output).not.toMatch(/pandesh-next|unchanged/);
    expect([fs.readFileSync(file, 'utf8'), left()]).toEqual(['AFTER', ['sales.xlsx']]);
    expect(undoReceipt(path.join(dir, 'data'), 'conv').message).toMatch(/Put back the previous version/);
    expect(fs.readFileSync(file, 'utf8')).toBe('BEFORE');
  });
  it('changes nothing when the check fails, the file changed meanwhile, or it is write-protected', async () => {
    const failed = await call(adapter(undefined, false));
    expect(failed.output).toMatch(/sales\.xlsx itself was NOT changed/);
    const newer = await call(adapter(() => fs.writeFileSync(file, 'NEWER')));
    expect(newer.status).toBe('failed'); expect(newer.output).toMatch(/newer version is kept/);
    expect(fs.readFileSync(file, 'utf8')).toBe('NEWER');
    fs.chmodSync(file, 0o444);
    const locked = await call(adapter());
    expect(locked.output).toMatch(/write-protected\. sales\.xlsx was not changed/);
    expect(jobs).toHaveLength(2);
    expect(left()).toEqual(['sales.xlsx']);
    const kept = path.join(dir, 'data', 'undo-before'); expect(fs.existsSync(kept) ? fs.readdirSync(kept) : []).toEqual([]);
  });
  it('a copy that failed its check may be written again under its name; one that was fine may not', async () => {
    let ok = false; const out = path.join(dir, 'copy.xlsx');
    const a = createDocumentToolsAdapter({ officeRun: async (job) => { fs.writeFileSync(job.output, 'x'); return { ok, output: '', category: 'c', result: null }; } });
    const go = () => a.run({ id: '1', name: 'office_app_edit', arguments: { ...args, replace_source: undefined, source: file, output: out } } as never, { cwd: dir } as never);
    expect((await go()).status).toBe('failed');
    ok = true;
    expect((await go()).status).toBe('succeeded');
    expect((await go()).output).toMatch(/already exists and was left unchanged/);
  });
  it('without being asked for, the source is never the output; and there is no card for what cannot happen', () => {
    const a = adapter();
    expect(a.precheck!('office_app_edit', { ...args, replace_source: undefined, source: file, output: file })).toMatch(/give the NEW file.*replace_source: true/);
    expect(a.precheck!('office_app_edit', { ...args, source: file })).toBeNull();
    fs.writeFileSync(path.join(dir, 'old.csv'), 'x');
    expect(a.precheck!('office_app_edit', { ...args, source: path.join(dir, 'old.csv') })).toMatch(/only an \.xlsx or \.xlsm/);
    fs.chmodSync(file, 0o444);
    expect(a.precheck!('office_app_edit', { ...args, source: file })).toMatch(/write-protected/);
  });

  it('a file with a password is refused before a card, for reading and for changing', () => {
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64), Buffer.from('EncryptedPackage', 'utf16le')]));
    const a = adapter();
    for (const more of [{ operations: [] , replace_source: undefined }, {}, { replace_source: undefined, output: path.join(dir, 'n.xlsx') }]) expect(a.precheck!('office_app_edit', { ...args, source: file, ...more })).toMatch(/sales\.xlsx: the workbook is protected with a password/);
  });
  it('a 200-row table reaches the person as a readable card and runs whole after the click', async () => {
    const opened = openCoreDatabase(path.join(dir, 'core.db')); const db: CoreDatabase = opened.db;
    try {
      const registry = new GovernedCapabilityRegistry().register(adapter());
      const table = Array.from({ length: 200 }, (_, i) => [`O${i}`, '2026-03-01', `Customer number ${i}`, i, `=D${i + 2}*2`]);
      const input = { correlationId: 'conv', toolName: 'office_app_edit', arguments: { app: 'excel', source: file, replace_source: true, operations: [{ op: 'append_rows', sheet: 'Orders', rows: table }] }, cwd: dir, actor: 'test', clientId: 'test' };
      const asked = await dispatchCapability(db, registry, input);
      if (asked.outcome !== 'approval_required') throw new Error(JSON.stringify(asked).slice(0, 400));
      const shown = (asked.approval.summary as { arguments: { card: string; operations: { $bytes: number } } }).arguments;
      expect(shown.card).toBe(`CHANGE THIS FILE ITSELF:\n${file}\nThe version before is kept, so it can be undone.\n\nChanges:\n1. Add 200 rows at the end of Orders (first: O0 | 2026-03-01 | Customer number 0 | 0 | =D2*2)`);
      expect(shown.operations.$bytes).toBeGreaterThan(8192);
      resolveCapabilityApproval(db, { hostVerified: true, approvalId: asked.approval.id, attemptId: asked.approval.attemptId, gate: 'mutation', expectedAttemptRevision: asked.approval.expectedAttemptRevision, expectedAttemptStatus: asked.approval.expectedAttemptStatus, requestedActionDigest: asked.approval.requestedActionDigest, frozenContextHash: asked.approval.frozenContextHash, resolution: 'approved', actor: 'person', clientId: 'test', idempotencyKey: 'k1' } as never);
      const done = await dispatchCapability(db, registry, input);
      expect(done.outcome).toBe('executed');
      expect(jobs[0].operations[0].rows).toHaveLength(200);
    } finally { db.close(); }
  });
});
