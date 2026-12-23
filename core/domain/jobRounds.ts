/**
 * The records of a long job that goes on by itself in rounds (runtime/keepGoing.ts), and where a Stop on one of its
 * rounds has to go. A round is an attempt; the next round is its successor. Between two rounds, and on a screen that
 * still shows the round before, the person's Stop names an attempt that has already ended: it must reach the job.
 */
import type { CoreDatabase } from '../db/connection';
import { isTerminalAttemptStatus } from './attemptTransitions';
import type { AttemptStatus } from '../shared/wireTypes';

export const JOB_CONTINUED_EVENT = 'job_continued';
export const JOB_ROUND_EVENT = 'job_round_started';
export const JOB_ENDED_EVENT = 'job_ended';
/** The turn's own reply told the person that the job goes on by itself (so a restart right after it must not leave them waiting). */
export const JOB_ANNOUNCED_EVENT = 'job_goes_on_announced';
/** The person pressed Stop after a round had ended and before the next one was made. */
export const JOB_STOP_EVENT = 'job_stop_requested';

export const hasAttemptEvent = (db: CoreDatabase, attemptId: string, eventType: string): boolean =>
  Boolean(db.get("SELECT 1 FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = ? LIMIT 1", [attemptId, eventType]));

export function attemptEventMeta<T>(db: CoreDatabase, attemptId: string, eventType: string): T | null {
  const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = ? ORDER BY sequence DESC LIMIT 1", [attemptId, eventType]);
  if (!row) return null;
  try { return JSON.parse(row.metadata) as T; } catch { return null; }
}

/**
 * Where a Stop on an ended attempt goes: to the round of the same job that is alive now (`live`), or on record for the
 * round that ended a moment ago and has no decision yet (`undecided`). Null for everything that is not such a job.
 */
export function stopTargetOfJob(db: CoreDatabase, endedAttemptId: string): { live: string } | { undecided: string } | null {
  let tail = endedAttemptId;
  for (let i = 0; i < 64; i += 1) {
    const next = attemptEventMeta<{ successorAttemptId?: string }>(db, tail, JOB_CONTINUED_EVENT)?.successorAttemptId;
    if (!next || next === tail) break;
    tail = next;
  }
  const status = db.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [tail])?.status;
  if (!status) return null;
  if (!isTerminalAttemptStatus(status as AttemptStatus)) return tail === endedAttemptId ? null : { live: tail };
  if (hasAttemptEvent(db, tail, JOB_ENDED_EVENT) || hasAttemptEvent(db, tail, JOB_STOP_EVENT)) return null;
  return hasAttemptEvent(db, tail, JOB_ANNOUNCED_EVENT) || hasAttemptEvent(db, tail, JOB_ROUND_EVENT) ? { undecided: tail } : null;
}
