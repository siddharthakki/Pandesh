/**
 * Resume interrupted work (M2, reliability program).
 *
 * A Core restart, crash or app update used to end a running task with "Interrupted … not replayed automatically"; the
 * owner had to ask again and the new turn knew nothing of what had already been done. Resuming creates a successor attempt
 * of the SAME request (same model, same folder, same permission policy — every approval and fence applies again) whose
 * prompt carries Core's own account of the interrupted attempt, built from the tool journal and never from the model's
 * words: what was already done (and must not be repeated), what was started without a recorded outcome, and what was
 * only read. The replay guard (replayGuard.ts) enforces "not repeated" in code.
 */
import type { CoreDatabase } from '../db/connection';
import { getAttempt, rerouteAttempt } from '../domain/attempts';
import { getAttemptContext } from '../domain/attemptContext';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { deriveResultStatus } from '../domain/resultStatus';
import { listEntriesForAttempt } from '../domain/toolJournal';
import { isConsequentialTool } from './turnOutcome';
import { predecessorChain } from './replayGuard';
import { CoreError } from '../domain/errors';

const RESUME_DONE_LIMIT = 25;
const RESUME_READ_LIMIT = 12;

/** `doneOmitted` / `readOmitted`: earlier steps cut from the lists (Build 326); the OUTCOME UNKNOWN list is never cut. */
export interface ResumeSummary { done: string[]; unknown: string[]; read: string[]; doneOmitted?: number; readOmitted?: number }

/** What the interrupted attempt (and the attempts before it) did, from the journal and the invocation ledger. */
export function summarizeForResume(db: CoreDatabase, attemptId: string): ResumeSummary {
  const done: string[] = []; const unknown: string[] = []; const read: string[] = [];
  let readOmitted = 0;
  const chain = [attemptId, ...predecessorChain(db, attemptId)].reverse();
  for (const id of chain) {
    for (const e of listEntriesForAttempt(db, id)) {
      const detail = e.summary && e.summary.trim().length > 2 ? ` — ${e.summary.replace(/\s+/g, ' ').slice(0, 110)}` : '';
      if (!isConsequentialTool(e.toolName)) {
        const target = String((e.args as { filePath?: string; dirPath?: string; path?: string }).filePath ?? (e.args as { dirPath?: string }).dirPath ?? '').slice(0, 80);
        if (e.status === 'succeeded') {
          if (read.length < RESUME_READ_LIMIT) read.push(`${e.toolName}${target ? ` ${target}` : ''}`);
          else readOmitted += 1;
        }
        continue;
      }
      if (e.status === 'succeeded') done.push(`${e.toolName} ${JSON.stringify(e.args).slice(0, 110)}${detail}`);
    }
    for (const r of db.all<{ toolName: string; argsSummary: string }>("SELECT toolName, argsSummary FROM tool_invocations WHERE attemptId = ? AND status IN ('pending','outcome_unknown')", [id])) {
      if (isConsequentialTool(r.toolName)) unknown.push(`${r.toolName} ${r.argsSummary.slice(0, 110)}`);
    }
  }
  return { done: done.slice(-RESUME_DONE_LIMIT), unknown, read, doneOmitted: Math.max(0, done.length - RESUME_DONE_LIMIT), readOmitted };
}

export function resumeGuidance(summary: ResumeSummary, workspace: string | null = null): string {
  const lines = ['This task was INTERRUPTED (the app or Core restarted while it ran) and is being resumed. Pandesh Core\'s record of the earlier attempt:'];
  const doneOmitted = summary.doneOmitted ?? 0;
  const readOmitted = summary.readOmitted ?? 0;
  lines.push(summary.done.length ? `ALREADY DONE (do not repeat; Core refuses an identical repeat):\n- ${summary.done.join('\n- ')}${doneOmitted > 0 ? `\n(${doneOmitted} earlier completed step${doneOmitted === 1 ? ' is' : 's are'} not listed)` : ''}` : 'Nothing consequential was completed before the interruption.');
  if (summary.unknown.length) lines.push(`STARTED BUT OUTCOME UNKNOWN (check the real state with a read tool before deciding whether to do it):\n- ${summary.unknown.join('\n- ')}`);
  if (summary.read.length) lines.push(`Already read (no need to read again unless it may have changed):\n- ${summary.read.join('\n- ')}${readOmitted > 0 ? `\n(${readOmitted} more read${readOmitted === 1 ? ' is' : 's are'} not listed)` : ''}`);
  if (workspace) lines.push(`The task's working folder is ${workspace}. Folder names in the request (inbox, reports, ...) mean folders inside it: use the file tools (list_directory, read_file, write_file) there, exactly as the first attempt did, not mail or other connectors.`);
  lines.push('Continue the SAME request from where it stopped. Do only what is still missing, then say exactly what now exists. Ignore any earlier reply that says the work is under way.');
  return lines.join('\n\n');
}

/** The last attempt of the successor chain that starts at `attemptId` (itself when it has no successor). Bounded and cycle-safe. */
function successorTail(db: CoreDatabase, attemptId: string): string {
  const seen = new Set<string>([attemptId]);
  let current = attemptId;
  for (let i = 0; i < 500; i += 1) {
    const next = db.get<{ id: string }>('SELECT id FROM attempts WHERE predecessorAttemptId = ? ORDER BY createdAt ASC, id ASC LIMIT 1', [current]);
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    current = next.id;
  }
  return current;
}

