/**
 * Build 232 verification (2026-11-30, installed production): a governed card raised by a chat turn hangs off the
 * conversation's anchor attempt. When that turn ended (its 15-minute wait ran out, it was stopped, or Core restarted and boot
 * reconciliation failed it) the card stayed pending and actionable in the chat; Allow after a restart was recorded and the
 * chat said "Core runs it now", but nothing ran, because only the in-memory turn carries out an approved card.
 * A card whose owning request has ended is retired as expired (nobody decided), Approve on it is refused (409) and retires
 * it, the executor re-checks right before running, and approve/expire are one compare-and-set so only one can win.
 * Client-driven cards (no owning request, e.g. Image Studio) and cards of a live turn are left alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createAttempt, failAttempt, settleCancelledAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createRequest } from '../domain/requests';
import { expireApproval, getApproval } from '../domain/approvals';
import { dispatchCapability, listCapabilityActions, resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createGithubCapabilityAdapter, type GithubCommandExecutor } from '../runtime/githubCapability';
import { retireOrphanedApprovals } from '../runtime/cancellationRecovery';
import type { ApprovalRecord } from '../shared/wireTypes';

let dir: string;
let dbFile: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orphaned-governed-card-')); dbFile = path.join(dir, 'core.db'); db = openCoreDatabase(dbFile).db; ran = 0; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let ran = 0;
const executor: GithubCommandExecutor = async () => { ran += 1; return { stdout: '', stderr: '', code: 0 }; };
const registry = () => new GovernedCapabilityRegistry().register(createGithubCapabilityAdapter({ repository: 'acme/widgets', cwd: process.cwd(), executor }));
const decide = (approval: ApprovalRecord, resolution: 'approved' | 'rejected' = 'approved') => ({ hostVerified: true,
  approvalId: approval.id, resolution, attemptId: approval.attemptId, expectedAttemptRevision: approval.expectedAttemptRevision,
  expectedAttemptStatus: approval.expectedAttemptStatus, requestedActionDigest: approval.requestedActionDigest, frozenContextHash: approval.frozenContextHash,
  actor: 'client:desktop_client', clientId: 'desktop_client', idempotencyKey: `k-${approval.id}-${Math.random()}`,
});

/** A chat turn: the attempt that waits for the card in memory and carries it out. */
function chatTurn(conv: string) {
  const request = createRequest(db, {
    clientId: 'api-client', currentMessage: 'Comment on issue 5', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${conv}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  return { attemptId: attempt.id, fenceToken: fence.token };
}

const input = (conv: string, scopeIdentity?: string) => ({
  correlationId: conv, ...(scopeIdentity ? { scopeIdentity } : {}), toolName: 'github_comment_on_issue', arguments: { number: 5, body: 'Proposed fix.' },
  cwd: process.cwd(), actor: 'core', clientId: 'api-client',
});

async function cardOf(conv: string, scopeIdentity?: string) {
  const r = await dispatchCapability(db, registry(), input(conv, scopeIdentity));
  if (r.outcome !== 'approval_required') throw new Error(`expected approval_required, got ${r.outcome}`);
  return r.approval;
}

/** The turn ends the way a restart (boot reconciliation) or the 15-minute wait ends it. */
const endTurn = (turn: { attemptId: string; fenceToken: string }) =>
  failAttempt(db, turn.attemptId, { fenceToken: turn.fenceToken, actor: 'core:boot-reconciliation', failureReason: 'Interrupted: KarkeDikha restarted while this task was waiting for your approval.' });

const later = () => new Date(Date.now() + 60_000);

describe('a governed card whose chat turn has ended', () => {
  it('is retired as expired (turn timed out or Core restarted) and stops being actionable in the chat', async () => {
    const turn = chatTurn('conv_orphan_1');
    const card = await cardOf('conv_orphan_1', turn.attemptId);
    endTurn(turn);
    retireOrphanedApprovals(db, { now: later() });
    expect(getApproval(db, card.id).status).toBe('expired');
    const desktop = listCapabilityActions(db, { correlationId: 'conv_orphan_1', clientId: 'desktop_client' });
    expect(desktop.actions.map((a) => [a.approvalId, a.actionable])).toEqual([[card.id, false]]);
    // The anchor no longer waits for anything.
    expect(db.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [card.attemptId])!.status).toBe('completed');
  });

  it('cannot be approved: Approve is refused (409) and retires the card, instead of "Core runs it now" with nothing running', async () => {
    const turn = chatTurn('conv_orphan_2');
    const card = await cardOf('conv_orphan_2', turn.attemptId);
    endTurn(turn);
    expect(() => resolveCapabilityApproval(db, decide(getApproval(db, card.id)))).toThrow(/no longer actionable/);
    expect(getApproval(db, card.id).status).toBe('expired');
    expect(ran).toBe(0);
  });

  it('a turn that was stopped (cancelled) retires its card the same way', async () => {
    const turn = chatTurn('conv_orphan_cancel');
    const card = await cardOf('conv_orphan_cancel', turn.attemptId);
    transitionAttempt(db, turn.attemptId, { toStatus: 'cancelling', fenceToken: turn.fenceToken, actor: 'test' });
    settleCancelledAttempt(db, turn.attemptId, { actor: 'test', fenceToken: turn.fenceToken });
    expect(listCapabilityActions(db, { correlationId: 'conv_orphan_cancel', clientId: 'desktop_client' }).actions.map((a) => a.actionable)).toEqual([false]);
    expect(getApproval(db, card.id).status).toBe('expired');
    expect(() => resolveCapabilityApproval(db, decide(getApproval(db, card.id)))).toThrow(/already resolved|no longer actionable/);
    expect(ran).toBe(0);
  });

  it('an approved card whose turn ended before it ran is not executed when dispatched again', async () => {
    const turn = chatTurn('conv_orphan_3');
    const card = await cardOf('conv_orphan_3', turn.attemptId);
    resolveCapabilityApproval(db, decide(card));
    endTurn(turn);
    const again = await dispatchCapability(db, registry(), input('conv_orphan_3', turn.attemptId));
    expect(again.outcome).toBe('denied');
    expect(ran).toBe(0);
  });
});

describe('approve and expire race for the same card', () => {
  it('expiry first: the approval loses, and nothing runs after expiry', async () => {
    const turn = chatTurn('conv_race_1');
    const card = await cardOf('conv_race_1', turn.attemptId);
    const results = await Promise.allSettled([
      Promise.resolve().then(() => expireApproval(db, card.id, { actor: 'test', reason: 'timeout' })),
      Promise.resolve().then(() => resolveCapabilityApproval(db, decide(card))),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(getApproval(db, card.id).status).toBe('expired');
    const again = await dispatchCapability(db, registry(), input('conv_race_1', turn.attemptId));
    expect(again.outcome).not.toBe('executed');
    expect(ran).toBe(0);
  });

  it('approval first: expiry changes nothing and records no expiry', async () => {
    const turn = chatTurn('conv_race_2');
    const card = await cardOf('conv_race_2', turn.attemptId);
    resolveCapabilityApproval(db, decide(card));
    expect(expireApproval(db, card.id, { actor: 'test', reason: 'timeout' }).status).toBe('approved');
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ? AND eventType = 'approval_expired'", [card.id])!.n).toBe(0);
  });

  it('two approvals at once: exactly one is recorded, and the action runs at most once', async () => {
    const turn = chatTurn('conv_race_approve');
    const card = await cardOf('conv_race_approve', turn.attemptId);
    const results = await Promise.allSettled([
      Promise.resolve().then(() => resolveCapabilityApproval(db, decide(card))),
      Promise.resolve().then(() => resolveCapabilityApproval(db, decide(card))),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ? AND eventType = 'approval_resolved'", [card.id])!.n).toBe(1);
    // Both waiting paths re-dispatch after an approval; the action itself runs once.
    const [first, second] = await Promise.all([
      dispatchCapability(db, registry(), input('conv_race_approve', turn.attemptId)),
      dispatchCapability(db, registry(), input('conv_race_approve', turn.attemptId)).catch((err: Error) => ({ outcome: 'refused', reason: err.message })),
    ]);
    expect([first.outcome, second.outcome]).toContain('executed');
    expect(ran).toBe(1);
  });

  it('two connections that both saw the card pending: exactly one outcome is stored', async () => {
    const turn = chatTurn('conv_race_3');
    const card = await cardOf('conv_race_3', turn.attemptId);
    const other = openCoreDatabase(dbFile).db;
    try {
      const seenByOther = getApproval(other, card.id);
      expect(seenByOther.status).toBe('pending');
      expireApproval(db, card.id, { actor: 'test', reason: 'timeout' });
      expect(() => resolveCapabilityApproval(other, decide(seenByOther))).toThrow();
      expect(getApproval(other, card.id).status).toBe('expired');
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ? AND eventType IN ('approval_expired', 'approval_resolved')", [card.id])!.n).toBe(1);
    } finally {
      other.close();
    }
  });
});

describe('cards that must be left alone', () => {
  it('a card whose chat turn is still waiting stays pending and actionable', async () => {
    const turn = chatTurn('conv_live');
    const card = await cardOf('conv_live', turn.attemptId);
    retireOrphanedApprovals(db, { now: later() });
    expect(getApproval(db, card.id).status).toBe('pending');
    expect(listCapabilityActions(db, { correlationId: 'conv_live', clientId: 'desktop_client' }).actions.map((a) => a.actionable)).toEqual([true]);
  });

  it('a client-driven card with no owning turn (image generation, M11) stays pending', async () => {
    const card = await cardOf('conv_client_driven');
    retireOrphanedApprovals(db, { now: later() });
    expect(getApproval(db, card.id).status).toBe('pending');
  });
});
