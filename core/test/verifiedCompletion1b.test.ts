/**
 * Verified completion, slice 1b: note, file and PDF read-backs; a capability's read-back kept in the stored evidence;
 * Core's judged outcome exposed (optional) next to the lifecycle and resultStatus, which do not change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createNote } from '../domain/everydayTools';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { judgedOutcomeOf } from '../domain/taskOutcomes';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { recordExecutionQuality } from '../domain/executionQuality';
import { GovernedCapabilityRegistry, type GovernedCapabilityAdapter } from '../runtime/governedCapability';
import { verifyFileWrite, verifyNote, verifyPdfExport } from '../runtime/callVerifiers';
import { evaluateTurnOutcome, judgeTurn, type CallVerification, type TurnToolCall } from '../runtime/turnOutcome';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-vc1b-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

describe('create_note read-back', () => {
  it('the stored note must hold exactly what was written; coverage only against the stated fact', () => {
    const n = createNote(db, { title: 'Supplier', body: 'the rice supplier delivers on Wednesdays' });
    expect(verifyNote(db, n.id, { title: n.title, body: n.body })).toMatchObject({ ok: true });
    expect(verifyNote(db, n.id, { title: n.title, body: n.body }).coversObjective).toBeUndefined();
    expect(verifyNote(db, n.id, { title: n.title, body: n.body }, 'the rice supplier delivers on Wednesdays')).toMatchObject({ ok: true, coversObjective: true });
    expect(verifyNote(db, n.id, { title: n.title, body: 'something else' })).toMatchObject({ ok: false });
    expect(verifyNote(db, 'note_missing', { title: 'x', body: 'y' })).toMatchObject({ ok: false });
  });
});

describe('write_file read-back', () => {
  it('reads every write back; a different text or a file that does not parse is not verified', () => {
    const file = path.join(dir, 'a.py');
    fs.writeFileSync(file, 'print(1)\n', 'utf8');
    expect(verifyFileWrite(file, 'print(1)\n')).toMatchObject({ ok: true });
    expect(verifyFileWrite(file, 'print(1)\n').coversObjective).toBeUndefined();
    expect(verifyFileWrite(file, 'print(2)\n')).toMatchObject({ ok: false });
    expect(verifyFileWrite(file, 'print(1)\n', { syntaxOk: false, syntaxProblem: 'SyntaxError at line 1' })).toMatchObject({ ok: false });
    expect(verifyFileWrite(path.join(dir, 'missing.txt'), 'x')).toMatchObject({ ok: false });
  });

  it('a write that did not parse, then rewritten and read back ok, is recovered (not partial)', () => {
    const bad: CallVerification = { ok: false, checks: [{ name: 'parses', ok: false }], detail: 'a.py does not parse' };
    const good: CallVerification = { ok: true, checks: [{ name: 'content_as_written', ok: true }] };
    const calls: TurnToolCall[] = [
      { tool: 'write_file', status: 'completed', callId: 'w1', result: { content: [{ type: 'text', text: 'Successfully wrote file: a.py' }], details: { success: true, verification: bad } } },
      { tool: 'write_file', status: 'completed', callId: 'w2', result: { content: [{ type: 'text', text: 'Successfully wrote file: a.py' }], details: { success: true, verification: good } } },
    ];
    const j = judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 });
    expect(j.state).toBe('executed_unverified');
    const only = calls.slice(0, 1);
    expect(judgeTurn({ calls: only, legacy: evaluateTurnOutcome(only), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 }).state).toBe('failed');
  });
});

describe('export_document_pdf read-back', () => {
  it('the saved PDF is read back from disk; it covers the objective only when text was extracted', () => {
    const pdf = path.join(dir, 'r.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4\n% synthetic\n');
    const bytes = fs.statSync(pdf).size;
    const withText = verifyPdfExport(pdf, { bytes, pages: 1, textChars: 42 });
    expect(withText).toMatchObject({ ok: true, coversObjective: true });
    expect(withText.checks.map((c) => c.name)).toEqual(['file_exists', 'pdf_header', 'size_as_reported', 'page_count', 'text_extracted']);
    const noText = verifyPdfExport(pdf, { bytes, pages: 1, textChars: null });
    expect(noText.ok).toBe(true);
    expect(noText.coversObjective).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'fake.pdf'), 'not a pdf');
    expect(verifyPdfExport(path.join(dir, 'fake.pdf'), { bytes: 9, pages: 1, textChars: 3 })).toMatchObject({ ok: false });
    expect(verifyPdfExport(path.join(dir, 'gone.pdf'), { bytes: 9, pages: 1, textChars: 3 })).toMatchObject({ ok: false });
  });

  it('a capability\'s read-back is kept in the stored invocation evidence', async () => {
    const verification: CallVerification = { ok: true, coversObjective: true, checks: [{ name: 'pdf_header', ok: true }] };
    const adapter: GovernedCapabilityAdapter = {
      id: 'verify-test',
      definitions: () => [{ name: 'verify_probe', description: 'test', parameters: { type: 'object', properties: {} } } as never],
      classify: () => 'read_only' as never,
      health: () => ({ state: 'available', checkedAt: new Date().toISOString() }),
      run: async () => ({ status: 'succeeded', exitCode: 0, output: 'ok', resultCategory: 'probe_ok', verification }),
    };
    const outcome = await dispatchCapability(db, new GovernedCapabilityRegistry().register(adapter), { correlationId: 'vc1b', toolName: 'verify_probe', arguments: {}, cwd: dir, actor: 'core', clientId: 'vc1b-test' } as never);
    expect(outcome.outcome).toBe('executed');
    const row = db.get<{ evidence: string }>("SELECT evidence FROM tool_invocations WHERE toolName = 'verify_probe'");
    expect(JSON.parse(row!.evidence).verification).toEqual(verification);
  });
});

describe('the judged outcome next to the lifecycle', () => {
  it('judgedOutcomeOf reads the recorded state; nothing recorded or an unknown state → null', () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'x', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: 'c1' });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    expect(judgedOutcomeOf(db, att.id)).toBeNull();
    recordExecutionQuality(db, att.id, { eventType: 'final_verification_recorded', actor: 'test', metadata: { passed: true, verdict: 'conversational' } });
    expect(judgedOutcomeOf(db, att.id)).toBeNull();
    recordExecutionQuality(db, att.id, { eventType: 'final_verification_recorded', actor: 'test', metadata: { passed: false, state: 'failed', cause: 'advice_instead_of_action', stateReason: 'no tool did it' } });
    expect(judgedOutcomeOf(db, att.id)).toEqual({ state: 'failed', cause: 'advice_instead_of_action', reason: 'no tool did it' });
  });
});