/**
 * Build 326 (audit 2026-12-16, B2): what a resume request came to.
 *  - `created`: a new successor was made (from the attempt asked for, or from the tail of its chain when it was already resumed).
 *  - `active`: the chain's tail is still going (or waiting for the person); nothing new was made.
 *  - `not_resumable`: the chain's tail ended in a state that is not resumed (finished, stopped by the person, declined);
 *    nothing new was made and `reason` says why.
 * `startable` is true for a tail that was created but never started, so the caller can start it as before.
 */
export interface ResumeResolution {
  outcome: 'created' | 'active' | 'not_resumable';
  attempt: ReturnType<typeof getAttempt>;
  reason?: string;
  startable?: boolean;
}

/**
 * Creates the successor attempt for an interrupted or failed (not cancelled) attempt. An attempt that was already resumed
 * resolves to the tail of its successor chain: an interrupted tail is resumed (one new successor), a running tail is
 * reported as already running, and a tail that ended for good is reported as such. Never makes two successors of one attempt.
 * Throws a CoreError when the attempt asked for cannot be resumed at all.
 */
export function resolveResume(db: CoreDatabase, attemptId: string, actor: string): ResumeResolution {
  const first = getAttempt(db, attemptId);
  const firstResult = deriveResultStatus(db, attemptId);
  if (first.cancelRequestedAt || firstResult.status === 'cancelled') throw new CoreError('invalid_transition', 'a task the user stopped is not resumed');
  const hasSuccessor = Boolean(db.get('SELECT 1 FROM attempts WHERE predecessorAttemptId = ? LIMIT 1', [attemptId]));
  if (!hasSuccessor && !['interrupted', 'failed', 'partial'].includes(firstResult.status)) throw new CoreError('invalid_transition', `a ${firstResult.status} task cannot be resumed`);
  if (db.get("SELECT 1 FROM approvals WHERE attemptId = ? AND status = 'rejected' LIMIT 1", [attemptId])) throw new CoreError('invalid_transition', 'a task whose approval was declined is not resumed');
  const tailId = successorTail(db, attemptId);
  if (tailId === attemptId) return { outcome: 'created', attempt: createSuccessor(db, attemptId, actor) };

  const tail = getAttempt(db, tailId);
  const tailResult = deriveResultStatus(db, tailId);
  if (tail.cancelRequestedAt || tailResult.status === 'cancelled') {
    return { outcome: 'not_resumable', attempt: tail, reason: 'this task was already resumed and the resumed run was stopped; a stopped task is not resumed again' };
  }
  if (db.get("SELECT 1 FROM approvals WHERE attemptId = ? AND status = 'rejected' LIMIT 1", [tailId])) {
    return { outcome: 'not_resumable', attempt: tail, reason: 'this task was already resumed and an approval in the resumed run was declined; it is not resumed again' };
  }
  if (tail.status !== 'completed' && tail.status !== 'failed') {
    // created / running / waiting for approval / paused / blocked / needing a decision: the resumed run is still the live one.
    return { outcome: 'active', attempt: tail, startable: tail.status === 'created', reason: 'this task was already resumed and the resumed run is still active' };
  }
  if (!['interrupted', 'failed', 'partial'].includes(tailResult.status)) {
    return { outcome: 'not_resumable', attempt: tail, reason: `this task was already resumed and the resumed run ${tailResult.status === 'completed' ? 'finished' : `ended as ${tailResult.status}`}; there is nothing to resume` };
  }
  return { outcome: 'created', attempt: createSuccessor(db, tailId, actor) };
}

/** Back-compatible form: the attempt a resume came to (a new successor, or the chain's live tail). Throws for a refusal. */
export function resumeInterruptedAttempt(db: CoreDatabase, attemptId: string, actor: string) {
  const resolution = resolveResume(db, attemptId, actor);
  if (resolution.outcome === 'not_resumable') throw new CoreError('invalid_transition', resolution.reason ?? 'this task cannot be resumed');
  return resolution.attempt;
}

function createSuccessor(db: CoreDatabase, attemptId: string, actor: string) {
  const attempt = getAttempt(db, attemptId);
  const result = deriveResultStatus(db, attemptId);
  const context = getAttemptContext(db, attemptId);
  const chainLength = predecessorChain(db, attemptId).length + 1;
  const guidance = resumeGuidance(summarizeForResume(db, attemptId), (context as { workspaceRoot?: string | null }).workspaceRoot ?? null);
  const successor = db.transaction(() => {
    const created = rerouteAttempt(db, {
      predecessorAttemptId: attemptId, actor, provider: context.selectedProvider, model: context.selectedModel,
      fingerprint: 'interrupted', reason: 'Resumed after an interruption', rerouteIndex: chainLength, continuesUnfinishedTurn: true, guidance,
    });
    recordRuntimeEvent(db, { domain: 'attempt', entityId: created.id, eventType: 'attempt_escalated', actor, metadata: { predecessorAttemptId: attemptId, failedModel: context.selectedModel, selectedModel: context.selectedModel, provider: context.selectedProvider, why: 'interrupted', reason: 'resumed' } });
    recordRuntimeEvent(db, { domain: 'attempt', entityId: created.id, eventType: 'attempt_resumed', actor, metadata: { predecessorAttemptId: attemptId, previousStatus: attempt.status, previousResult: result.status } });
    return created;
  });
  return successor;
}
