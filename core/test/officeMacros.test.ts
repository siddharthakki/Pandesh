import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { runOfficeJob } from '../runtime/officeCom';
import { undoReceipt } from '../runtime/undoReceipts';
import { buildMacroWorkbook, excelIsRunning, officeEnv, openInExcelWithMacros, vbaOf } from './support/macroWorkbook';

/**
 * Macros in a file Pandesh opens never run, and stay in it. Until 2026-12-22 they ran: started by a program, Excel asks nobody.
 * Needs real Excel, so it is opt-in and CI skips it (CI checks the order in the worker script, officeCom.test.ts). Run it after
 * any change to the Office worker, with Excel closed:
 *   PowerShell:  $env:PANDESH_LIVE_MACROS='1'; npx vitest run core/test/officeMacros.test.ts
 * It uses hidden Excel instances of its own and a temp folder; about a minute. If it fails with "is waiting for an answer in a
 * window of its own", Excel has a notice for the person (seen: "Microsoft respects your privacy"): open Excel, answer it, run again.
 */
const live = process.env.PANDESH_LIVE_MACROS === '1' && process.platform === 'win32' ? describe : describe.skip;
live('a workbook with real macros (live, needs Excel)', () => {
  let dir: string; let file: string; let marker: string;
  const ran = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split(/\s+/) : []);
  beforeAll(async () => {
    if (excelIsRunning()) throw new Error('Excel is open: close it first, this test does not touch it');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-macros-')); ({ file, marker } = await buildMacroWorkbook(dir));
  }, 60_000);
  afterAll(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  const add = [{ op: 'append_rows', sheet: 'Orders', rows: [['2026-04-01', 'Chair', 2]] }];

  it('control: without the switch Excel runs them', () => {
    openInExcelWithMacros(dir, file);
    expect(ran()).toEqual(['open']);
    fs.rmSync(marker);
  }, 60_000);

  it('Pandesh reads, copies, changes in place and undoes: nothing runs, and the macros stay', async () => {
    const data = path.join(dir, 'data'); const office = createDocumentToolsAdapter({ browserBin: null, dataDir: data, officeRun: (job, opts) => runOfficeJob(job, { ...opts, env: officeEnv() }) });
    const go = (args: Record<string, unknown>) => office.run({ id: '1', name: 'office_app_edit', arguments: { app: 'excel', source: file, operations: add, ...args } } as never, { cwd: dir, correlationId: 'c', attemptId: 'a' } as never);
    const project = await vbaOf(file); expect(project!.length).toBeGreaterThan(1000);
    expect((await go({ operations: [] })).output).toContain('Lamp');

    const copy = await go({ output: path.join(dir, 'copy.xlsm') });
    expect(copy.status, copy.output).toBe('succeeded');
    expect(await vbaOf(path.join(dir, 'copy.xlsm'))).not.toBeNull();

    const plain = await go({ output: path.join(dir, 'copy.xlsx') });
    expect(plain.output).toMatch(/macros of macro\.xlsm are NOT in this copy/);
    expect(await vbaOf(path.join(dir, 'copy.xlsx'))).toBeNull();

    const before = fs.readFileSync(file);
    const changed = await go({ replace_source: true });
    expect(changed.status, changed.output).toBe('succeeded');
    expect(changed.output).toMatch(/SUM\(C2:C4\) = 13/);
    expect(await vbaOf(file)).not.toBeNull();
    expect(undoReceipt(data, 'c').ok).toBe(true);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(ran()).toEqual([]);
  }, 120_000);
});
