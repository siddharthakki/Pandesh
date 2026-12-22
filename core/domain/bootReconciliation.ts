import type { CoreDatabase } from '../db/connection';
import { listApprovalsForAttempt } from './approvals';
import { loadLoopContinuation } from './attemptLoopContinuation';
import { failAttempt, transitionAttempt } from './attempts';
import { enqueueNotification } from './notificationOutbox';
import { SCHEDULER_CLIENT_ID } from './processTerminationPolicy';
import { scheduledRunIsOpen } from './scheduledRuns';
import { settleOwnersGone, type OwnerGoneOutcome } from './ownerSettlement';
import { INTERRUPTED_PREFIX } from './resultStatus';

/**
 * Build 236: the boot pass of the one settlement (ownerSettlement.ts). It runs only in the Core that holds the singleton
 * lock, before any work starts, so nothing is held by this process: every attempt a `core:` owner left is settled
 * (Interrupted / cancelled; open tool calls → outcome_unknown), whatever PID it names. An outside worker's attempt stays
 * while its lease runs. A scheduled routine the restart cut short is told to the owner.
 */
export function settleAttemptsOnBoot(db: CoreDatabase, now = new Date()): Array<Extract<OwnerGoneOutcome, { outcome: 'failed' | 'cancelled' }>> {
  const settled = settleOwnersGone(db, { held: () => false, actor: 'core:boot-reconciliation', why: 'Pandesh restarted', now })
    .filter((r): r is Extract<OwnerGoneOutcome, { outcome: 'failed' | 'cancelled' }> => r.outcome !== 'skipped');
  for (const r of settled) {
    if (r.outcome !== 'failed') continue;
    // A scheduled routine that the restart cut short must reach the owner (its finish-hook died with the process).
    try {
      const origin = db.get<{ clientId: string; title: string }>('SELECT r.clientId AS clientId, substr(r.currentMessage, 1, 160) AS title FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [r.attemptId]);
      // A run the scheduler still has on record is repeated or reported by the scheduler itself (scheduledRuns.ts).
      if (origin?.clientId === SCHEDULER_CLIENT_ID && !scheduledRunIsOpen(db, r.attemptId)) {
        enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-run:${r.attemptId}`, title: 'A scheduled routine was interrupted', body: `${(/^\[Scheduled task "([^"]+)"/.exec(origin.title)?.[1] ?? origin.title).slice(0, 80)} was cut short by a restart. It was not repeated; open Tasks to resume it.` });
      }
    } catch { /* best effort: the attempt record stays */ }
  }
  return settled;
}

/**
 * D6: a conversation's shared governed-capability anchor ("M38 governed
 * capability dispatch anchor for conv_…") is opened once and was never closed,
 * so every conversation that ever used a capability left a `running` attempt
 * behind, and they piled up across restarts. After a restart no adapter can
 * still be executing on one, so an anchor with no pending approval and no saved
 * continuation is settled as completed (its tool ledger stays the record). The
 * conversation's next governed call gets a fresh anchor
 * (`ensureCapabilityAttempt`). Anchors still waiting on a human are untouched.
 */
export function settleIdleCapabilityAnchorsOnBoot(db: CoreDatabase): string[] {
  const settled: string[] = [];
  const anchors = db.all<{ id: string; status: string }>(
    `SELECT a.id AS id, a.status AS status
       FROM attempts a JOIN requests r ON r.id = a.requestId
      WHERE r.routeReason = 'm38_capability_dispatch' AND a.parentAttemptId IS NULL
        AND a.status IN ('created', 'running', 'waiting_for_approval')`,
  );
  for (const anchor of anchors) {
    // Build 161 audit: an anchor can also be left `waiting_for_approval` after every approval on it was answered or
    // expired (production held four for weeks). With nothing pending it is as idle as a running one.
    if (listApprovalsForAttempt(db, anchor.id).some((approval) => approval.status === 'pending')) continue;
    if (loadLoopContinuation(db, anchor.id)?.pendingApprovalId) continue;
    const actor = 'core:boot-reconciliation';
    try {
      db.transaction(() => {
        // Build 236 (F7): at boot nothing can still be running, so a call left open may or may not have run. It is recorded
        // as such (never "completed"), and the anchor fails as interrupted instead of closing as done. (The old check
        // looked for a tool status 'running' that does not exist, so such anchors were closed as completed.)
        const open = db.all<{ id: string }>("SELECT id FROM tool_invocations WHERE attemptId = ? AND status IN ('pending', 'running')", [anchor.id]);
        for (const t of open) db.run("UPDATE tool_invocations SET status = 'outcome_unknown', endedAt = COALESCE(endedAt, ?) WHERE id = ?", [new Date().toISOString(), t.id]);
        if (anchor.status === 'created' || anchor.status === 'waiting_for_approval') transitionAttempt(db, anchor.id, { toStatus: 'running', actor });
        if (open.length) {
          failAttempt(db, anchor.id, { actor, failureReason: `${INTERRUPTED_PREFIX} Pandesh restarted while ${open.length} action${open.length === 1 ? ' was' : 's were'} running; ${open.length === 1 ? 'it' : 'they'} may or may not have run (shown as unknown). Nothing was repeated.` });
        } else {
          transitionAttempt(db, anchor.id, { toStatus: 'completed', actor, reason: 'idle capability anchor closed at Core start' });
        }
      });
      settled.push(anchor.id);
    } catch {
      // An anchor in a state this walk cannot settle stays as it is; the next start tries again.
    }
  }
  return settled;
}

/**
 * Release blocker 2026-11-09: between restarts a conversation's anchor stayed `running` after its turn was over (the
 * boot sweep above only runs at Core start), so task lists showed phantom running work. When a turn in a conversation
 * ends, that conversation's unowned anchors are settled the same way — but only when no approval is pending, no
 * continuation is saved and no tool call is still running on them, so a call in flight is never cut off. The next
 * governed call gets a fresh anchor generation (`ensureCapabilityAttempt`); nothing is re-executed.
 */
export function settleIdleCapabilityAnchorsForConversation(db: CoreDatabase, conversationId: string, actor = 'core:executor'): string[] {
  const settled: string[] = [];
  const anchors = db.all<{ id: string; status: string }>(
    `SELECT a.id AS id, a.status AS status
       FROM attempts a JOIN requests r ON r.id = a.requestId
      WHERE r.routeReason = 'm38_capability_dispatch' AND a.parentAttemptId IS NULL
        AND r.correlationId = ? AND a.status IN ('created', 'running', 'waiting_for_approval')`,
    [conversationId],
  );
  for (const anchor of anchors) {
    // Build 232 verification: an anchor whose last card expired (its turn timed out or was stopped) stayed
    // `waiting_for_approval` with nothing left to wait for. With no pending card it is as idle as a running one.
    if (listApprovalsForAttempt(db, anchor.id).some((approval) => approval.status === 'pending')) continue;
    if (loadLoopContinuation(db, anchor.id)?.pendingApprovalId) continue;
    // A call still running in this process: a turn's end never cuts it off (the boot pass handles one left open).
    if (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND status = 'pending'", [anchor.id])!.n > 0) continue;
    try {
      if (anchor.status === 'created' || anchor.status === 'waiting_for_approval') transitionAttempt(db, anchor.id, { toStatus: 'running', actor });
      transitionAttempt(db, anchor.id, { toStatus: 'completed', actor, reason: 'idle capability anchor closed when its conversation turn ended' });
      settled.push(anchor.id);
    } catch {
      // A state this walk cannot settle is left as it is; the boot sweep tries again.
    }
  }
  return settled;
}

