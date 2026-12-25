/**
 * The durable record of every occurrence of a scheduled instruction, kept in `routine_runs` (one row per task and due
 * time, enforced by the table's UNIQUE key), so nothing about a run lives only in memory.
 *
 *   waiting   due at `notBefore`: just claimed, or waiting for a model that was not available, or cut off by a restart
 *   running   its attempt was submitted; the row names it
 *   succeeded / failed / skipped   final: nothing touches the row again
 *
 * Until 2026-12-22 the wait for a second try was a timer. A crash or restart in those ten minutes lost the run and its
 * notice, although the occurrence had already been counted as done.
 */
import type { CoreDatabase } from '../db/connection';
import { newId, nowIso } from './ids';
import { claimDueScheduledTasks, isPastItsEnd, type ScheduledTaskRecord } from './scheduledTasks';

/** `routine_runs.routine` of a plain instruction (a Core routine has its own name there). */
export const INSTRUCTION_RUN = 'instruction';

export interface ScheduledRunState {
  dueAt: string;
  late: boolean;
  /** Not started before this moment. */
  notBefore: string;
  /** Attempts submitted for this occurrence so far. */
  tries: number;
  /** How many of them were given back because the model was not there or a restart cut them off. */
  waits: number;
  /** The one repeat after an answer that used no tool has been spent. */
  emptyRetry: boolean;
  attemptId: string | null;
  /** Why it is waiting, for the person. */
  why: string | null;
}
export interface ScheduledRun { id: string; taskId: string; state: ScheduledRunState }

const toRun = (r: { id: string; taskId: string; detailJson: string }): ScheduledRun => ({ id: r.id, taskId: r.taskId, state: JSON.parse(r.detailJson) as ScheduledRunState });

function inStatus(db: CoreDatabase, status: 'waiting' | 'running'): ScheduledRun[] {
  return db.all<{ id: string; taskId: string; detailJson: string }>(
    'SELECT id, taskId, detailJson FROM routine_runs WHERE routine = ? AND status = ? ORDER BY startedAt, id', [INSTRUCTION_RUN, status]).map(toRun);
}
export const waitingRuns = (db: CoreDatabase): ScheduledRun[] => inStatus(db, 'waiting');
export const runningRuns = (db: CoreDatabase): ScheduledRun[] => inStatus(db, 'running');

/**
 * Claims what is due. The schedule moves on and the occurrence is recorded in ONE transaction, so a crash right after it
 * finds the occurrence waiting. An occurrence that is already recorded is not returned again. Core's own routines keep
 * their own ledgers and are passed through.
 */
export function claimScheduledRuns(db: CoreDatabase, now: Date, onMissed: (task: ScheduledTaskRecord, dueAt: string) => void): Array<{ task: ScheduledTaskRecord; late: boolean }> {
  return db.transaction(() => claimDueScheduledTasks(db, now, onMissed).filter(({ task, late }) => {
    if (task.routine) return true;
    // A job of every few minutes that is still at its last run has no second one beside it.
    if (task.recurrence?.kind === 'minutes' && db.get("SELECT 1 FROM routine_runs WHERE taskId = ? AND status IN ('waiting', 'running')", [task.id])) return false;
    const state: ScheduledRunState = { dueAt: task.nextRunAt, late, notBefore: now.toISOString(), tries: 0, waits: 0, emptyRetry: false, attemptId: null, why: null };
    db.run(`INSERT OR IGNORE INTO routine_runs (id, taskId, routine, occurrenceKey, trigger, status, startedAt, detailJson) VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?)`,
      [newId('rrun'), task.id, INSTRUCTION_RUN, `${task.id}@${task.nextRunAt}`, late ? 'catch_up' : 'schedule', now.toISOString(), JSON.stringify(state)]);
    return false;
  }));
}

