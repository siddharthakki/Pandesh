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

/**
 * An outside owner that declared no lease is not provably alive. It is given this long since the attempt's last
 * recorded activity (its own update, a tool or model call starting or ending), then it counts as gone (Build 236 review).
 */
export const LEASELESS_OWNER_GRACE_MS = 30 * 60_000;

/** The latest moment anything was recorded for the attempt: its own update, or a tool or model call on it. */
export function lastRecordedActivity(db: CoreDatabase, attempt: Pick<AttemptRecord, 'id' | 'updatedAt'>): string {
  const row = db.get<{ t: string | null }>(
    `SELECT MAX(t) AS t FROM (
       SELECT MAX(COALESCE(endedAt, startedAt)) AS t FROM tool_invocations WHERE attemptId = ?
       UNION ALL SELECT MAX(COALESCE(endedAt, startedAt)) AS t FROM model_invocations WHERE attemptId = ?)`,
    [attempt.id, attempt.id],
  );
  const other = row?.t ?? null;
  return other && Date.parse(other) > Date.parse(attempt.updatedAt) ? other : attempt.updatedAt;
}

/**
 * The one liveness rule. `lastActivityAt` (see lastRecordedActivity) bounds an outside owner that declared no lease;
 * without it, such an owner is judged by the attempt's own last update.
 */
export function ownerAlive(
  attempt: Pick<AttemptRecord, 'id' | 'claimOwner' | 'claimExpiresAt' | 'fenceToken' | 'updatedAt'>,
  held: HeldByThisProcess,
  now: Date,
  lastActivityAt?: string,
): boolean {
  if (held(attempt.id)) return true;
  const owner = attempt.claimOwner ?? '';
  // This Core is the only Core (the caller holds the singleton lock): a `core:` owner it does not hold is gone.
  if (owner.startsWith('core:')) return false;
  if (!owner) return false;
  // Another owner (a worker that claimed it through the API): alive while its lease runs. Judged by the lease alone: the
  // generic claim route (claimAttempt) takes a lease without a fence token, and such a worker is just as alive.
  if (attempt.claimExpiresAt) return Date.parse(attempt.claimExpiresAt) > now.getTime();
  // No lease: not provably alive. A bounded grace since its last recorded activity, then it is gone.
  const last = Date.parse(lastActivityAt ?? attempt.updatedAt);
  return Number.isFinite(last) && now.getTime() - last < LEASELESS_OWNER_GRACE_MS;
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

/** How long a never-started delegated child is given before it counts as orphaned (it normally starts within seconds). */
export const ORPHAN_CHILD_GRACE_MS = 10 * 60_000;

/**
 * A delegated child (not a capability anchor) that is still `created` well after it was made, whose parent attempt is
 * terminal, and that no running mission references. Anything without a parent (a client's own request) is never one.
 */
function neverStartedOrphan(db: CoreDatabase, attempt: AttemptRecord, now: Date): boolean {
  if (!attempt.parentAttemptId) return false;
  if (now.getTime() - Date.parse(attempt.createdAt) < ORPHAN_CHILD_GRACE_MS) return false;
  const parent = db.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [attempt.parentAttemptId]);
  if (!parent || !isTerminalAttemptStatus(parent.status as AttemptRecord['status'])) return false;
  const anchor = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM requests WHERE id = ? AND routeReason = 'm38_capability_dispatch'", [attempt.requestId])?.n ?? 0;
  if (anchor > 0) return false;
  const inRunningMission = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM mission_steps s JOIN missions m ON m.id = s.missionId WHERE s.childAttemptId = ? AND m.status = 'running'", [attempt.id])?.n ?? 0;
  return inRunningMission === 0;
}

export function settleOwnerGone(db: CoreDatabase, attemptId: string, options: OwnerGoneOptions): OwnerGoneOutcome {
  const now = options.now ?? new Date();
  try {
    return db.transaction((): OwnerGoneOutcome => {
      const attempt = getAttempt(db, attemptId);
      if (isTerminalAttemptStatus(attempt.status)) return { attemptId, outcome: 'skipped', reason: 'terminal' };
      if (ownerAlive(attempt, options.held, now, lastRecordedActivity(db, attempt))) return { attemptId, outcome: 'skipped', reason: 'alive' };
      const cancelRequested = Boolean(attempt.cancelRequestedAt);
      if (!cancelRequested && attempt.status === 'created' && neverStartedOrphan(db, attempt, now)) {
        // Build 236 review (C): a delegated child that never started, whose parent has ended and that no running mission
        // is about to start, will never run. Settled (it did nothing), so it is not left "created" for ever.
        const failureReason = `${INTERRUPTED_PREFIX} the task that delegated this one ended before it started. It never ran; nothing was done.`;
        failAttempt(db, attempt.id, { fenceToken: attempt.fenceToken, actor: options.actor, failureReason });
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt.id, eventType: 'attempt_owner_gone_settled', actor: options.actor, metadata: { previousStatus: 'created', outcome: 'failed', why: 'parent ended before it started', unknownTools: 0 } });
        return { attemptId, outcome: 'failed', previousStatus: 'created', unknownTools: 0 };
      }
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
    // One commit per page (a commit is an fsync: on a slow disk one per attempt made a boot with many orphans crawl).
    // Each attempt is still its own unit: settleOwnerGone runs in a savepoint, and a refused compare-and-set rolls back
    // only that attempt.
    let full = false;
    db.transaction(() => {
      for (const row of page) {
        out.push(settleOwnerGone(db, row.id, options));
        if (out.length >= limit) { full = true; return; }
      }
    });
    if (full) return out;
    if (page.length < 200) return out;
    cursor = page[page.length - 1].id;
  }
}
