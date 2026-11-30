/**
 * Build 237 (audit F9/F10): no blind auto-replay after a restart.
 *
 * Before: every 5 s, an in-progress background task without a worker was simply run again, whatever it had done and
 * however often; an operator run's interrupted step was reset to pending and repeated, a file move included. Now work
 * continues on its own only if what remains is demonstrably read-only, its authorization is still current, nothing it
 * started has an unknown outcome, it has a checkpoint, and it has been continued automatically fewer than 2 times
 * (persisted). Anything else is marked interrupted, kept, and shown to the person.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createConversation } from '../domain/conversations';
import { getAttempt, transitionAttempt } from '../domain/attempts';
import { getBackgroundTask, updateBackgroundTask } from '../domain/backgroundTasks';
import { recoverBackgroundTasks, resetActiveWorkersForTesting, startGmailContractExtractionTask } from '../runtime/backgroundWorker';
import { decideAutoResume, MAX_AUTO_RESUMES, type AutoResumeFacts } from '../runtime/replayPolicy';

let dir: string;
let db: CoreDatabase;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-policy-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { resetActiveWorkersForTesting(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const grantGmailRead = () => db.run("INSERT INTO connector_permissions (connectorId, tier, granted, updatedAt, updatedBy) VALUES ('gmail', 'read', 1, ?, 'test')", [new Date().toISOString()]);

/** A Gmail contract extraction that was running (checkpoint saved) when Core stopped. */
function interruptedTask(payload: Record<string, unknown> = {}) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const { task } = startGmailContractExtractionTask(db, undefined, { conversationId: conv.id, objective: 'Extract all contracts from my Gmail.' }, { autoStart: false });
  transitionAttempt(db, task.attemptId, { toStatus: 'running', actor: 'core:background_worker' });
  updateBackgroundTask(db, task.id, { status: 'in_progress', payload: { stage: 'inspect_threads', candidateThreadIds: ['t1'], processedThreadIds: [], ...payload } });
  return getBackgroundTask(db, task.id)!;
}

/** Recovery with a tool executor that records every call: a resumed task would call it. */
async function recover() {
  const calls: string[] = [];
  resetActiveWorkersForTesting();
  const recovered = await recoverBackgroundTasks(db, undefined, { toolExecutor: async (tool) => { calls.push(tool); return { status: 'succeeded', output: '{}' }; } });
  await new Promise((r) => setTimeout(r, 50));
  return { recovered, calls };
}

const facts = (over: Partial<AutoResumeFacts> = {}): AutoResumeFacts => ({
  checkpointValid: true, authorized: true, readOnlyKind: true, nonReadCalls: [], unknownNonReads: 0, autoResumes: 0, lastAutoResumeAt: null, ...over,
});

describe('the policy (Build 237)', () => {
  it('resumes only read-only, authorized, known, checkpointed work within its budget; backs off between automatic resumes', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    expect(decideAutoResume(facts(), now)).toEqual({ action: 'resume' });
    expect(decideAutoResume(facts({ readOnlyKind: false }), now).action).toBe('interrupt');
    expect(decideAutoResume(facts({ nonReadCalls: ['gmail_send_draft'] }), now)).toMatchObject({ action: 'interrupt', reason: expect.stringMatching(/gmail_send_draft/) });
    expect(decideAutoResume(facts({ unknownNonReads: 1 }), now).action).toBe('interrupt');
    expect(decideAutoResume(facts({ checkpointValid: false }), now).action).toBe('interrupt');
    expect(decideAutoResume(facts({ authorized: false }), now).action).toBe('interrupt');
    expect(decideAutoResume(facts({ autoResumes: MAX_AUTO_RESUMES }), now)).toMatchObject({ action: 'interrupt', reason: expect.stringMatching(/2 times/) });
    expect(decideAutoResume(facts({ autoResumes: 1, lastAutoResumeAt: '2026-11-30T23:59:50Z' }), now).action).toBe('wait');
    expect(decideAutoResume(facts({ autoResumes: 1, lastAutoResumeAt: '2026-11-30T23:58:00Z' }), now).action).toBe('resume');
  });
});

