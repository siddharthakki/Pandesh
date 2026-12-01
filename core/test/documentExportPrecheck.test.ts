/**
 * An export that cannot happen gets no approval card. On Build 235 the owner approved three export cards that then failed
 * their own deterministic checks (document_not_found, invalid_arguments, pdf_export_exists). The checks now run once,
 * in validateExport, used by both the pre-approval precheck and the run, so the two can never disagree.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { dispatchCapability } from '../domain/capabilityDispatch';

let dir: string;
let db: CoreDatabase;
let n = 0;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-precheck-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// A browser path is all the export checks need; nothing is printed before approval.
const registry = () => new GovernedCapabilityRegistry().register(createDocumentToolsAdapter({ browserBin: path.join(os.tmpdir(), 'fake-browser.exe') }));
const cards = () => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")!.n;
const exportPdf = (args: Record<string, unknown>) => dispatchCapability(db, registry(), {
  correlationId: `export-${++n}`, toolName: 'export_document_pdf', arguments: args, cwd: dir, actor: 'core', clientId: 'export-test',
});

describe('export_document_pdf: no card for an export that cannot happen', () => {
  it('a missing source, invalid arguments or an existing PDF without overwrite are refused at once, with no card', async () => {
    const missing = await exportPdf({ source: path.join(dir, 'nothing.md') });
    expect(missing).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/does not exist.*no approval was asked/) });
    const invalid = await exportPdf({ markdown: '# Report', source: path.join(dir, 'x.md') });
    expect(invalid).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/exactly one/) });
    fs.writeFileSync(path.join(dir, 'report.md'), '# Report\n\nText.');
    fs.writeFileSync(path.join(dir, 'report.pdf'), '%PDF-1.4 old');
    const exists = await exportPdf({ source: path.join(dir, 'report.md') });
    expect(exists).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/already exists/) });
    expect(cards()).toBe(0);
  });

  it('an export that can happen still asks: a fresh output, or overwrite=true on an existing one', async () => {
    fs.writeFileSync(path.join(dir, 'report.md'), '# Report\n\nText.');
    expect((await exportPdf({ source: path.join(dir, 'report.md'), output: path.join(dir, 'fresh.pdf') })).outcome).toBe('approval_required');
    fs.writeFileSync(path.join(dir, 'report.pdf'), '%PDF-1.4 old');
    expect((await exportPdf({ source: path.join(dir, 'report.md'), overwrite: true })).outcome).toBe('approval_required');
    expect(cards()).toBe(2);
    expect(fs.existsSync(path.join(dir, 'fresh.pdf'))).toBe(false); // nothing was printed before a decision
  });
});
