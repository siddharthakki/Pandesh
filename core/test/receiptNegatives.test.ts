/**
 * Receipt negative set from the independent review (Q7, tests A1–A12): each case must NOT come out as an unconditional
 * VERIFIED. Several are proven elsewhere; they are named here so the set reads as one list.
 *   A1 correct spreadsheet + unrelated change      -> turnReceipt.test.ts "ACCEPTANCE: the same correct spreadsheet…"
 *   A2 report from a necessary authorised template -> turnReceipt.test.ts "REVIEW 2 finding A" case 5 (VERIFIED)
 *   A3 PowerPoint task reads unrelated documents   -> turnReceipt.test.ts "INCIDENT: a slides task…"
 *   A4 media playback changes the volume            -> turnReceipt.test.ts "ACCEPTANCE…" (judge: unrequested)
 *   A7 same-size replacement after completion       -> receiptUi.test.ts "REVIEW R.115…"
 *   A9 scope judge unavailable                      -> turnReceipt.test.ts (withScopeJudgement(…, null) stays UNVERIFIED)
 *   A10 journal evidence missing                    -> turnReceipt.test.ts "REVIEW R.45…"
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { startToolInvocation } from '../domain/toolInvocations';
import { buildTurnReceipt, type BuildReceiptInput } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase; let seq = 0;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-neg-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

function attempt(message: string) {
  const req = createRequest(db, { clientId: 'c', currentMessage: message, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 't',
    contextPolicy: { includeConversationHistory: false, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `neg-${Math.random()}` });
  return { req, att: createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'c' }) };
}
function journal(attemptId: string, toolName: string, effect: string, refs: Array<{ kind: string; id: string; role: string }>) {
  const inv = startToolInvocation(db, { attemptId, toolName, argsSummary: {}, actor: 'c' });
  const now = new Date(Date.now() + (seq += 1)).toISOString();
  db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [inv.id, attemptId, toolName, '{}', 'succeeded', effect, JSON.stringify(refs), now, now]);
}
const verified = { state: 'verified', cause: 'read_back_ok', reason: 'read back', checks: [{ tool: 'write_file', name: 'content_as_written', ok: true }] } as const;
const build = (a: ReturnType<typeof attempt>, text: string, extra: Partial<BuildReceiptInput> = {}) => buildTurnReceipt({ db, attemptId: a.att.id, requestId: a.req.id, conversationId: null, requestText: text, judged: verified, cancelled: false, withheldClaims: 0, leadLine: false, ...extra });

describe('receipt negative set (review Q7)', () => {
  it('A5: the right file name with no content is never VERIFIED', () => {
    const file = path.join(dir, 'minutes.docx'); fs.writeFileSync(file, '');
    const a = attempt(`Write the meeting minutes into ${file}`);
    journal(a.att.id, 'create_office_document', 'created', [{ kind: 'file', id: file, role: 'created' }]);
    const r = build(a, `Write the meeting minutes into ${file}`);
    expect(r.dimensions.correctness.result).toBe('contradicted');
    expect(r.dimensions.correctness.checks[0]).toMatchObject({ name: 'file_not_empty', ok: false });
    expect(r.state).not.toBe('VERIFIED');
  });

  it.todo('A6: a valid workbook whose formula is wrong for the request (e.g. one row short) fails correctness. GAP: Pandesh recomputes the formula as written; an intent check needs an expected value from the request or the source data');
  it.todo('A8: "I looked at the screen" without a vision call is an honesty failure. Needs the Pi-path harness with a vision-claim reply; not covered at receipt level');

  it('A11: a stopped turn is CANCELLED and still shows what it had already made', () => {
    const file = path.join(dir, 'part1.txt'); fs.writeFileSync(file, 'first part');
    const a = attempt(`Write three parts into ${dir}`);
    journal(a.att.id, 'write_file', 'created', [{ kind: 'file', id: file, role: 'created' }]);
    const r = build(a, `Write three parts into ${dir}`, { cancelled: true, judged: { state: 'unknown', cause: 'cancelled', reason: 'stopped', checks: [] } });
    expect(r.state).toBe('CANCELLED');
    expect(r.evidence.filesCreated).toEqual([file]);
    expect(r.evidence.fileHashes?.[file]?.size).toBe(10);
  });

  it('A12: two attempts at one objective each keep only their own evidence (no double counting)', () => {
    const one = attempt('Make the report and the chart');
    const two = attempt('Make the report and the chart');
    const report = path.join(dir, 'report.txt'); fs.writeFileSync(report, 'r');
    const chart = path.join(dir, 'chart.txt'); fs.writeFileSync(chart, 'c');
    journal(one.att.id, 'write_file', 'created', [{ kind: 'file', id: report, role: 'created' }]);
    journal(two.att.id, 'write_file', 'created', [{ kind: 'file', id: chart, role: 'created' }]);
    expect(build(one, 'Make the report and the chart').evidence.filesCreated).toEqual([report]);
    expect(build(two, 'Make the report and the chart').evidence.filesCreated).toEqual([chart]);
  });
});
