/**
 * Truthful outcomes (backlog B-02): "done" means done. An action that nothing carried out, or whose tool failed, is never
 * recorded as answered or satisfied; every outcome row is closed when its attempt ends; an identical read or act call
 * runs again instead of returning the stored result. Injected backends only: no model is called.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createAttempt, transitionAttempt, requestCancelAttempt, failAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createRequest } from '../domain/requests';
import { newId } from '../domain/ids';
import { ensureTaskOutcome, finalizeTaskOutcome, getTaskOutcome, listTaskOutcomes } from '../domain/taskOutcomes';
import { evaluateTurnOutcome, judgeTurn, type TurnToolCall } from '../runtime/turnOutcome';
import { dispatchCapability, resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { completeToolInvocation, listToolInvocationsForAttempt, startToolInvocation } from '../domain/toolInvocations';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import type { ApprovalRecord } from '../shared/wireTypes';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-truthful-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  LocalAutonomySecurityKernel.setInstance(null);
});
afterEach(() => {
  LocalAutonomySecurityKernel.setInstance(null);
  try { db.close(); } catch { /* closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

const ok = (text: string) => ({ content: [{ type: 'text', text }] });
const call = (tool: string, result: unknown, status = 'completed', args?: unknown): TurnToolCall => ({ tool, status, result, ...(args ? { args } : {}) });
function judge(calls: TurnToolCall[], extra: Partial<Parameters<typeof judgeTurn>[0]> = {}) {
  return judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, ...extra });
}
/** What the engine does at the end of a turn: judge, then stamp the outcome row. */
function endTurn(attemptId: string, calls: TurnToolCall[], extra: Partial<Parameters<typeof judgeTurn>[0]> = {}) {
  ensureTaskOutcome(db, { attemptId, conversationId: 'conv_1', requestId: 'req_1', objective: 'the request' });
  const legacy = evaluateTurnOutcome(calls);
  const judged = judge(calls, extra);
  finalizeTaskOutcome(db, attemptId, legacy, { answerMessageId: 'msg_1', state: judged.state, stateReason: judged.reason });
  return { judged, row: getTaskOutcome(db, attemptId)! };
}

describe('an action nothing carried out is not "answered"', () => {
  it('an action request with no tool call is failed, and its row is partial, never answered', () => {
    const { judged, row } = endTurn('a1', [], { requestKind: 'action' });
    expect(judged.state).toBe('failed');
    expect(judged.cause).toBe('advice_instead_of_action');
    expect(row.status).toBe('partial');
  });

  it('a request the words call a question, but where the model wrote a task record and then did nothing, is not answered', () => {
    const declared = call('update_task_outcome', ok('Task record updated (in_progress)'), 'completed', { status: 'in_progress', successCriteria: ['the page exists'] });
    const { judged, row } = endTurn('a2', [declared], { requestKind: 'answer' });
    expect(judged.state).toBe('failed');
    expect(row.status).toBe('partial');
  });

  it('a task the model declared blocked is blocked, not failed and not answered', () => {
    const declared = call('update_task_outcome', ok('Task record updated (blocked)'), 'completed', { status: 'blocked', blocker: 'needs a login' });
    expect(judge([declared], { requestKind: 'answer' }).state).toBe('blocked');
  });

  it('a non-consequential tool the model reached for that failed is a failed action, not an answer', () => {
    const j = judge([], { requestKind: 'answer', otherFailed: ['image_generate'], otherWork: false });
    expect(j.state).toBe('failed');
    expect(j.cause).toBe('tool_failed');
  });
});

describe('an action whose tool failed is not succeeded', () => {
  it('a result that reports isError is failed and the row is not satisfied', () => {
    const calls = [call('calendar_create_event', { isError: true, content: [{ type: 'text', text: 'boom' }] })];
    const { judged, row } = endTurn('b1', calls);
    expect(judged.state).toBe('failed');
    expect(row.status).not.toBe('satisfied');
    expect(row.status).not.toBe('answered');
  });

  it('a call recorded as failed whose result carries no isError (a tool that threw) is failed, not performed', () => {
    const calls = [call('calendar_create_event', ok('t.signal?.addEventListener is not a function'), 'failed')];
    expect(evaluateTurnOutcome(calls).verdict).toBe('attempted_failed');
    const { judged, row } = endTurn('b2', calls);
    expect(judged.state).toBe('failed');
    expect(judged.performed).toEqual([]);
    expect(row.status).toBe('partial');
  });

  it('a later failure of the same tool is not hidden by an earlier success', () => {
    const calls = [call('create_note', ok('Note saved')), call('create_note', ok('x'), 'failed')];
    const j = judge(calls);
    expect(j.state).toBe('partial');
    expect(j.failed).toEqual(['create_note']);
  });
});