/** Moves a run on, only from the status it was read in: a second caller holding the same read changes nothing. */
function move(db: CoreDatabase, run: ScheduledRun, from: 'waiting' | 'running', to: 'waiting' | 'running', state: ScheduledRunState): ScheduledRun | null {
  const r = db.run('UPDATE routine_runs SET status = ?, detailJson = ? WHERE id = ? AND status = ? AND detailJson = ?', [to, JSON.stringify(state), run.id, from, JSON.stringify(run.state)]);
  return Number(r.changes) === 1 ? { ...run, state } : null;
}
export const markSubmitted = (db: CoreDatabase, run: ScheduledRun, attemptId: string): ScheduledRun | null =>
  move(db, run, 'waiting', 'running', { ...run.state, tries: run.state.tries + 1, attemptId, why: null });
export const holdRun = (db: CoreDatabase, run: ScheduledRun, change: Pick<ScheduledRunState, 'notBefore' | 'why'> & Partial<Pick<ScheduledRunState, 'waits' | 'emptyRetry'>>): ScheduledRun | null =>
  move(db, run, 'running', 'waiting', { ...run.state, ...change });

/** Ends a run. False when it had already ended, so what goes with the end (a notice) happens once. */
export function endRun(db: CoreDatabase, runId: string, status: 'succeeded' | 'failed' | 'skipped', summary: string): boolean {
  return Number(db.run(`UPDATE routine_runs SET status = ?, finishedAt = ?, summary = ? WHERE id = ? AND status IN ('waiting', 'running')`, [status, nowIso(), summary.slice(0, 2000), runId]).changes) === 1;
}

/** A look that found nothing leaves no record behind: some hundred a day would. Only a run that never started can go. */
export function dropRun(db: CoreDatabase, run: ScheduledRun): void {
  db.run("DELETE FROM routine_runs WHERE id = ? AND status = 'waiting' AND detailJson = ?", [run.id, JSON.stringify(run.state)]);
}

/** Stable for the same try of the same occurrence. `scheduledTaskOfAttempt` reads the task out of it. */
export const runKey = (run: ScheduledRun): string => `sched:${run.taskId}:${Date.parse(run.state.dueAt)}${run.state.tries ? `:try${run.state.tries + 1}` : ''}`;

/** A one-time task is switched off when it is claimed, so "off" says nothing there; `cancelledAt` is the person's word. */
export function stoppedByPerson(db: CoreDatabase, task: ScheduledTaskRecord): boolean {
  if (task.repeat !== 'once' && !isPastItsEnd(task, new Date(task.nextRunAt))) return !task.enabled;
  return Boolean(db.get<{ cancelledAt: string | null }>('SELECT cancelledAt FROM scheduled_tasks WHERE id = ?', [task.id])?.cancelledAt);
}

/** The attempt that speaks for a run: the last one of its request, because Pandesh may hand a failed attempt on to another model. */
export function lastAttemptOf(db: CoreDatabase, attemptId: string): string {
  let last = attemptId;
  for (let i = 0; i < 16; i += 1) {
    const next = db.get<{ id: string }>('SELECT n.id AS id FROM attempts n JOIN attempts a ON a.id = n.predecessorAttemptId AND a.requestId = n.requestId WHERE a.id = ? ORDER BY n.createdAt DESC LIMIT 1', [last])?.id;
    if (!next) break;
    last = next;
  }
  return last;
}

/** The scheduler still has this attempt's run open and will repeat it or report it; nobody else needs to. */
export function scheduledRunIsOpen(db: CoreDatabase, attemptId: string): boolean {
  return runningRuns(db).some((r) => r.state.attemptId && lastAttemptOf(db, r.state.attemptId) === attemptId);
}

/** Lines for the list of scheduled tasks: a one-time task that waits is no longer "active" there, yet can still be cancelled. */
export function waitingRunLines(db: CoreDatabase, when: (iso: string) => string): string[] {
  return waitingRuns(db).filter((r) => r.state.tries > 0).map((r) => {
    const title = db.get<{ title: string }>('SELECT title FROM scheduled_tasks WHERE id = ?', [r.taskId])?.title ?? r.taskId;
    return `- ${title} — its run of ${when(r.state.dueAt)} has not happened yet (${r.state.why ?? 'waiting'}); tries again at ${when(r.state.notBefore)} [${r.taskId}]`;
  });
}
