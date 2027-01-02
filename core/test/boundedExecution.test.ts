/**
 * Build 248: bounded execution and honest closure. Production 2026-12-01 (14 days): one turn ran 221 model calls and
 * 218 tool calls; 792 of 940 task outcomes stayed in_progress forever (answered turns and failed/cancelled turns were
 * never closed).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { closeOpenTaskOutcome, ensureTaskOutcome, finalizeTaskOutcome, getTaskOutcome, updateTaskOutcome } from '../domain/taskOutcomes';
import { plainFailure, stepCeilingReply, PI_MAX_MODEL_CALLS_PER_TURN, PI_MAX_TOOL_CALLS_PER_TURN } from '../runtime/piAgentEngine';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-bounded-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const open = (id: string) => ensureTaskOutcome(db, { attemptId: id, conversationId: 'conv_1', requestId: `req_${id}`, objective: 'What is the capital of Australia?' });
const conversational = { verdict: 'conversational' as const, reason: 'answered', performed: [], refused: [], failed: [] };

describe('task outcomes close when the turn ends', () => {
  it('an answered question is answered (not satisfied), with the answer as evidence', () => {
    open('a1');
    finalizeTaskOutcome(db, 'a1', conversational, { answerMessageId: 'msg_1' });
    const o = getTaskOutcome(db, 'a1')!;
    expect(o.status).toBe('answered');
    expect(o.evidence).toEqual([{ kind: 'answer', reference: 'msg_1' }]);
  });

  it('earlier evidence without a recorded answer is not "answered"', () => {
    open('a6');
    updateTaskOutcome(db, { attemptId: 'a6', status: 'in_progress', evidence: [{ kind: 'tool', reference: 'read_file' }] });
    finalizeTaskOutcome(db, 'a6', conversational, {});
    expect(getTaskOutcome(db, 'a6')!.status).toBe('partial');
  });

  it('a turn with no recorded answer is closed as partial, never left open', () => {
    open('a2');
    finalizeTaskOutcome(db, 'a2', conversational, {});
    expect(getTaskOutcome(db, 'a2')!.status).toBe('partial');
  });

  it('a failed attempt closes its open outcome as failed with the reason (not blocked)', () => {
    open('a3');
    closeOpenTaskOutcome(db, 'a3', 'failed', 'the model could not be loaded');
    const o = getTaskOutcome(db, 'a3')!;
    expect(o.status).toBe('failed');
    expect(o.blocker).toMatch(/could not be loaded/);
  });

  it('a cancelled attempt closes as partial ("stopped before it finished")', () => {
    open('a4');
    closeOpenTaskOutcome(db, 'a4', 'cancelled');
    expect(getTaskOutcome(db, 'a4')!.status).toBe('partial');
    expect(getTaskOutcome(db, 'a4')!.blocker).toMatch(/stopped before it finished/);
  });

  it('never overwrites an outcome the turn already closed, and is a no-op without one', () => {
    open('a5');
    finalizeTaskOutcome(db, 'a5', conversational, { answerMessageId: 'msg_5' });
    closeOpenTaskOutcome(db, 'a5', 'failed', 'late failure');
    expect(getTaskOutcome(db, 'a5')!.status).toBe('answered');
    expect(closeOpenTaskOutcome(db, 'missing', 'failed', 'x')).toBeUndefined();
  });
});

describe('a turn that went round on one failing call', () => {
  const guard = { cause: 'progress_guard_identical_failure', reason: 'phone_apps failed 1 time with the same arguments, and 2 more identical attempts were refused' };
  const call = (text: string, tool = 'phone_apps', status = 'failed') => [{ tool, status, text }];
  it('says why in the words of the tool', () => {
    const why = plainFailure(guard, call('NOT DONE (phone_apps_failed): The phone is locked. It has to be unlocked first'));
    expect(why).toBe('The phone is locked. It has to be unlocked first.');
    expect(stepCeilingReply('', { modelCalls: 5, toolCalls: 5, guard }, ['phone_apps'], null, why)).toBe('I could not do this: The phone is locked. It has to be unlocked first.');
  });
  it('keeps the old words when the reason is meant for the model, is a log, or the turn ended for something else', () => {
    for (const t of ['NOT DONE: call phone_send for it now', 'NOT DONE: Tell the user that it failed', 'NOT DONE (refused by Pandesh Core): this was tried before', 'line one\nline two', 'NOT DONE: one\ntwo']) expect(plainFailure(guard, call(t)), t).toBeNull();
    expect(plainFailure(guard, call('NOT DONE: The phone is locked.', 'phone_look'))).toBeNull();
    expect(plainFailure({ ...guard, cause: 'progress_guard_exploration' }, call('NOT DONE: The phone is locked.'))).toBeNull();
  });
});

describe('the step ceiling', () => {
  it('is bounded', () => {
    expect(PI_MAX_MODEL_CALLS_PER_TURN).toBeLessThanOrEqual(60);
    expect(PI_MAX_TOOL_CALLS_PER_TURN).toBeLessThanOrEqual(100);
  });

  it('says honestly that the task is not done, what ran, and how to go on', () => {
    const reply = stepCeilingReply('Found 3 of the 10 invoices so far.', { modelCalls: 30, toolCalls: 41 }, ['read_file', 'read_file', 'search_content', 'read_file']);
    expect(reply).toMatch(/^Found 3 of the 10 invoices so far\./);
    expect(reply).toMatch(/30 model steps, 41 tool calls/);
    expect(reply).toMatch(/NOT done/);
    expect(reply).toMatch(/read_file ×3, search_content ×1/);
    expect(reply).toMatch(/"continue"/);
  });
});
