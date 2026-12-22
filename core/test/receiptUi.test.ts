/** P7 receipt controls: recheck route logic, the one sanitized report, retry eligibility, ANSWERED shows nothing. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { buildTurnReceipt, fileFingerprint, getTurnReceipt, saveTurnReceipt, type TurnReceipt } from '../runtime/turnReceipt';
import { recheckReceipt } from '../runtime/receiptRecheck';
import { STATE_WORDS, dimensionLines, receiptReport, retryEligible, retrySummary, sanitizeReportText, showsReceipt, stateWords, summaryLine } from '../shared/receiptView';
import { openablePathFromReceipt } from '../../apps/desktop/src/host/receiptOpen';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-ui-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

function stored(files: string[], over: Partial<TurnReceipt> = {}): TurnReceipt {
  const req = createRequest(db, { clientId: 'c', currentMessage: 'make the report', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 't',
    contextPolicy: { includeConversationHistory: false, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `k${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'c' });
  const base = buildTurnReceipt({ db, attemptId: att.id, requestId: req.id, conversationId: null, requestText: 'make the report', judged: { state: 'verified', cause: 'read_back_ok', reason: 'written', checks: [{ tool: 'write_file', name: 'file on disk', ok: true }] } as never, cancelled: false, withheldClaims: 0, leadLine: false });
  const receipt: TurnReceipt = { ...base, ...over, evidence: { ...base.evidence, filesCreated: files, ...(over.evidence ?? {}) } };
  saveTurnReceipt(db, receipt, null);
  return receipt;
}

describe('re-run checks', () => {
  it('flips correctness and the state when a recorded file was deleted, and is idempotent', () => {
    const file = path.join(dir, 'report.docx'); fs.writeFileSync(file, 'x'.repeat(40));
    const r = stored([file]);
    expect(r.state).toBe('VERIFIED');
    const ok = recheckReceipt(db, r.attemptId)!;
    expect(ok.receipt.state).toBe('VERIFIED');
    expect(ok.receipt.dimensions.correctness.checks.some((c) => c.tool === 'recheck' && c.ok)).toBe(true);
    fs.rmSync(file);
    const gone = recheckReceipt(db, r.attemptId)!;
    expect(gone).toMatchObject({ changed: true, checked: 1 });
    expect(gone.receipt.dimensions.correctness.result).toBe('contradicted');
    expect(gone.receipt.state).toBe('PARTIAL');
    expect(getTurnReceipt(db, r.attemptId)!.state).toBe('PARTIAL');
    const before = db.get<{ updatedAt: string }>('SELECT updatedAt FROM attempt_receipts WHERE attemptId = ?', [r.attemptId])!.updatedAt;
    for (let i = 0; i < 50; i++) expect(recheckReceipt(db, r.attemptId)!.changed).toBe(false);
    expect(db.get<{ updatedAt: string }>('SELECT updatedAt FROM attempt_receipts WHERE attemptId = ?', [r.attemptId])!.updatedAt).toBe(before);
    expect(getTurnReceipt(db, r.attemptId)!.dimensions.correctness.checks.filter((c) => c.tool === 'recheck')).toHaveLength(1); // replaced, not stacked
  });
  it('REVIEW 2026-12-14: a recheck never upgrades; an unverified 1-byte file stays UNVERIFIED and not checked', () => {
    const file = path.join(dir, 'tiny.xlsx'); fs.writeFileSync(file, 'x');
    const r = stored([file], { state: 'UNVERIFIED', judgedState: 'executed_unverified', dimensions: { ...stored([]).dimensions, correctness: { result: 'not_checked', checks: [] } } });
    const out = recheckReceipt(db, r.attemptId)!;
    expect(out.receipt.state).toBe('UNVERIFIED');
    expect(out.receipt.dimensions.correctness.result).toBe('not_checked');
    expect(getTurnReceipt(db, r.attemptId)!.state).toBe('UNVERIFIED');
    // Out of scope stays out of scope even when a file then goes missing.
    const oos = stored([path.join(dir, 'never-written.docx')], { state: 'OUT_OF_SCOPE' });
    expect(recheckReceipt(db, oos.attemptId)!.receipt.state).toBe('OUT_OF_SCOPE');
  });
  it('ACCEPTANCE b324: a recheck of a present file leaves a VERIFIED receipt unchanged, and a bare name is never "missing"', () => {
    const file = path.join(dir, 'report.txt'); fs.writeFileSync(file, 'Total 17.60');
    const r = stored([file, 'report.txt']);
    const out = recheckReceipt(db, r.attemptId)!;
    expect(out.checked).toBe(1);
    expect(out.receipt.state).toBe('VERIFIED');
  });
  it('REVIEW R.115: a file replaced after the task with different bytes of the same size is caught', () => {
    const file = path.join(dir, 'total.txt'); fs.writeFileSync(file, 'Total 17.60');
    const r = stored([file], { evidence: { fileHashes: { [file]: fileFingerprint(file)! } } as never });
    expect(recheckReceipt(db, r.attemptId)!.receipt.state).toBe('VERIFIED');
    fs.writeFileSync(file, 'Total 99.99'); // same length, different content
    const out = recheckReceipt(db, r.attemptId)!;
    expect(out.receipt.state).toBe('PARTIAL');
    expect(out.receipt.dimensions.correctness.checks.some((c) => /changed since the task/.test(c.name) && !c.ok)).toBe(true);
  });
  it('an unknown attempt has nothing to recheck', () => { expect(recheckReceipt(db, 'nope')).toBeNull(); });
});

describe('the one sanitized report (Copy and Export)', () => {
  const home = 'C:\\Users\\alex';
  it('shortens the profile path and removes tokens and ids', () => {
    const r = stored([`${home}\\Documents\\report.docx`], { evidence: { objective: 'send to key sk-abcdefghijklmnop1234 using Bearer abcdef0123456789xyz', filesCreated: [`${home}\\Documents\\report.docx`], model: 'qwen4', provider: 'llama-swap', durationMs: 65_000, approvals: [{ kind: 'x', status: 'approved' }] } as never });
    const md = receiptReport(r, { home });
    expect(md).toContain('%USERPROFILE%\\Documents\\report.docx');
    expect(md).not.toContain('alex');
    expect(md).not.toMatch(/sk-abcdef|abcdef0123456789xyz/);
    expect(md).not.toContain(r.attemptId);
    expect(md).toContain('Duration: 1 min 5 s');
    expect(md).toContain('Approvals used: 1');
    expect(sanitizeReportText('att_abcdef123456 and 3f2504e0-4f89-41d3-9a0c-0305e82c3301 and C:/Users/bob/x', null)).toBe('[id removed] and [id removed] and %USERPROFILE%/x');
  });
});

describe('what shows and what can be done', () => {
  it('ANSWERED shows nothing; every other state does', () => {
    expect(showsReceipt('ANSWERED')).toBe(false);
    for (const s of Object.keys(STATE_WORDS).filter((x) => x !== 'ANSWERED')) expect(showsReceipt(s)).toBe(true);
    expect(showsReceipt(null)).toBe(false);
  });
  it('retry is for PARTIAL, FAILED and UNVERIFIED only, and the summary names what is missing', () => {
    expect(['VERIFIED', 'ANSWERED', 'PARTIAL', 'FAILED', 'BLOCKED', 'CANCELLED', 'UNVERIFIED', 'OUT_OF_SCOPE'].filter(retryEligible)).toEqual(['PARTIAL', 'FAILED', 'UNVERIFIED']);
    const r = stored([], { state: 'PARTIAL', evidence: { objective: 'make the report', deliverables: { expected: ['a.docx', 'b.docx'], present: ['a.docx'], missing: ['b.docx'] }, unfinished: [] } as never });
    expect(retrySummary(r)).toContain('Still missing: b.docx.');
  });
  it('the dimensions read as one short line', () => {
    const r = stored([], { dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'confirmed', checks: [1, 2, 3].map((n) => ({ tool: 't', name: `c${n}`, ok: true })) }, scope: { result: 'exceeded', extras: [{ kind: 'read', tool: 'read_file', target: 'a', reason: 'r' }, { kind: 'read', tool: 'read_file', target: 'b', reason: 'r' }], pending: [] }, honesty: { result: 'corrected', withheldClaims: 1, leadLine: true } } as never });
    expect(summaryLine(r)).toBe('Done · Checked: c1, c2, c3 · Scope: also read 2 files you did not name · Reply corrected by Pandesh');
    expect(dimensionLines(r).honesty).toBe('Reply corrected by Pandesh');
  });
  it('open is limited to a path the receipt recorded (or its folder)', () => {
    const ev = { filesCreated: ['C:\\Work\\out\\a.docx'], filesModified: ['C:\\Work\\b.xlsx'] };
    expect(openablePathFromReceipt(ev, 'C:\\Work\\out\\A.DOCX')).toBe(path.resolve('C:\\Work\\out\\A.DOCX'));
    expect(openablePathFromReceipt(ev, 'C:\\Work\\out')).toBe(path.resolve('C:\\Work\\out'));
    expect(openablePathFromReceipt(ev, 'C:\\Windows\\system32\\cmd.exe')).toBeNull();
    expect(openablePathFromReceipt(ev, 'C:\\Work\\out\\..\\..\\Windows\\x.exe')).toBeNull();
    expect(openablePathFromReceipt({}, '')).toBeNull();
  });
});

it('checking a receipt again keeps what nobody compared', () => {
  const file = path.join(dir, 'report.md'); fs.writeFileSync(file, 'Total 12');
  const plain = stored([file]);
  const r: TurnReceipt = { ...plain, dimensions: { ...plain.dimensions, correctness: { ...plain.dimensions.correctness, notCompared: 'whether the figures are right' } } };
  saveTurnReceipt(db, r, null);
  const again = recheckReceipt(db, r.attemptId)!.receipt;
  expect(stateWords(again)).toBe('Done, but not checked');
  expect(stateWords(plain)).toBe('Done and checked');
});