describe('an interrupted background task after a restart', () => {
  it('a read-only task with Gmail read still allowed continues on its own, and the continuation is counted durably', async () => {
    grantGmailRead();
    const task = interruptedTask();
    const { recovered, calls } = await recover();
    expect(recovered.map((t) => t.id)).toEqual([task.id]);
    expect(calls.length).toBeGreaterThan(0);
    expect((getBackgroundTask(db, task.id)!.payload.autoResume as { count: number }).count).toBe(1);
  });

  it('is not continued when Gmail read is no longer allowed: interrupted, kept, and the person is told', async () => {
    const task = interruptedTask();
    const { recovered, calls } = await recover();
    expect(recovered).toEqual([]);
    expect(calls).toEqual([]);
    const after = getBackgroundTask(db, task.id)!;
    expect(after.status).toBe('failed');
    expect(after.error).toMatch(/^Interrupted: .*no longer allowed to read Gmail/);
    expect(after.payload.stage).toBe('inspect_threads'); // the checkpoint is kept
    expect(getAttempt(db, task.attemptId).failureReason).toMatch(/^Interrupted:/);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notification_outbox WHERE kind = 'task_blocked'")?.n).toBe(1);
  });

  it('is not continued when it already used a tool that is not a read (verified from the ledger, not the task label)', async () => {
    grantGmailRead();
    const task = interruptedTask();
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES ('ti_send', ?, 'gmail_send_draft', '{}', 'outcome_unknown', ?)", [task.attemptId, new Date().toISOString()]);
    const { calls } = await recover();
    expect(calls).toEqual([]);
    expect(getBackgroundTask(db, task.id)!.error).toMatch(/gmail_send_draft/);
  });

  it('an unknown checkpoint (a stage the task does not know, or its state missing) is interrupted', async () => {
    grantGmailRead();
    const task = interruptedTask({ stage: 'somewhere_else' });
    expect((await recover()).calls).toEqual([]);
    expect(getBackgroundTask(db, task.id)!.error).toMatch(/no saved point to continue from/);
  });

  it('a non-read call on an EARLIER attempt of the task (named by its checkpoints) is found too', async () => {
    grantGmailRead();
    const task = interruptedTask();
    const earlier = task.attemptId;
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES ('ti_old_move', ?, 'move_path', '{}', 'succeeded', ?)", [earlier, new Date().toISOString()]);
    db.run('UPDATE background_tasks SET checkpoints = ? WHERE id = ?', [JSON.stringify([{ kind: 'task_resumed', summary: 's', timestamp: new Date().toISOString(), metadata: { previousAttemptId: earlier } }]), task.id]);
    // The task now runs under a fresh attempt; the move is only on the earlier one.
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
    const { task: other } = startGmailContractExtractionTask(db, undefined, { conversationId: conv.id, objective: 'x' }, { autoStart: false });
    db.run("DELETE FROM background_tasks WHERE id = ?", [other.id]);
    db.run('UPDATE background_tasks SET attemptId = ? WHERE id = ?', [other.attemptId, task.id]);
    transitionAttempt(db, other.attemptId, { toStatus: 'running', actor: 'core:background_worker' });
    expect((await recover()).calls).toEqual([]);
    expect(getBackgroundTask(db, task.id)!.error).toMatch(/move_path/);
  });

  it('the budget survives restarts: after 2 automatic continuations the third interruption is left to the person', async () => {
    grantGmailRead();
    const task = interruptedTask({ autoResume: { count: MAX_AUTO_RESUMES, lastAt: new Date(Date.now() - 3600_000).toISOString() } });
    const { calls } = await recover();
    expect(calls).toEqual([]);
    expect(getBackgroundTask(db, task.id)!.error).toMatch(/already continued automatically 2 times/);
  });

  it('waits out the backoff without counting, and an interrupted task is never touched again (200 ticks write nothing)', async () => {
    grantGmailRead();
    const waiting = interruptedTask({ autoResume: { count: 1, lastAt: new Date().toISOString() } });
    expect((await recover()).calls).toEqual([]);
    expect(getBackgroundTask(db, waiting.id)!.status).toBe('in_progress');
    expect((getBackgroundTask(db, waiting.id)!.payload.autoResume as { count: number }).count).toBe(1);

    db.run("DELETE FROM connector_permissions WHERE connectorId = 'gmail'");
    db.run('UPDATE background_tasks SET payload = ? WHERE id = ?', [JSON.stringify({ stage: 'inspect_threads' }), waiting.id]);
    await recover();
    expect(getBackgroundTask(db, waiting.id)!.status).toBe('failed');
    const before = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    for (let i = 0; i < 200; i += 1) await recoverBackgroundTasks(db, undefined, {});
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(before);
  });
});