describe('a plain question is still answered', () => {
  it('records answered with the answer as evidence, from the ledger alone', () => {
    const { judged, row } = endTurn('c1', [], { requestKind: 'answer' });
    expect(judged.state).toBe('answered');
    expect(row.status).toBe('answered');
    expect(row.evidence).toEqual([{ kind: 'answer', reference: 'msg_1' }]);
  });

  it('a question where only read tools ran, and the bookkeeping call did not declare a task, stays answered', () => {
    const calls = [call('update_plan', ok('ok')), call('web_research', ok('some results'))];
    expect(judge(calls, { requestKind: 'answer' }).state).toBe('answered');
  });
});

function startedAttempt(): string {
  const request = createRequest(db, {
    clientId: 'test', currentMessage: 'Do a thing', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${newId('x')}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 600_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  ensureTaskOutcome(db, { attemptId: attempt.id, conversationId: null, requestId: request.id, objective: 'Do a thing' });
  (startedAttempt as unknown as { fence: string }).fence = fence.token;
  return attempt.id;
}
const fenceOf = () => (startedAttempt as unknown as { fence: string }).fence;

describe('every outcome row opened in a turn is closed when its attempt ends', () => {
  it('on completion', () => {
    const id = startedAttempt();
    transitionAttempt(db, id, { toStatus: 'completed', fenceToken: fenceOf(), actor: 'test' });
    expect(getTaskOutcome(db, id)!.status).not.toBe('in_progress');
  });

  it('on error', () => {
    const id = startedAttempt();
    failAttempt(db, id, { failureReason: 'the model crashed', fenceToken: fenceOf(), actor: 'test' });
    expect(getTaskOutcome(db, id)!.status).toBe('failed');
  });

  it('on cancel', () => {
    const id = startedAttempt();
    requestCancelAttempt(db, id, { actor: 'test', fenceToken: fenceOf() } as never);
    transitionAttempt(db, id, { toStatus: 'cancelled', fenceToken: fenceOf(), actor: 'test' });
    expect(getTaskOutcome(db, id)!.status).toBe('partial');
  });

  // Stop-all closing the record is covered where Stop-all's cancel path is fixed (the schedule-once change routes it
  // through the normal attempt cancel, which already closes the record).
});

describe('an identical read or act call runs again; it is not answered with the stored result', () => {
  function decisionFrom(approval: ApprovalRecord) {
    return { hostVerified: true, approvalId: approval.id, resolution: 'approved' as const, attemptId: approval.attemptId,
      expectedAttemptRevision: approval.expectedAttemptRevision, expectedAttemptStatus: approval.expectedAttemptStatus,
      requestedActionDigest: approval.requestedActionDigest, frozenContextHash: approval.frozenContextHash,
      actor: 'client-1', clientId: 'client-1', idempotencyKey: `approve:${approval.id}` };
  }
  function registryFor(name: string, runs: Array<Record<string, unknown>>, replayable?: boolean) {
    return new GovernedCapabilityRegistry().register({
      id: `test-${name}`,
      definitions: () => [{ name, description: 'test adapter', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }],
      classify: () => 'consequential',
      ...(replayable === undefined ? {} : { replayable: () => replayable }),
      health: () => ({ state: 'available', checkedAt: new Date().toISOString() }),
      run: async (c) => { runs.push(c.arguments); return { status: 'succeeded', exitCode: 0, output: `ran ${runs.length}`, resultCategory: 'test_ok', normalizedArguments: c.arguments }; },
    });
  }
  const input = (toolName: string) => ({ correlationId: 'one-turn', toolName, arguments: { value: 'same' }, cwd: process.cwd(), actor: 'core', clientId: 'client-1' });

  it('a click twice in one turn takes effect twice, each under its own approval', async () => {
    const runs: Array<Record<string, unknown>> = [];
    const registry = registryFor('test_click', runs, false);
    for (let i = 0; i < 2; i++) {
      const requested = await dispatchCapability(db, registry, input('test_click'));
      if (requested.outcome !== 'approval_required') throw new Error(`expected approval_required on call ${i + 1}, got ${requested.outcome}`);
      resolveCapabilityApproval(db, decisionFrom(requested.approval));
      const done = await dispatchCapability(db, registry, input('test_click'));
      expect(done.outcome).toBe('executed');
    }
    expect(runs).toHaveLength(2);
    const attemptId = (await dispatchCapability(db, registry, input('test_click')) as { attemptId: string }).attemptId;
    expect(listToolInvocationsForAttempt(db, attemptId).filter((i) => i.status === 'succeeded')).toHaveLength(2);
  });

  it('a tool that does not opt out keeps the exactly-once replay (default unchanged)', async () => {
    const runs: Array<Record<string, unknown>> = [];
    const registry = registryFor('test_write', runs);
    const requested = await dispatchCapability(db, registry, input('test_write'));
    if (requested.outcome !== 'approval_required') throw new Error('expected approval_required');
    resolveCapabilityApproval(db, decisionFrom(requested.approval));
    await dispatchCapability(db, registry, input('test_write'));
    const again = await dispatchCapability(db, registry, input('test_write'));
    expect(again.outcome).toBe('executed');
    expect(runs).toHaveLength(1);
  });

  it('a page looked at again after an edit is really looked at again; without an edit the first look stands (arena, 2026-12-24)', async () => {
    const runs: Array<Record<string, unknown>> = []; const registry = registryFor('blender_run', runs);
    const requested = await dispatchCapability(db, registry, input('blender_run')); if (requested.outcome !== 'approval_required') throw new Error('expected approval_required');
    resolveCapabilityApproval(db, decisionFrom(requested.approval));
    const first = await dispatchCapability(db, registry, input('blender_run')) as { attemptId: string };
    await dispatchCapability(db, registry, input('blender_run')); expect(runs).toHaveLength(1);
    const edit = startToolInvocation(db, { attemptId: first.attemptId, toolName: 'write_file', argsSummary: { filePath: 'page.html' }, actor: 'core' });
    completeToolInvocation(db, edit.id, { status: 'succeeded', exitCode: 0, evidence: { output: 'written' }, actor: 'core' });
    const again = await dispatchCapability(db, registry, input('blender_run')); if (again.outcome !== 'approval_required') throw new Error(`expected a new look, got ${again.outcome}`);
    resolveCapabilityApproval(db, decisionFrom(again.approval)); await dispatchCapability(db, registry, input('blender_run'));
    expect(runs).toHaveLength(2);
  });

  it('the same mail in the same words stays one mail, whatever was written in between', async () => {
    const runs: Array<Record<string, unknown>> = []; const registry = registryFor('gmail_send', runs);
    const requested = await dispatchCapability(db, registry, input('gmail_send')); if (requested.outcome !== 'approval_required') throw new Error('expected approval_required');
    resolveCapabilityApproval(db, decisionFrom(requested.approval));
    const first = await dispatchCapability(db, registry, input('gmail_send')) as { attemptId: string };
    const edit = startToolInvocation(db, { attemptId: first.attemptId, toolName: 'write_file', argsSummary: { filePath: 'page.html' }, actor: 'core' });
    completeToolInvocation(db, edit.id, { status: 'succeeded', exitCode: 0, evidence: { output: 'written' }, actor: 'core' });
    expect((await dispatchCapability(db, registry, input('gmail_send'))).outcome).toBe('executed'); expect(runs).toHaveLength(1);
  });

  it('judging never runs a tool: it reads the recorded ledger and leaves it unchanged', () => {
    const calls = [call('write_file', ok('Wrote x'))];
    const before = JSON.stringify(calls);
    judge(calls);
    judge(calls);
    expect(JSON.stringify(calls)).toBe(before);
  });
});
