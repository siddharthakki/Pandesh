/**
 * Build 236 (audit F1, F5, F6, F7, F8): one settlement for work whose owner is gone.
 *
 * Before, six mechanisms each settled part of it (boot dead-executor settlement, idle anchors, the cancellation sweep,
 * the orphaned-card sweep, the mission boot interruption, the log-only orphan scan), each with its own idea of "alive":
 * a bare PID check (Windows reuses PIDs), a lease, or nothing. This is the one rule and the one function:
 *
 *   Alive = held by this process (the executor's active set, an in-flight capability call, the mission runner, a
 *   background worker, a card a turn is waiting on) — or, for an owner that is not this Core, an unexpired lease with
 *   a fence token. Never a bare PID. It runs only in the Core that holds the singleton lock, so a `core:` owner that this
 *   process does not hold is gone.
 *
 * Settlement is idempotent and atomic: one transaction per attempt; the transition presents the attempt's current fence
 * token (a compare-and-set: a newer owner makes it fail, and it is reported as skipped, never forced); a terminal attempt
 * is left alone. Nothing is ever replayed.
 *   - cancel requested            → cancelled, from any status (a never-started `created` one included: F5)
 *   - waiting for an approval     → its cards expire, the attempt fails "Interrupted: …"
 *   - running / validating        → fails "Interrupted: …"
 *   - open tool calls             → `outcome_unknown` (they may have run; never turned into success or failure)
 *   - open model calls            → failed ("interrupted")
 *   - not started, not cancelled  → untouched
 * A Saath loop suspended on a still-answerable card keeps its durable continuation and is left alone.
 */
import type { CoreDatabase } from '../db/connection';
import type { AttemptRecord } from '../shared/wireTypes';
import { failAttempt, getAttempt, settleCancelledAttempt } from './attempts';
import { isTerminalAttemptStatus } from './attemptTransitions';
import { closeLoopContinuation, loadLoopContinuation } from './attemptLoopContinuation';
import { recordRuntimeEvent } from './runtimeEvents';
import { nowIso } from './ids';
import { INTERRUPTED_PREFIX } from './resultStatus';

/** What this process holds right now (executor, capability calls, missions, background workers, awaited cards). */
export type HeldByThisProcess = (attemptId: string) => boolean;

export type OwnerGoneOutcome =
  | { attemptId: string; outcome: 'cancelled' | 'failed'; previousStatus: string; unknownTools: number }
  | { attemptId: string; outcome: 'skipped'; reason: 'terminal' | 'alive' | 'not_started' | 'awaiting_answer' | 'no_owner' | 'refused'; detail?: string };

export interface OwnerGoneOptions {
  held: HeldByThisProcess;
  actor: string;
  now?: Date;
  /** Why the owner is gone, for the attempt's reason ("Core restarted", "Core is shutting down", …). */
  why: string;
}

/** The one liveness rule. */
export function ownerAlive(attempt: Pick<AttemptRecord, 'id' | 'claimOwner' | 'claimExpiresAt' | 'fenceToken'>, held: HeldByThisProcess, now: Date): boolean {
  if (held(attempt.id)) return true;
  const owner = attempt.claimOwner ?? '';
  // This Core is the only Core (the caller holds the singleton lock): a `core:` owner it does not hold is gone.
  if (owner.startsWith('core:')) return false;
  if (!owner) return false;
  // Another owner (a worker that claimed it through the API): alive while its lease runs. One that declared no lease
  // cannot be judged by time and is left to its own lifecycle (or a cancel request).
  if (!attempt.claimExpiresAt) return true;
  return Boolean(attempt.fenceToken) && Date.parse(attempt.claimExpiresAt) > now.getTime();
}

/** Closes the attempt's open ledgers: tool calls that may have run → outcome_unknown; model calls → failed. */
function closeLedgers(db: CoreDatabase, attemptId: string, actor: string): number {
  const at = nowIso();
  const tools = db.all<{ id: string }>("SELECT id FROM tool_invocations WHERE attemptId = ? AND status IN ('pending', 'running')", [attemptId]);
  for (const t of tools) {
    db.run("UPDATE tool_invocations SET status = 'outcome_unknown', endedAt = COALESCE(endedAt, ?) WHERE id = ? AND status IN ('pending', 'running')", [at, t.id]);
    recordRuntimeEvent(db, { domain: 'tool_invocation', entityId: t.id, eventType: 'tool_invocation_outcome_unknown', actor, metadata: { attemptId } });
  }
  db.run(
    "UPDATE model_invocations SET status = 'failed', endedAt = COALESCE(endedAt, ?), fallbackReason = COALESCE(fallbackReason, 'interrupted') WHERE attemptId = ? AND status NOT IN ('succeeded', 'failed', 'cancelled')",
    [at, attemptId],
  );
  return tools.length;
}

