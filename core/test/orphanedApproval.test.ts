/**
 * An approval whose worker is gone (Core restarted) must stop being actionable: Approve would only pretend to resume a
 * task nobody is running. It is retired as `expired` (not rejected), the task stays interrupted, and a live worker's
 * approval is never touched.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createAttempt, getAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createRequest } from '../domain/requests';
import { createApproval, getApproval, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { ensureCapabilityAttempt } from '../domain/capabilityDispatch';
import { newId } from '../domain/ids';
import { holdAwaitedApproval, retireOrphanedApprovals } from '../runtime/cancellationRecovery';

let dir: string;
let db: CoreDatabase;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karkedikha-orphan-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function waitingAttempt(leaseMs: number) {
  const request = createRequest(db, {
    clientId: 'test',
    currentMessage: 'Delete a file',
    requestedMode: 'baat_kar',
    resolvedMode: 'baat_kar',
    routeReason: 'test',
    correlationId: `corr-${newId('x')}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  const approval = createApproval(db, { attemptId: attempt.id, kind: 'mutation', summary: { toolName: 'run_checks' }, presentation: { cardText: 'del x' }, actor: 'test' });
  return { attemptId: attempt.id, approvalId: approval.id };
}

describe('approvals whose worker is gone', () => {
  it('are retired as expired, never rejected, and the task is left interrupted for a real resume', () => {
    const { attemptId, approvalId } = waitingAttempt(1);
    const later = new Date(Date.now() + 60_000);
    const result = retireOrphanedApprovals(db, { now: later });
    expect(result.retired).toEqual([{ approvalId, attemptId }]);
    const approval = getApproval(db, approvalId);
    expect(approval.status).toBe('expired');
    expect(listPendingApprovals(db)).toHaveLength(0);
    expect(getAttempt(db, attemptId).status).toBe('waiting_for_approval');
    const event = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType = 'approval_expired' AND entityId = ?", [approvalId]);
    expect(event?.metadata).toMatch(/Core restarted/);
  });

  it('are left alone while the worker is alive or still executing here', () => {
    const live = waitingAttempt(120_000);
    expect(retireOrphanedApprovals(db).retired).toHaveLength(0);
    expect(getApproval(db, live.approvalId).status).toBe('pending');
    const gone = waitingAttempt(1);
    const later = new Date(Date.now() + 60_000);
    expect(retireOrphanedApprovals(db, { now: later, isExecuting: (id) => id === gone.attemptId }).retired).toHaveLength(0);
    expect(getApproval(db, gone.approvalId).status).toBe('pending');
  });

  it('are left alone while a chat turn in this Core is waiting for the answer, even without a lease', () => {
    // A conversation's capability calls hang off an anchor attempt nobody leases.
    const anchored = waitingAttempt(1);
    const later = new Date(Date.now() + 60_000);
    const release = holdAwaitedApproval(anchored.approvalId);
    expect(retireOrphanedApprovals(db, { now: later }).retired).toHaveLength(0);
    expect(getApproval(db, anchored.approvalId).status).toBe('pending');
    release();
    expect(retireOrphanedApprovals(db, { now: later }).retired).toEqual([anchored]);
  });

  it('is idempotent', () => {
    waitingAttempt(1);
    const later = new Date(Date.now() + 60_000);
    expect(retireOrphanedApprovals(db, { now: later }).retired).toHaveLength(1);
    expect(retireOrphanedApprovals(db, { now: later }).retired).toHaveLength(0);
  });
});

describe('stale cards that name no owning request (Build 236 carry-over d)', () => {
  /** A card from before Build 232: no summary.scopeIdentity, on an attempt that has since finished. */
  function legacyCardOnFinishedAttempt() {
    const { attemptId, approvalId } = waitingAttempt(120_000);
    db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]);
    return { attemptId, approvalId };
  }

  it('a legacy pending card on a finished attempt is expired by the sweep, leaves Home, and an approve is refused', () => {
    const { attemptId, approvalId } = legacyCardOnFinishedAttempt();
    expect(retireOrphanedApprovals(db).retired).toEqual([{ approvalId, attemptId }]);
    expect(getApproval(db, approvalId).status).toBe('expired');
    expect(listPendingApprovals(db)).toHaveLength(0);
    // Nothing more to do on later ticks.
    const before = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    for (let i = 0; i < 200; i += 1) retireOrphanedApprovals(db);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(before);
  });

  it('a host approve of a legacy card on a finished attempt retires it and runs nothing', () => {
    const { approvalId } = legacyCardOnFinishedAttempt();
    const card = getApproval(db, approvalId);
    expect(() => resolveApproval(db, approvalId, {
      resolution: 'approved', actor: 'host:jarvis', hostVerified: true, attemptId: card.attemptId, gate: card.kind,
      expectedRevision: card.revision, approvalId,
    } as never)).toThrowError(expect.objectContaining({ code: 'conflict', message: expect.stringMatching(/no longer actionable/) }));
    expect(getApproval(db, approvalId).status).toBe('expired');
  });

  it('a client-raised card on a conversation anchor that nobody answered for a day is retired; a fresh one is kept', () => {
    const anchorId = ensureCapabilityAttempt(db, { correlationId: 'conv_stale', actor: 'test', clientId: 'desktop_x' });
    if (getAttempt(db, anchorId).status !== 'running') transitionAttempt(db, anchorId, { toStatus: 'running', actor: 'test' });
    transitionAttempt(db, anchorId, { toStatus: 'waiting_for_approval', actor: 'test' });
    const card = createApproval(db, { attemptId: anchorId, kind: 'mutation', summary: { toolName: 'gmail_apply_plan' }, actor: 'core:executor' });
    // Fresh (an Image Studio card restored after a restart): kept.
    expect(retireOrphanedApprovals(db, { now: new Date(Date.now() + 60 * 60_000) }).retired).toHaveLength(0);
    expect(getApproval(db, card.id).status).toBe('pending');
    // Five days later, still unanswered and held by nobody: retired, and the idle anchor closes.
    const later = new Date(Date.now() + 5 * 24 * 60 * 60_000);
    expect(retireOrphanedApprovals(db, { now: later }).retired).toEqual([{ approvalId: card.id, attemptId: anchorId }]);
    expect(getApproval(db, card.id).status).toBe('expired');
    expect(getAttempt(db, anchorId).status).toBe('completed');
    expect(retireOrphanedApprovals(db, { now: later }).retired).toHaveLength(0);
  });
});
