import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import type { OfficeJob, OfficeRunOutcome } from '../runtime/officeCom';

/**
 * Build 326 (computer-use audit 2026-12-16, defect 12): continuing Pandesh's own shown Office file in place closes the shown copy
 * first. A copy with unsaved changes is left open and the file is NOT replaced. Every Office call is stubbed: nothing is started.
 */
describe('office_app_edit continued in place, with the shown copy possibly holding unsaved changes', () => {
  async function scenario(closeResult: 'closed' | 'unsaved' | 'none') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'officeinplace-'));
    const file = path.join(dir, 'deck.docx');
    const closed: string[] = [];
    const adapter = createDocumentToolsAdapter({
      officeRun: async (job: OfficeJob): Promise<OfficeRunOutcome> => { fs.writeFileSync(job.output, 'NEW VERSION'); return { ok: true, output: `Saved ${job.output}`, category: 'office_app_verified', result: null }; },
      officeShow: async () => ({ shown: true, text: 'shown on the screen' }),
      officeClose: (_app, f) => { closed.push(f); return closeResult; },
    });
    const ctx = { cwd: dir, correlationId: `c-${closeResult}` } as never;
    const first = await adapter.run({ id: '1', name: 'office_app_edit', arguments: { app: 'word', output: file, operations: [{ op: 'add_paragraph', text: 'one' }], show: true } } as never, ctx);
    expect(first.status).toBe('succeeded');
    expect(fs.readFileSync(file, 'utf8')).toBe('NEW VERSION');
    fs.writeFileSync(file, 'ORIGINAL ON SCREEN');
    const second = await adapter.run({ id: '2', name: 'office_app_edit', arguments: { app: 'word', source: file, operations: [{ op: 'add_paragraph', text: 'two' }] } } as never, ctx);
    return { dir, file, second, closed };
  }

  it('unsaved changes: the shown copy stays open, the file is not replaced, and the result says so', async () => {
    const { dir, file, second, closed } = await scenario('unsaved');
    expect(closed).toEqual([file]);
    expect(second.output).toMatch(/NOT IN PLACE/);
    expect(second.output).toMatch(/changes that are not saved/);
    expect(second.output).toMatch(/did NOT replace the file/);
    expect(fs.readFileSync(file, 'utf8')).toBe('ORIGINAL ON SCREEN');
    expect(fs.existsSync(path.join(dir, 'deck.pandesh-next.docx'))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a saved copy is closed and the new version takes its place (unchanged behaviour)', async () => {
    const { dir, file, second } = await scenario('closed');
    expect(second.output).toMatch(/Continued deck\.docx in place/);
    expect(fs.readFileSync(file, 'utf8')).toBe('NEW VERSION');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