export function settleOwnerGone(db: CoreDatabase, attemptId: string, options: OwnerGoneOptions): OwnerGoneOutcome {
  const now = options.now ?? new Date();
  try {
    return db.transaction((): OwnerGoneOutcome => {
      const attempt = getAttempt(db, attemptId);
      if (isTerminalAttemptStatus(attempt.status)) return { attemptId, outcome: 'skipped', reason: 'terminal' };
      if (ownerAlive(attempt, options.held, now)) return { attemptId, outcome: 'skipped', reason: 'alive' };
      const cancelRequested = Boolean(attempt.cancelRequestedAt);
      if (!cancelRequested && ['created', 'queued', 'paused', 'blocked', 'recovery_required'].includes(attempt.status)) {
        return { attemptId, outcome: 'skipped', reason: 'not_started' };
      }
      if (!cancelRequested && !attempt.claimOwner) return { attemptId, outcome: 'skipped', reason: 'no_owner' };
      let awaiting: string | null = null;
      if (!cancelRequested && attempt.status === 'waiting_for_approval') {
        // A Saath loop suspended on a governed approval resumes after the answer: left alone while that answer can come.
        try { awaiting = loadLoopContinuation(db, attempt.id)?.pendingApprovalId ?? null; } catch { awaiting = null; }
        if (awaiting) {
          const card = db.get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', [awaiting]);
          if (card && ['pending', 'approved', 'rejected'].includes(card.status)) return { attemptId, outcome: 'skipped', reason: 'awaiting_answer' };
        }
      }
      const unknownTools = closeLedgers(db, attempt.id, options.actor);
      if (cancelRequested) {
        settleCancelledAttempt(db, attempt.id, { actor: options.actor, fenceToken: attempt.fenceToken });
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt.id, eventType: 'attempt_owner_gone_settled', actor: options.actor, metadata: { previousStatus: attempt.status, outcome: 'cancelled', why: options.why, unknownTools } });
        return { attemptId, outcome: 'cancelled', previousStatus: attempt.status, unknownTools };
      }
      const failureReason = attempt.status === 'waiting_for_approval'
        ? `${INTERRUPTED_PREFIX} ${options.why} while this task was waiting for your approval. Nothing was approved, rejected or run. Ask again to retry.`
        : `${INTERRUPTED_PREFIX} ${options.why} while this task was running. It was not replayed automatically; any actions already recorded remain as they are${unknownTools ? `, and ${unknownTools} action${unknownTools === 1 ? '' : 's'} may or may not have run (shown as unknown)` : ''}. Press Resume on the task to continue it, or ask again.`;
      failAttempt(db, attempt.id, { fenceToken: attempt.fenceToken, actor: options.actor, failureReason });
      if (awaiting) closeLoopContinuation(db, attempt.id);
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt.id, eventType: 'attempt_owner_gone_settled', actor: options.actor, metadata: { previousStatus: attempt.status, outcome: 'failed', why: options.why, unknownTools } });
      return { attemptId, outcome: 'failed', previousStatus: attempt.status, unknownTools };
    });
  } catch (err) {
    // fence_stale / revision_mismatch / invalid_transition: a newer owner or a concurrent settlement won. Never forced.
    return { attemptId, outcome: 'skipped', reason: 'refused', detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Settles every non-terminal attempt whose owner is gone, keyed by id (an offset page over `updatedAt` skipped rows that
 * settling had just changed, and the old sweeps stopped at 200: F6). Bounded per call by `limit`.
 */
export function settleOwnersGone(db: CoreDatabase, options: OwnerGoneOptions & { limit?: number }): OwnerGoneOutcome[] {
  const limit = options.limit ?? 5_000;
  const out: OwnerGoneOutcome[] = [];
  let cursor = '';
  for (;;) {
    const page = db.all<{ id: string }>(
      "SELECT id FROM attempts WHERE status NOT IN ('completed', 'failed', 'cancelled') AND id > ? ORDER BY id LIMIT 200",
      [cursor],
    );
    for (const row of page) {
      out.push(settleOwnerGone(db, row.id, options));
      if (out.length >= limit) return out;
    }
    if (page.length < 200) return out;
    cursor = page[page.length - 1].id;
  }
}
