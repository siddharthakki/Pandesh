/**
 * Build 237 (audit F4): Stop follows execution ownership.
 *
 * Production had 0 of 2,302 attempts with `parentAttemptId`: delegated children and mission steps were linked only through
 * agent_handoffs / missions, so the generic owner→child propagation never fired. Now the child is linked to the attempt
 * that delegated it, a Stop on a RUNNING turn reaches its children and the missions it started, and a finished turn's
 * established mission is a durable commitment that a Stop on its origin does not cancel.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { getAttempt, requestCancelAttempt, retryAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { startDelegation } from '../domain/delegation';
import { createMission, getMission } from '../domain/missions';

let dir: string;
let db: CoreDatabase;
let n = 0;

function lead(message = 'Find out what is slow on this PC and have it checked') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {},
    selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  });
  return { conversationId: conv.id, attemptId: r.attempt.id };
}
function run(attemptId: string) {
  const fence = acquireFence(db, attemptId, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attemptId, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  return fence.token;
}
const delegate = (parentAttemptId: string, toAgentId = 'operations', brief = 'Check the free disk space on every drive') =>
  startDelegation(db, { parentAttemptId, toAgentId, brief, clientId: 'test-client', defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' }, workspaceRoot: dir, conversation: 'own' });
const mission = (l: { conversationId: string; attemptId: string }) => createMission(db, {
  conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'Diagnose the slow computer and verify the findings', workspaceRoot: dir,
  selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  steps: [{ agentId: 'operations', title: 'Step 1', brief: 'Carry out step 1 of the plan.' }],
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-ownership-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('Stop follows ownership (Build 237, F4)', () => {
  it('a delegated child is owned by the attempt that delegated it, and a retry of it stays owned', () => {
    const l = lead(); run(l.attemptId);
    const child = delegate(l.attemptId);
    expect(getAttempt(db, child.attemptId!).parentAttemptId).toBe(l.attemptId);
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'x' WHERE id = ?", [child.attemptId]);
    const again = retryAttempt(db, { predecessorAttemptId: child.attemptId!, actor: 'test' });
    expect(again.parentAttemptId).toBe(l.attemptId);
  });

  it('stopping a running turn stops its delegated children and the missions it started, and names them for the abort', () => {
    const l = lead(); run(l.attemptId);
    const child = delegate(l.attemptId);
    run(child.attemptId!);
    const m = mission(l);
    const reached: string[] = [];
    requestCancelAttempt(db, l.attemptId, { actor: 'user', reached });
    expect(reached).toContain(child.attemptId);
    expect(getAttempt(db, child.attemptId!).cancelRequestedAt).toBeTruthy();
    expect(getAttempt(db, child.attemptId!).status).toBe('cancelling');
    expect(getMission(db, m.id).cancelRequestedAt).toBeTruthy();
  });

  it('a stop reaches a grandchild (a delegated child that delegated again)', () => {
    const l = lead(); run(l.attemptId);
    const child = delegate(l.attemptId, 'research', 'Compare three local dentists by their public reviews');
    run(child.attemptId!);
    const grand = delegate(child.attemptId!, 'personal', 'Draft reminders for the dentist visit next week');
    const reached: string[] = [];
    requestCancelAttempt(db, l.attemptId, { actor: 'user', reached });
    expect(reached).toEqual(expect.arrayContaining([child.attemptId, grand.attemptId]));
    expect(getAttempt(db, grand.attemptId!).cancelRequestedAt).toBeTruthy();
  });

  it('a finished turn\'s established mission is a durable commitment: a Stop on that turn does not cancel it or its steps', () => {
    const l = lead(); const fence = run(l.attemptId);
    const m = mission(l);
    transitionAttempt(db, l.attemptId, { toStatus: 'completed', fenceToken: fence, actor: 'test' });
    const step = delegate(l.attemptId); // the mission runner starts its step after the turn ended
    run(step.attemptId!);
    const reached: string[] = [];
    requestCancelAttempt(db, l.attemptId, { actor: 'user', reached });
    expect(reached).toEqual([]);
    expect(getMission(db, m.id).cancelRequestedAt).toBeFalsy();
    expect(getAttempt(db, step.attemptId!).status).toBe('running');
  });

  it('an owner that completes never marks its delegated child\'s work as done', () => {
    const l = lead(); const fence = run(l.attemptId);
    const child = delegate(l.attemptId);
    run(child.attemptId!);
    transitionAttempt(db, l.attemptId, { toStatus: 'completed', fenceToken: fence, actor: 'test' });
    expect(getAttempt(db, child.attemptId!).status).toBe('running');
  });

  // Build 236 review (C): a delegated child that never started, whose parent ended, is settled; nothing else is.
  it('a never-started child of a finished turn is settled after a grace; a fresh one, a mission\'s, and a parentless one are not', async () => {
    const { settleOwnersGone } = await import('../domain/ownerSettlement');
    const sweep = () => settleOwnersGone(db, { held: () => false, actor: 'test', why: 'its worker stopped' });
    const l = lead(); const fence = run(l.attemptId);
    const orphan = delegate(l.attemptId, 'operations', 'Check the free disk space on every drive').attemptId!;
    const fresh = delegate(l.attemptId, 'research', 'Compare three local dentists by their public reviews').attemptId!;
    const m = mission(l);
    const inMission = delegate(l.attemptId, 'personal', 'Draft reminders for the dentist visit next week').attemptId!;
    db.run('UPDATE mission_steps SET childAttemptId = ? WHERE missionId = ?', [inMission, m.id]);
    transitionAttempt(db, l.attemptId, { toStatus: 'completed', fenceToken: fence, actor: 'test' });
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    db.run('UPDATE attempts SET createdAt = ? WHERE id IN (?, ?)', [old, orphan, inMission]);
    const parentless = lead('A verification client request that was never run').attemptId;
    db.run('UPDATE attempts SET createdAt = ? WHERE id = ?', [new Date(Date.now() - 14 * 86_400_000).toISOString(), parentless]);

    sweep();
    expect(getAttempt(db, orphan)).toMatchObject({ status: 'failed', failureReason: expect.stringMatching(/^Interrupted: .*never ran/) });
    expect(getAttempt(db, fresh).status).toBe('created');
    expect(getAttempt(db, inMission).status).toBe('created');
    expect(getAttempt(db, parentless).status).toBe('created');
    const before = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    for (let i = 0; i < 200; i += 1) sweep();
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(before);
  });

  it('a Stop in another conversation has no effect on an independent mission', () => {
    const a = lead(); run(a.attemptId);
    const b = lead('Organize the Downloads folder'); run(b.attemptId);
    const m = mission(a);
    requestCancelAttempt(db, b.attemptId, { actor: 'user' });
    expect(getMission(db, m.id).cancelRequestedAt).toBeFalsy();
  });
});
