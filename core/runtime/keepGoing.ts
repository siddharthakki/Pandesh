/**
 * A long job keeps going by itself.
 *
 * A turn in the person's Auto folder that reaches the step limit of one turn (or that a loop guard ended) used to stop
 * with "say continue", and the next turn knew little of what had been done. Here Core decides, from its own records,
 * whether the same request goes on in a fresh context: a successor attempt (the same request, the same model, the same
 * frozen permission, every card as before) whose prompt carries Core's handover (jobHandover.ts).
 *
 * It is bounded and it leaves a record for every decision:
 *  - one decision per ended round, written in the same transaction as its effect: `job_continued` together with the
 *    successor attempt, or `job_ended` together with the closing report. A round that has its decision is never
 *    decided again, so a tick that runs any number of times with nothing changed writes nothing;
 *  - at most JOB_MAX_ROUNDS rounds and JOB_MAX_MS of time;
 *  - it ends at once when the person pressed Stop, wrote a new message, declined or did not answer a card, when the
 *    Auto permission of the folder is gone, and when JOB_NO_PROGRESS_ROUNDS rounds in a row brought nothing new by
 *    Core's own measure (no new file state, no newly passing check, no new completed action);
 *  - a Stop between two rounds counts too (jobRounds.ts), and a round that a restart delayed is asked all of this again
 *    before it starts;
 *  - model, provider, folder and frozen permission are compared at every boundary with what the job began with, and the new
 *    round is compared with the one before it: a difference ends the job;
 *  - never another model (a job that ends is not handed to the reroute or the escalation), never a wider permission, never a cloud run, never a delegated or mission child (those
 *    are sequenced by the mission runner).
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import type { AttemptRecord } from '../shared/wireTypes';
import { failAttempt, getAttempt, rerouteAttempt } from '../domain/attempts';
import { getAttemptContext } from '../domain/attemptContext';
import { getRequest } from '../domain/requests';
import { appendMessage } from '../domain/conversations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { JOB_ANNOUNCED_EVENT, JOB_CONTINUED_EVENT, JOB_ENDED_EVENT, JOB_ROUND_EVENT, JOB_STOP_EVENT, attemptEventMeta as eventMeta, hasAttemptEvent as hasEvent } from '../domain/jobRounds';
import { repeatAllowed } from '../domain/missions';
import { isCheckOrReadCommand, isNonMutatingShellCommand } from '../domain/mutationPolicy';
import { frozenPermissionFor, workspaceInFrozenAutoFolder } from '../domain/permissionModes';
import { listEntriesForAttempt } from '../domain/toolJournal';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { heldAndLocal } from './heldCommand';
import { argsHash } from './replayGuard';
import { changedInputs } from './changedInputs';
import { snapshotFiles } from './delegationVerification';
import { READ_TOOLS } from './readTools';
import { isConsequentialTool, REFUSED_PATTERN } from './turnOutcome';
import { getTurnReceipt, provenByCheck } from './turnReceipt';
import { callFailedByOutage, modelWasUnavailable } from './modelAway';
import { collectHandover, jobChain, renderFreshLook, renderHandover, renderJobReport, tokensOf } from './jobHandover';

/** Rounds of one job, the first turn included. 16 is also as far back as the replay guard looks, so no earlier action is forgotten. */
export const JOB_MAX_ROUNDS = 16;
/** The time one job may take from its first step: the limit a mission already has. */
export const JOB_MAX_MS = 8 * 60 * 60_000;
/** Rounds in a row without anything new before the job ends. */
export const JOB_NO_PROGRESS_ROUNDS = 2;
/** Times a job is taken up again after a restart of Core. */
export const JOB_MAX_RESTARTS = 2;
/** The same when every round in between brought something new: a job of hours lives through an update and a restart of the PC. */
export const JOB_MAX_RESTARTS_IN_ALL = 6;
/**
 * The model went away for two minutes and a job of 600 files ended at 362 (packaged app, 27 Dec 2026). So the job waits and tries again: minutes after
 * each failed try in a row. When the last one fails too, about an hour and a half later, it ends with its report.
 */
export const MODEL_AWAY_MINUTES: readonly number[] = [1, 2, 5, 10, 15, 30, 30];
export const JOB_WAITING_EVENT = 'job_waits_for_model';
/**
 * Gone before the round could begin, or in the middle of it. Then the round ends as "partly done", or even as done, and the cut reply says why.
 * A failed round is also judged by its last model call; a completed one is not, since a check after a whole reply may be what failed.
 */
function modelAway(db: CoreDatabase, a: AttemptRecord): boolean {
  if ((a.status !== 'failed' && a.status !== 'completed') || /^Interrupted:/.test(a.failureReason ?? '')) return false;
  if (callFailedByOutage(eventMeta<{ error?: string }>(db, a.id, 'reply_cut_off')?.error)) return true;
  if (a.status !== 'failed') return false;
  if (modelWasUnavailable(a.failureReason)) return true;
  const last = eventMeta<{ status?: string | number; error?: string }>(db, a.id, 'model_call');
  return last?.status === 502 || last?.status === 503 || last?.status === 504 || callFailedByOutage(last?.error);
}
/** How far back the tick looks for a round that a restart left behind. */
const TICK_WINDOW_MS = 48 * 60 * 60_000;

export { JOB_ANNOUNCED_EVENT, JOB_CONTINUED_EVENT, JOB_ENDED_EVENT, JOB_ROUND_EVENT, JOB_STOP_EVENT };
const ACTOR = 'core:keep-going';

type RoundEnd = 'step_limit' | 'guard' | 'finished' | 'cancelled' | 'interrupted' | 'failed' | 'running';

/** How a round ended, from the attempt's status and Core's own events. */
function roundEndOf(db: CoreDatabase, attempt: AttemptRecord): RoundEnd {
  if (attempt.status === 'cancelled' || attempt.cancelRequestedAt) return 'cancelled';
  if (attempt.status === 'failed' && /^Interrupted:/.test(attempt.failureReason ?? '')) return 'interrupted';
  if (attempt.status !== 'completed' && attempt.status !== 'failed') return 'running';
  // A turn cut at the limit gives its reply (`turn_unfinished`) and is then judged by Core: `completed`, or `failed` because a named
  // file is still missing or the last check failed. Both are the middle of a long job. A turn that broke (the model, the
  // engine) never came to that reply.
  if (hasEvent(db, attempt.id, 'turn_unfinished')) {
    if (hasEvent(db, attempt.id, 'progress_guard_stopped')) return 'guard';
    if (hasEvent(db, attempt.id, 'step_ceiling_reached')) return 'step_limit';
  }
  return attempt.status === 'failed' ? 'failed' : 'finished';
}

/** True when this attempt belongs to a job Core already continued at least once. */
export function inJob(db: CoreDatabase, attemptId: string): boolean {
  return jobChain(db, attemptId).some((id) => hasEvent(db, id, JOB_ROUND_EVENT));
}

function successorOf(db: CoreDatabase, attemptId: string): string | null {
  return db.get<{ id: string }>('SELECT id FROM attempts WHERE predecessorAttemptId = ? ORDER BY createdAt ASC, id ASC LIMIT 1', [attemptId])?.id ?? null;
}

/** True when a tool of this attempt has done something: the turn was at work, not only thinking about an answer. */
const hadBegun = (db: CoreDatabase, attemptId: string): boolean => listEntriesForAttempt(db, attemptId).some((e) => e.status === 'succeeded');

const decided = (db: CoreDatabase, attemptId: string): boolean => hasEvent(db, attemptId, JOB_CONTINUED_EVENT) || hasEvent(db, attemptId, JOB_ENDED_EVENT);

/**
 * What a round added by Core's own measure: file states, passing checks and completed actions that no earlier round of the
 * job has. Reads (also those of a command line), bookkeeping, refused calls and repeats of an earlier call add nothing.
 */
export function roundProgress(db: CoreDatabase, attemptId: string): number {
  const chain = jobChain(db, attemptId);
  const keysOf = (id: string, passedBefore: Map<string, boolean>): Set<string> => {
    const keys = new Set<string>();
    for (const e of listEntriesForAttempt(db, id)) {
      const ok = e.status === 'succeeded' && !REFUSED_PATTERN.test(String(e.resultText ?? '').split('\n')[0]) && !/^(?:Already in place|ALREADY DONE|NOT DONE|Not run)\b/.test(String(e.resultText ?? ''));
      if (/^(?:ALREADY DONE|NOT DONE|Not run)\b/.test(String(e.resultText ?? ''))) continue; // it never ran, whatever its status
      const call = `${e.toolName}:${argsHash(e.args)}`;
      if (e.toolName === 'run_checks' || e.toolName === 'run_command') {
        const line = String((e.args as Record<string, unknown>).command ?? '');
        if (isNonMutatingShellCommand(line)) continue; // it only looked
        // A check that passes now and did not pass the last time it ran (or never ran) is new.
        if (ok && passedBefore.get(call) !== true) keys.add(`pass:${call}:${passedBefore.has(call) ? 'fixed' : 'first'}`);
        passedBefore.set(call, ok);
        continue;
      }
      if (ok && isConsequentialTool(e.toolName)) keys.add(`did:${call}`);
    }
    return keys;
  };
  const seen = new Set<string>();
  const passed = new Map<string, boolean>();
  for (const id of chain.slice(0, -1)) for (const k of keysOf(id, passed)) seen.add(k);
  let fresh = 0;
  for (const k of keysOf(attemptId, passed)) if (!seen.has(k)) fresh += 1;
  return fresh;
}

export type JobDecision =
  | { action: 'none' }
  | { action: 'continue'; round: number; progress: number; /** The work is done: this round looks at it once more. */ look?: true }
  /** The model is away: nothing is decided yet, and nobody else takes the job over. */
  | { action: 'wait'; untilMs: number; tries: number }
  | { action: 'end'; reason: string; cause: string; progress: number };

interface StopReason { cause: string; reason: string }

export interface DecideOptions {
  nowMs?: number;
  /** The engine asks before the turn has ended, to word its reply: how the turn is about to end. */
  ending?: 'step_limit' | 'guard' | 'failed';
  /** With `ending`: why the last model call of the turn failed. */
  modelError?: string;
  /** Only the tick, after a restart, takes up a round that was interrupted. */
  afterRestart?: boolean;
}

const STOPPED: StopReason = { cause: 'stopped', reason: 'you pressed Stop' };
const NOT_MADE: StopReason = { cause: 'not_made', reason: 'the next round could not be started because of a fault in Pandesh. What is done stays done; say "continue" to take it up again' };

const stoppedByPerson = (db: CoreDatabase, chain: string[]): boolean =>
  chain.some((id) => hasEvent(db, id, JOB_STOP_EVENT) || Boolean(db.get('SELECT 1 FROM attempts WHERE id = ? AND cancelRequestedAt IS NOT NULL', [id])));

/**
 * A card of the job, whoever carries it: the rounds themselves, work they own (a delegated child, a capability anchor), or
 * the chat's own capability anchor. Only cards asked since `since`. A card that a restart took away was not left unanswered by the person: a job
 * that stood at one stayed dead after the start, with 120 of 120 pieces done (packaged app, 27 Dec 2026). The next round asks again.
 */
function cardOf(db: CoreDatabase, attemptIds: string[], conversationId: string | null | undefined, statuses: string[], since: string): string | null {
  const ids = attemptIds.map(() => '?').join(',');
  return db.get<{ status: string }>(
    `SELECT p.status AS status FROM approvals p JOIN attempts a ON a.id = p.attemptId JOIN requests r ON r.id = a.requestId
      WHERE p.status IN (${statuses.map(() => '?').join(',')}) AND p.requestedAt >= ?
        AND NOT (p.status = 'expired' AND EXISTS (SELECT 1 FROM runtime_events e WHERE e.entityId = p.id AND e.eventType = 'approval_expired' AND e.actor IN ('core:boot-reconciliation', 'core:shutdown')))
        AND (a.id IN (${ids}) OR a.parentAttemptId IN (${ids}) OR (r.routeReason = 'm38_capability_dispatch' AND r.correlationId = ?))
      ORDER BY p.requestedAt DESC LIMIT 1`,
    [...statuses, since, ...attemptIds, ...attemptIds, conversationId ?? ''],
  )?.status ?? null;
}

/** What a round stands on: provider, model, folder, tools and frozen permission, as one comparable text. */
function footingOf(db: CoreDatabase, attemptId: string): string {
  const c = getAttemptContext(db, attemptId);
  return JSON.stringify([c.selectedProvider, c.selectedModel, c.workspaceRoot ?? null, c.permittedCapabilities, c.approvalPolicy, c.modelSelection?.userOverrode ?? null]);
}

/** The first round of the job this chain is in now: after the last closed one, when the person took the work up again. */
function jobStart(db: CoreDatabase, chain: string[]): string {
  let first = chain.length - 1;
  while (first > 0 && hasEvent(db, chain[first - 1], JOB_CONTINUED_EVENT)) first -= 1;
  return chain[first];
}

/** Work the job started that is still going (a delegated child, a mission): a round that waits for it is not a round without progress. */
function ownedWorkRuns(db: CoreDatabase, chain: string[]): boolean {
  const ids = chain.map(() => '?').join(',');
  return Boolean(db.get(`SELECT 1 FROM missions WHERE parentAttemptId IN (${ids}) AND status = 'running' LIMIT 1`, chain)
    ?? db.get(`SELECT 1 FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.parentAttemptId IN (${ids}) AND a.status IN ('queued','running','validating')
        AND (r.routeReason IS NOT 'm38_capability_dispatch' OR EXISTS (SELECT 1 FROM tool_invocations t WHERE t.attemptId = a.id AND t.status IN ('pending','running'))) LIMIT 1`, chain));
}

/** Calls that keep notes of the turn or work something out: made again, nothing is different. */
const NOTES_ONLY = /^(?:update_plan|update_task_outcome|declare_execution_plan|request_tools|calculate|resolve_time|find_skill|read_skill)$/;
/** Work on files: what was made is on record and on the disk, and the next change asks on its card again. */
const FILE_WORK = /^(?:write_file|edit_file|create_folder|copy_file|move_file|create_office_document|export_document_pdf)$/;
/**
 * Outside an Auto folder a job goes on after a restart, or at the step limit of one turn when that turn got something done, only when nothing it did could happen twice unseen: it had looked, worked
 * on files, or run commands that came to their end (repeatedCommandRefusal keeps those from a second run). Packaged app, 29 Dec 2026: sixty letters
 * read, the PC started again, and nothing went on. Whatever comes next asks on its card as before. A message, a reminder or anything else that acts,
 * and a change or a command whose end nobody knows, leave the decision to the person.
 */
function cutInPlainWork(db: CoreDatabase, attemptId: string, chain: string[], ending?: RoundEnd): boolean {
  // A round that was made and not started yet stands for the one before it.
  const at = getAttempt(db, attemptId).status === 'created' ? chain[chain.indexOf(attemptId) - 1] : attemptId;
  if (!at) return false;
  const cut = /^Interrupted:/.test(getAttempt(db, at).failureReason ?? '');
  if (!cut && ((at === attemptId ? ending : undefined) ?? roundEndOf(db, getAttempt(db, at))) !== 'step_limit') return false;
  // Switched off while the job ran, Auto ends it: the person took it back.
  if (!cut && (beganOnAuto(db, chain) || roundProgress(db, at) === 0)) return false;
  const calls = db.all<{ n: string; a: string | null; s: string }>(`SELECT toolName AS n, argsSummary AS a, status AS s FROM tool_invocations WHERE attemptId IN (${chain.map(() => '?').join(',')})`, chain);
  return calls.every((c) => {
    if (READ_TOOLS.has(c.n) || NOTES_ONLY.test(c.n)) return true;
    if (c.n !== 'run_checks' && !FILE_WORK.test(c.n)) return false;
    if (!/^(?:pending|running|outcome_unknown)$/.test(c.s)) return true;
    if (c.n !== 'run_checks') return false;
    try { return isNonMutatingShellCommand(String((JSON.parse(c.a ?? '') as { command?: unknown }).command ?? '')); } catch { return false; }
  });
}

const beganOnAuto = (db: CoreDatabase, chain: string[]): boolean => (frozenPermissionFor(db, [jobStart(db, chain)]).folderAutoIds ?? []).length > 0;

/** From here on a piece of making is long enough for a second look: it takes about as long as the making, and a small thing is quickly looked at by the person. */
export const LOOK_AFTER_CALLS = 40;
const LOOK_AFTER_FILES = 3;
const MADE_FOR_USE = /\.(?:html?|[cm]?[jt]sx?|vue|svelte|py|ps1|css|svg)$/i;
const IN_A_HURRY = /\b(?:quick(?:ly)?|just a (?:draft|sketch)|rough draft|prototype only|schnell|nur (?:ein )?(?:entwurf|skizze))\b/iu;
const looked = (db: CoreDatabase, id: string): boolean => eventMeta<{ look?: boolean }>(db, id, JOB_CONTINUED_EVENT)?.look === true;
/** A long piece of making that came to its own end is looked at once by fresh eyes (renderFreshLook). Once in a job, whatever that look finds. */
function lookDue(db: CoreDatabase, attemptId: string, chain: string[]): boolean {
  const job = chain.slice(chain.indexOf(jobStart(db, chain)));
  if (getAttempt(db, attemptId).status !== 'completed' || job.some((id) => looked(db, id))) return false;
  if (IN_A_HURRY.test(getRequest(db, getAttempt(db, attemptId).requestId).currentMessage ?? '')) return false;
  let calls = 0; const made = new Set<string>();
  for (const id of job) for (const e of listEntriesForAttempt(db, id)) {
    calls += 1; const file = (e.args as { filePath?: unknown } | undefined)?.filePath;
    if (e.status === 'succeeded' && /^(?:write_file|edit_file)$/.test(e.toolName) && typeof file === 'string') made.add(file.toLowerCase());
  }
  return calls >= LOOK_AFTER_CALLS && made.size >= LOOK_AFTER_FILES && [...made].filter((f) => MADE_FOR_USE.test(f)).length >= 2; // one helper script beside texts is no program
}

/** What ends a job whatever its last round brought. Asked at every round boundary, and again before a round that a restart delayed. */
function mayNotGoOn(db: CoreDatabase, attemptId: string, chain: string[], nowMs: number, ending?: RoundEnd): StopReason | null {
  // Only this job counts: when the person took an ended job up again, its old Stop and its old hours are over.
  const thisJob = chain.slice(chain.indexOf(jobStart(db, chain)));
  if (stoppedByPerson(db, thisJob)) return STOPPED;
  if (LocalAutonomySecurityKernel.getInstance(db).isSafeModeActive()) return { cause: 'stopped', reason: 'everything is stopped (Stop-all is on)' };
  const attempt = getAttempt(db, attemptId);
  const request = getRequest(db, attempt.requestId);
  const context = getAttemptContext(db, attemptId);
  // 'ollama' stands for every model on this PC (other local engines are named inside the model), except the ones Ollama itself
  // runs in its cloud (":cloud"). Anything else is a cloud run, whatever cloud permission it has.
  if (context.selectedProvider !== 'ollama' || /[:-]cloud$/i.test(context.selectedModel)) return { cause: 'cloud', reason: 'the job runs on a model that is not on this PC, and such a run is not continued without you' };
  if (footingOf(db, attemptId) !== footingOf(db, jobStart(db, chain))) return { cause: 'changed', reason: 'the model, the folder or the permission is no longer the one this job began with' };
  // Work this chat delegated runs under requests of its own: those are not the person's messages.
  if (request.conversationId && db.get(`SELECT 1 FROM requests q WHERE q.conversationId = ? AND q.id != ? AND q.createdAt > ? AND COALESCE(q.clientId, '') NOT LIKE 'core:%'
      AND NOT EXISTS (SELECT 1 FROM agent_handoffs h WHERE h.childRequestId = q.id) LIMIT 1`, [request.conversationId, request.id, request.createdAt])) {
    return { cause: 'new_message', reason: 'you wrote a new message in this chat' };
  }
  const started = getAttempt(db, chain[0]).createdAt;
  if (cardOf(db, chain, request.conversationId, ['pending'], started)) return { cause: 'card', reason: 'a step waits for your answer on its card' };
  // A card the person declined or left unanswered in this round is their decision: nothing goes on around it.
  const card = cardOf(db, [attemptId], request.conversationId, ['rejected', 'expired'], attempt.createdAt);
  if (card) return { cause: 'card', reason: card === 'rejected' ? 'you said no to a step on its card' : 'a step asked for your yes on its card and got no answer' };
  if (hasEvent(db, attemptId, 'permission_mode_blocked')) return { cause: 'permission', reason: 'the permission mode of this chat does not allow a step it needs' };
  if (!workspaceInFrozenAutoFolder(db, [attemptId], context.workspaceRoot ?? null, nowMs) && !cutInPlainWork(db, attemptId, chain, ending)) {
    // Where it never was in force, that is not the reason.
    return beganOnAuto(db, chain) ? { cause: 'permission_ended', reason: 'the Auto permission for this folder is no longer in force' }
      : { cause: 'needs_you', reason: 'the folder is not on Auto, and the last round brought nothing new or did something that is not taken further without you' };
  }
  const startedMs = Date.parse(getAttempt(db, thisJob[0]).createdAt);
  if (Number.isFinite(startedMs) && nowMs - startedMs >= JOB_MAX_MS) return { cause: 'time', reason: `it ran for ${Math.round(JOB_MAX_MS / 3_600_000)} hours, the limit for one job` };
  return null;
}

/**
 * Whether the job goes on after this round. Reads only. 'none' = this is not a job of this kind: everything stays as it was.
 * A first turn that may not go on (no Auto folder, a card open, a cloud model) is 'none', so it ends exactly as before.
 */
export function decideJob(db: CoreDatabase, attemptId: string, options: DecideOptions = {}): JobDecision {
  const nowMs = options.nowMs ?? Date.now();
  let attempt: AttemptRecord;
  try { attempt = getAttempt(db, attemptId); } catch { return { action: 'none' }; }
  if (attempt.kind !== 'baat_kar' && attempt.kind !== 'saath_kar') return { action: 'none' };
  // A delegated task or a mission step is sequenced by its own runner, which judges the child it started.
  if (attempt.parentAttemptId || db.get('SELECT 1 FROM agent_handoffs WHERE childRequestId = ? LIMIT 1', [attempt.requestId])) return { action: 'none' };
  // Only what the person asked for in a chat. A scheduled run, background work, a practice turn and a task relayed from the browser
  // have their own runner, which settles them by its own limits and would not know of a further round after a restart.
  if (/^core:|^panda-bridge$/.test(getRequest(db, attempt.requestId).clientId ?? '')) return { action: 'none' };
  if (successorOf(db, attemptId)) return { action: 'none' };

  const chain = jobChain(db, attemptId);
  const already = chain.some((id) => hasEvent(db, id, JOB_ROUND_EVENT)) || hasEvent(db, attemptId, JOB_ANNOUNCED_EVENT) || hasEvent(db, attemptId, JOB_WAITING_EVENT);
  const end: RoundEnd = options.ending ?? roundEndOf(db, attempt);
  if (end === 'running') return { action: 'none' };
  const away = end !== 'cancelled' && end !== 'interrupted' && (options.modelError !== undefined ? callFailedByOutage(options.modelError) : modelAway(db, attempt)) && (already || hadBegun(db, attemptId));
  // Only what can become a job is measured: an ordinary turn that ended pays for nothing.
  if (end === 'finished' && !away && chain.length < JOB_MAX_ROUNDS && lookDue(db, attemptId, chain) && !mayNotGoOn(db, attemptId, chain, nowMs, 'step_limit')) return { action: 'continue', round: chain.length + 1, progress: roundProgress(db, attemptId), look: true };
  if (end === 'finished' && !already && !away) return { action: 'none' };
  const progress = roundProgress(db, attemptId) || (ownedWorkRuns(db, chain) ? 1 : 0);
  const stop = (cause: string, reason: string): JobDecision => (already ? { action: 'end', cause, reason, progress } : { action: 'none' });

  if (end === 'finished' && !away) return stop('finished', `the work came to its own end in round ${chain.length}; its last reply stands above`);
  if (end === 'cancelled' || stoppedByPerson(db, chain.slice(chain.indexOf(jobStart(db, chain))))) return stop(STOPPED.cause, STOPPED.reason);
  if (end === 'failed' && already) {
    // "The person said no" is the reason, not the failure that followed from it.
    const blocked = mayNotGoOn(db, attemptId, chain, nowMs);
    if (blocked?.cause === 'card') return stop(blocked.cause, blocked.reason);
  }
  if (away) {
    const blockedNow = mayNotGoOn(db, attemptId, chain, nowMs);
    if (blockedNow) return stop(blockedNow.cause, blockedNow.reason);
    let tries = 1; for (let i = chain.length - 2; i >= 0 && modelAway(db, getAttempt(db, chain[i])); i -= 1) tries += 1;
    const minutes = MODEL_AWAY_MINUTES[tries - 1];
    if (minutes === undefined || chain.length >= JOB_MAX_ROUNDS) return already ? stop('model_away', `the local model did not answer, ${tries} times in a row over ${MODEL_AWAY_MINUTES.slice(0, tries - 1).reduce((a, b) => a + b, 0)} minutes. What is done stays done; say "continue" when the model runs again`) : { action: 'none' };
    const untilMs = Date.parse(attempt.completedAt ?? attempt.updatedAt) + minutes * 60_000;
    return nowMs < untilMs ? { action: 'wait', untilMs, tries } : { action: 'continue', round: chain.length + 1, progress };
  }
  if (end === 'failed') return stop('failed', `round ${chain.length} failed: ${String(attempt.failureReason ?? 'no reason recorded').replace(/\s+/g, ' ').slice(0, 240)}`);
  if (end === 'interrupted') {
    if (!options.afterRestart) return { action: 'none' }; // the shutdown wrote its own record; the tick decides after the start
    const cut = (id: string) => { try { return /^Interrupted:/.test(getAttempt(db, id).failureReason ?? ''); } catch { return false; } };
    const restarts = chain.filter(cut).length;
    // Restarts one after another that let nothing new through count against the small limit; those between which work got done against the large one.
    let idle = 0; for (let i = chain.length - 1; i >= 0; i -= 1) { if (roundProgress(db, chain[i]) > 0) break; if (cut(chain[i])) idle += 1; }
    if (idle > JOB_MAX_RESTARTS || restarts > JOB_MAX_RESTARTS_IN_ALL || (restarts > JOB_MAX_RESTARTS && cutOffEachTime(db, chain))) {
      const over = cutOffEachTime(db, chain);
      return stop('restarts', `Pandesh restarted ${restarts} times while this job ran, which is more than it is taken up again by itself${over ? `. Stuck: ${stuckWords(over.command, over.cuts)}; look at what it does, then say "continue"` : ''}`);
    }
    // The first turn of a job that never came to its own limit (live 2026-12-27: 27 of 62 pieces done, Core gone, and nothing went on
    // after the start). It is taken up when it had begun to work; one that had done nothing yet stays as it was, with Continue.
    if (!already && !hadBegun(db, attemptId)) return { action: 'none' };
  }

  const blocked = mayNotGoOn(db, attemptId, chain, nowMs, end);
  if (blocked) return stop(blocked.cause, blocked.reason);
  if (chain.length >= JOB_MAX_ROUNDS) return stop('rounds', `it used all ${JOB_MAX_ROUNDS} rounds a job may take`);
  // A round that a restart cut off had no chance to bring anything: it is not one "without progress" (JOB_MAX_RESTARTS bounds it).
  const wasCut = (id: string) => { try { const a = getAttempt(db, id); return /^Interrupted:/.test(a.failureReason ?? '') || modelAway(db, a); } catch { return false; } };
  if (progress === 0 && end !== 'interrupted') {
    // The round before this one: its own decision holds what it had added.
    let quiet = 1;
    for (let i = chain.length - 2; i >= 0 && quiet < JOB_NO_PROGRESS_ROUNDS; i -= 1) {
      if (wasCut(chain[i])) continue;
      const before = eventMeta<{ progress?: number }>(db, chain[i], JOB_CONTINUED_EVENT);
      if (!before || Number(before.progress ?? 1) > 0) break;
      quiet += 1;
    }
    const over = quiet >= JOB_NO_PROGRESS_ROUNDS ? stuckOver(db, attemptId) : null;
    if (over) return stop('command_stuck', `it is stuck over one command: ${quoted(over)} was cut off by a restart, and nobody knows whether it did its work, so it was not run again. Look at that, then say what to do or "continue"`);
    if (quiet >= JOB_NO_PROGRESS_ROUNDS) return stop('no_progress', `${JOB_NO_PROGRESS_ROUNDS} rounds in a row brought nothing new: no file changed, no check newly passed, no new action completed`);
  }
  return { action: 'continue', round: chain.length + 1, progress };
}

/**
 * The sentence the turn's own reply ends with when Core goes on by itself, in place of "say continue". Null = the reply
 * stays as it was. Asked by the engine while the turn is ending. What it told the person goes on record once, so that a
 * restart between this reply and the next round is noticed by the tick.
 */
export function goesOnNote(db: CoreDatabase, attemptId: string, guard: boolean): string | null {
  try {
    const decision = decideJob(db, attemptId, { ending: guard ? 'guard' : 'step_limit' });
    if (decision.action !== 'continue') return null;
    if (!hasEvent(db, attemptId, JOB_ANNOUNCED_EVENT)) recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: JOB_ANNOUNCED_EVENT, actor: ACTOR, metadata: { round: decision.round, maxRounds: JOB_MAX_ROUNDS } });
    return ` Pandesh goes on with it by itself in a fresh context (round ${decision.round} of at most ${JOB_MAX_ROUNDS}); nothing is needed from you. Press Stop to end it.`;
  } catch { return null; }
}

/** The last call of this turn failed because the model is gone: does the job wait for it and go on? Reads only; asked while the reply is written. */
export function waitsForModel(db: CoreDatabase, attemptId: string, error: string): boolean {
  try { return decideJob(db, attemptId, { ending: 'failed', modelError: error }).action === 'wait'; } catch { return false; }
}

/**
 * After a round ended: the next round, if the job goes on. Creates the successor attempt and the decision record in one
 * transaction; asked again for the same round it returns the same successor while that one has not started, and writes nothing.
 */
export function nextRound(db: CoreDatabase, attemptId: string, options: DecideOptions = {}): AttemptRecord | undefined {
  try {
    if (decided(db, attemptId)) {
      const next = successorOf(db, attemptId);
      if (!next) return undefined;
      const successor = getAttempt(db, next);
      return successor.status === 'created' ? successor : undefined;
    }
    const decision = decideJob(db, attemptId, options);
    if (decision.action !== 'continue') return undefined;
    const context = getAttemptContext(db, attemptId);
    const facts = collectHandover(db, attemptId);
    const inLook = !decision.look && jobChain(db, attemptId).some((id) => looked(db, id));
    const guidance = decision.look ? renderFreshLook(facts) : (inLook ? 'THE WORK ITSELF IS FINISHED. What was cut off is the fresh look at it: you are its strict customer, find what is wrong or invented, repair it with small changes and look again. Do not start anew.\n\n' : '') + renderHandover(facts, { purpose: 'round', round: decision.round, maxRounds: JOB_MAX_ROUNDS });
    const chain = jobChain(db, attemptId);
    return db.transaction(() => {
      const successor = rerouteAttempt(db, {
        predecessorAttemptId: attemptId, actor: ACTOR, provider: context.selectedProvider, model: context.selectedModel,
        fingerprint: 'job_round', reason: 'The job goes on by itself in a fresh context', rerouteIndex: chain.length,
        continuesUnfinishedTurn: true, guidance, sameSelection: true,
      });
      // Copied is not enough: the new round must stand on exactly what the one before it stood on, or it is not made.
      const conversationId = decision.look ? getRequest(db, successor.requestId).conversationId : null;
      if (conversationId) appendMessage(db, conversationId, { role: 'assistant', content: 'That is the finished work; you can use it already. Because it was a long one, I now go through it once more as if somebody else had made it, and repair what I find. Nothing is needed from you. Press Stop to leave it as it is.', actor: ACTOR });
      if (footingOf(db, successor.id) !== footingOf(db, attemptId)) throw new Error('the next round would not have the same model, folder and permission');
      const jobId = chain[0];
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: JOB_CONTINUED_EVENT, actor: ACTOR, metadata: { jobId, roundId: `${jobId}:r${decision.round}`, round: decision.round, successorAttemptId: successor.id, progress: decision.progress, ...(decision.look ? { look: true } : {}), handoverChars: guidance.length, handoverTokens: tokensOf(guidance) } });
      recordRuntimeEvent(db, { domain: 'attempt', entityId: successor.id, eventType: JOB_ROUND_EVENT, actor: ACTOR, metadata: { jobId, roundId: `${jobId}:r${decision.round}`, round: decision.round, maxRounds: JOB_MAX_ROUNDS, predecessorAttemptId: attemptId, model: context.selectedModel, provider: context.selectedProvider, filesOnDisk: facts.files.filter((f) => f.onDisk).length, checksPassed: facts.checksPassed.length, modelSteps: facts.modelSteps, toolCalls: facts.toolCalls } });
      return successor;
    });
  } catch (err) {
    console.warn(`[keep-going] ${attemptId}: no next round (${err instanceof Error ? err.message : String(err)})`);
    return undefined;
  }
}

/**
 * After a round ended and nothing took the job further: the job's one closing report, written into the chat together
 * with its `job_ended` record. Only for a job Core continued at least once; a round that already has a decision, or a
 * successor, is left alone. Null when there was nothing to close.
 * Asked after nextRound: a job that could go on and has no next round now is one whose round could not be made. It is closed
 * and says so; left open it would fall to the reroute (another model), or stop without a word after "nothing is needed from you".
 */
export function closeJob(db: CoreDatabase, attemptId: string, options: DecideOptions & { because?: StopReason } = {}): { reportMessageId: string | null } | null {
  try {
    if (decided(db, attemptId) || successorOf(db, attemptId)) return null;
    const asked = options.because ? { action: 'end' as const, ...options.because } : decideJob(db, attemptId, options);
    if (asked.action === 'wait') return waitForModel(db, attemptId, asked);
    const decision = asked.action === 'continue' ? { action: 'end' as const, ...NOT_MADE } : asked;
    if (decision.action !== 'end') return null;
    const attempt = getAttempt(db, attemptId);
    const request = getRequest(db, attempt.requestId);
    const facts = collectHandover(db, attemptId);
    let checked = '';
    if (decision.cause === 'finished') {
      try { const receipt = getTurnReceipt(db, attemptId); const state = receipt?.state; if (state) checked = provenByCheck(receipt) ? ' Pandesh checked the last part, and it holds.' : state === 'VERIFIED' ? ` In the last part not checked: ${receipt!.dimensions.correctness.notCompared}.` : state === 'FAILED' || state === 'PARTIAL' ? ' Not everything in the last part is right; see below.' : ' The last part is not checked by Pandesh.'; } catch { /* no receipt: nothing to add */ }
    }
    const ended = `${decision.reason.charAt(0).toUpperCase()}${decision.reason.slice(1)}.${checked}`;
    const report = renderJobReport(facts, ended, options.nowMs ?? Date.now());
    const chain = jobChain(db, attemptId);
    // An ordinary request that a restart cut off has its answer: a report under it says nothing new.
    // Nothing but the fresh look came after the answer: its own answer says it all.
    const onlyLooked = chain.length > 1 && !options.because && decision.cause === 'finished' && chain.slice(0, -1).every((id) => looked(db, id));
    const answered = onlyLooked || !/^Interrupted:/.test(attempt.failureReason ?? '') && !options.because && !workspaceInFrozenAutoFolder(db, chain, getAttemptContext(db, attemptId).workspaceRoot ?? null, options.nowMs ?? Date.now())
      && !chain.some((id) => hasEvent(db, id, JOB_ANNOUNCED_EVENT) || hasEvent(db, id, JOB_WAITING_EVENT)) && chain.slice(0, -1).every((id) => looked(db, id) || /^Interrupted:/.test(getAttempt(db, id).failureReason ?? ''));
    return db.transaction(() => {
      const messageId = request.conversationId && !answered ? appendMessage(db, request.conversationId, { role: 'assistant', content: report, actor: ACTOR }).id : null;
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: JOB_ENDED_EVENT, actor: ACTOR, metadata: { jobId: chain[0], cause: decision.cause, rounds: chain.length, modelSteps: facts.modelSteps, toolCalls: facts.toolCalls, filesOnDisk: facts.files.filter((f) => f.onDisk).length, reportMessageId: messageId, reportChars: report.length } });
      return { reportMessageId: messageId };
    });
  } catch (err) {
    console.warn(`[keep-going] ${attemptId}: closing report not written (${err instanceof Error ? err.message : String(err)})`);
    return null;
  }
}

/** Said once when the model goes away, and recorded once for each try. Asked again, it writes nothing. */
function waitForModel(db: CoreDatabase, attemptId: string, w: { untilMs: number; tries: number }): { reportMessageId: string | null } {
  if (hasEvent(db, attemptId, JOB_WAITING_EVENT)) return { reportMessageId: null };
  const request = getRequest(db, getAttempt(db, attemptId).requestId);
  return db.transaction(() => {
    const said = w.tries === 1 && request.conversationId ? appendMessage(db, request.conversationId, { role: 'assistant', content: `**The local model is not answering.** What is done stays done. Pandesh tries again by itself in a minute, then after longer pauses, for about an hour and a half; nothing is needed from you. A new message here ends the waiting.`, actor: ACTOR }).id : null;
    recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: JOB_WAITING_EVENT, actor: ACTOR, metadata: { untilMs: w.untilMs, tries: w.tries } });
    return { reportMessageId: said };
  });
}

/** After its time a wait is over, also when nothing came of it. */
export function endWaiting(db: CoreDatabase, attemptId: string): void {
  if (!decided(db, attemptId) && !successorOf(db, attemptId)) recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: JOB_ENDED_EVENT, actor: ACTOR, metadata: { cause: 'wait_over' } });
}

/** Jobs that wait for the model, with the time of their next try. Reads only; bounded like roundsLeftBehind. */
export function jobsWaiting(db: CoreDatabase, nowMs = Date.now()): Array<{ attemptId: string; untilMs: number }> {
  return db.all<{ entityId: string; metadata: string }>("SELECT entityId, metadata FROM runtime_events WHERE domain = 'attempt' AND eventType = ? AND createdAt >= ? ORDER BY sequence DESC LIMIT 50", [JOB_WAITING_EVENT, new Date(nowMs - JOB_MAX_MS).toISOString()])
    .filter((r) => !decided(db, r.entityId) && !successorOf(db, r.entityId)).map((r) => ({ attemptId: r.entityId, untilMs: Number((JSON.parse(r.metadata) as { untilMs?: number }).untilMs ?? 0) }));
}

/**
 * A round that was made and never started (Core stopped in between) is asked again before it starts: hours may have passed.
 * When the job may not go on, the round is closed as never run, with the report, in one transaction. True = do not start it.
 */
export function refuseLateStart(db: CoreDatabase, attemptId: string, nowMs = Date.now()): boolean {
  const blocked = mayNotGoOn(db, attemptId, jobChain(db, attemptId), nowMs);
  if (!blocked) return false;
  db.transaction(() => {
    failAttempt(db, attemptId, { failureReason: `Not started: ${blocked.reason}.`, actor: ACTOR });
    closeJob(db, attemptId, { nowMs, because: blocked });
  });
  return true;
}

/**
 * Rounds a restart left behind: a round Core had started as part of a job, or whose reply said that the job goes on, and
 * that has no decision of its own yet; and a first turn that was cut off in the middle of its work, when it may go on
 * (decideJob: in the person's Auto folder, or anywhere when it was cut off in plain work; not after a newer message, and within the hours of one job).
 * Bounded (a time window and a row limit); reads only. The caller starts a round that never started and asks
 * nextRound / closeJob for one that has ended.
 */
export function roundsLeftBehind(db: CoreDatabase, nowMs = Date.now()): Array<{ attemptId: string; state: 'not_started' | 'ended' }> {
  const since = new Date(nowMs - TICK_WINDOW_MS).toISOString();
  const rows = db.all<{ entityId: string }>("SELECT DISTINCT entityId FROM runtime_events WHERE domain = 'attempt' AND eventType IN (?, ?, ?) AND createdAt >= ? ORDER BY sequence DESC LIMIT 200", [JOB_ROUND_EVENT, JOB_ANNOUNCED_EVENT, JOB_WAITING_EVENT, since]);
  const out: Array<{ attemptId: string; state: 'not_started' | 'ended' }> = [];
  for (const row of rows) {
    let attempt: AttemptRecord;
    try { attempt = getAttempt(db, row.entityId); } catch { continue; }
    if (decided(db, attempt.id) || successorOf(db, attempt.id)) continue;
    if (attempt.status === 'created') out.push({ attemptId: attempt.id, state: 'not_started' });
    else if (attempt.status === 'completed' || attempt.status === 'failed' || attempt.status === 'cancelled') out.push({ attemptId: attempt.id, state: 'ended' });
    // anything else is running or waiting for the person: it is alive, or the start-up settlement has not seen it yet
  }
  const cut = db.all<{ id: string }>("SELECT id FROM attempts WHERE status = 'failed' AND failureReason LIKE 'Interrupted:%' AND createdAt >= ? ORDER BY createdAt DESC LIMIT 50", [new Date(nowMs - JOB_MAX_MS).toISOString()]);
  for (const { id } of cut) {
    if (out.some((o) => o.attemptId === id) || decided(db, id)) continue;
    if (decideJob(db, id, { nowMs, afterRestart: true }).action === 'continue') out.push({ attemptId: id, state: 'ended' });
  }
  return out;
}

/** True when the prompt of this attempt carries Core's handover (the executor puts it in front of the request). */
export function isJobRound(db: CoreDatabase, attemptId: string): boolean {
  return hasEvent(db, attemptId, JOB_ROUND_EVENT);
}

/** How often one command is repeated after a restart cut it off. */
export const CUT_OFF_REPEATS = 2;
const quoted = (command: string) => `"${command.length > 160 ? `${command.slice(0, 159)}…` : command}"`;
const stuckWords = (command: string, cuts: number) => `the command ${quoted(command)} was cut off ${cuts} times before it ended`;
/** What to do about a command that may have happened: the model has to be told, or it asks for the same again until the job ends. */
const cutOffReason = (command: string) => `NOT DONE: an earlier round started exactly this command and was cut off, so it may or may not have happened. It is not run again in these words. Do this instead: 1) look at what ${quoted(command)} should have left behind (list_directory, read_file). 2) If it is there, go on with the next step. 3) If it is not, or only a part, run a new command that does only what is missing. 4) If you cannot tell and it may have sent, paid or deleted something, leave it and say so in your answer.`;

/** The command this round was refused because of a cut-off run, if any: the reason a job names when it ends over it. */
function stuckOver(db: CoreDatabase, attemptId: string): string | null {
  const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'replay_prevented' AND json_extract(metadata, '$.kind') IN ('unknown','stuck') AND json_extract(metadata, '$.command') IS NOT NULL ORDER BY sequence DESC LIMIT 1", [attemptId]);
  try { return row ? String((JSON.parse(row.metadata) as { command?: unknown }).command ?? '') || null : null; } catch { return null; }
}
/** The command that was running each time the job was cut off, when it was the same one more than once. */
function cutOffEachTime(db: CoreDatabase, chain: string[]): { command: string; cuts: number } | null {
  const counts = new Map<string, number>();
  for (const r of db.all<{ argsSummary: string }>(`SELECT argsSummary FROM tool_invocations WHERE attemptId IN (${chain.map(() => '?').join(',')}) AND toolName IN ('run_checks','run_command') AND status IN ('pending','running','outcome_unknown')`, chain)) {
    try { const c = String((JSON.parse(r.argsSummary) as { command?: unknown }).command ?? '').replace(/\s+/g, ' ').trim(); if (c) counts.set(c, (counts.get(c) ?? 0) + 1); } catch { /* too long to be kept */ }
  }
  const [command, cuts] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  return cuts > 1 ? { command, cuts } : null;
}

/** Files a program reads to do its work. Texts and documents are left out: those are what a job makes, and writing one is no reason to send or install again. */
const COMMAND_INPUT = /\.(?:[cm]?[jt]sx?|py|ps1|psm1|bat|cmd|sh|rb|php|go|rs|java|kt|cs|c|h|cc|cpp|hpp|vue|svelte|html?|css|scss|sql|json|jsonc|ya?ml|toml|ini|cfg|xml|csv|tsv|xlsx|gradle|csproj)$/i;

/**
 * A command line (run_checks is chat's terminal, for every kind of command) that an earlier round of the job already ran and
 * this round, which does not remember it, wants to run again. Null = it may run: outside a job, never run before, only ever
 * failed, a check or a read, run in this round already, last run in another folder, or something it may depend on was written since:
 * a file it names, or any code, settings or data file (`python main.py` after a change to the helper.py it imports).
 * Otherwise the reason it does not: it finished ('done'), or it started and its end is not on record ('unknown'). One that Windows holds inside
 * the folder and that has no way to the network may run again after an interruption ('again'), CUT_OFF_REPEATS times at most ('stuck').
 */
export function repeatedCommandRefusal(db: CoreDatabase, attemptId: string, args: Record<string, unknown>): { kind: 'done' | 'unknown' | 'stuck' | 'again'; reason: string } | null {
  const root = getAttemptContext(db, attemptId).workspaceRoot ?? null;
  const line = (v: unknown) => String((v as { command?: unknown } | null)?.command ?? '').replace(/\s+/g, ' ').trim();
  // `npm install` in a second folder is another command.
  const where = (v: unknown) => { const at = (v as { workspacePath?: unknown } | null)?.workspacePath; return path.resolve(root ?? '.', at ? String(at) : '.').toLowerCase(); };
  const command = line(args);
  if (!command || isCheckOrReadCommand(command) || !isJobRound(db, attemptId)) return null;
  const chain = jobChain(db, attemptId);
  const runs = db.all<{ id: string; attemptId: string; argsSummary: string; status: string; startedAt: string; endedAt: string | null; result: string | null }>(
    `SELECT ti.id, ti.attemptId, ti.argsSummary, ti.status, ti.startedAt, ti.endedAt, tj.resultText AS result FROM tool_invocations ti LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id
      WHERE ti.attemptId IN (${chain.map(() => '?').join(',')}) AND ti.toolName IN ('run_checks','run_command') AND ti.status IN ('succeeded','pending','running','outcome_unknown') ORDER BY ti.startedAt DESC`, chain)
    .filter((r) => { try { const ran = JSON.parse(r.argsSummary); return line(ran) === command && where(ran) === where(args); } catch { return false; } })
    .filter((r) => !(r.attemptId === attemptId && r.status !== 'succeeded') && !REFUSED_PATTERN.test(String(r.result ?? '').split('\n')[0]) && !/^(?:ALREADY DONE|NOT DONE|Not run|SERVER RUNNING)\b/.test(String(r.result ?? ''))); // a server of an earlier round may be gone by now
  const open = runs.filter((r) => r.status !== 'succeeded' && !repeatAllowed(db, r.id));
  if (open.length) {
    // Held inside the folder and off the network, a second run touches nothing outside: it may run again, but not for ever.
    const cwd = where(args);
    const harmless = heldAndLocal(db, { attemptId, interruptedIn: open.map((r) => r.attemptId), command, cwd, root });
    const doneAt = runs.find((r) => r.status === 'succeeded')?.startedAt ?? '';
    const cuts = harmless ? open.filter((r) => r.startedAt > doneAt).length : open.length; // cut off once and then finished: settled
    if (!harmless) return { kind: 'unknown', reason: cutOffReason(command) };
    if (cuts > CUT_OFF_REPEATS) return { kind: 'stuck', reason: `NOT DONE: ${stuckWords(command, cuts)}, so it is not started again. Do not send it once more. Do what else can be done; if nothing can, say in your answer that this command is stuck and what is missing because of it.` };
    if (cuts) return { kind: 'again', reason: `cut off ${cuts} time(s) before; held inside the folder and off the network, so it runs again` };
  }
  const last = runs.find((r) => r.status === 'succeeded');
  if (!last || last.attemptId === attemptId) return null;
  const since = last.endedAt ?? last.startedAt;
  const named = new Set(command.toLowerCase().split(/[\s"'=;|&<>()]+/).filter(Boolean).map((w) => w.split(/[\\/]/).pop()!));
  const changed = chain.flatMap((id) => listEntriesForAttempt(db, id)).some((e) => e.status === 'succeeded' && e.endedAt > since && isConsequentialTool(e.toolName)
    && e.refs.some((r) => (r.role === 'created' || r.role === 'modified') && (named.has(r.id.toLowerCase().split(/[\\/]/).pop()!) || COMMAND_INPUT.test(r.id))));
  if (changed) return null;
  // The person corrected a letter while the job stood still: the script that adds the letters up has something new to read.
  if (changedInputs(db, chain, { root, folder: root ? snapshotFiles(root).keys() : [] }).length) return null;
  return { kind: 'done', reason: `ALREADY DONE: an earlier round of this job ran exactly this command (finished ${since}) and nothing it depends on has changed since, so it was NOT run again. Go on with what is still missing.` };
}

const ASKS_TO_GO_ON = new RegExp(
  '^\\s*(?:(?:please|ok(?:ay)?|yes|and|now|just|then|bitte|ja)[,.!\\s]+)*'
  + '(?:continue|go on|keep going|carry on|proceed|resume|go ahead|finish|weiter(?:machen)?|mache? weiter|fortsetzen|fahre? fort)'
  // Only words that point back at the same work may follow: "resume for a nurse" or "continue the story with a dragon" is a new request.
  + '(?:[,.!\\s]+(?:please|now|then|thanks?|thank you|bitte|damit|from (?:here|there)|(?:from )?where (?:you|it|we) (?:left off|stopped)|(?:with )?(?:it|this|that|the (?:rest|job|task|work)|what(?: i|\'s| is) (?:asked|left|missing))|until (?:it is|it\'s|you are|you\'re)? ?(?:done|finished)))*[\\s.!]*$', 'i');

/** Whether a message only asks to go on with what was being done ("continue", "go on please", "weiter"). */
export const asksToGoOn = (message: string): boolean => ASKS_TO_GO_ON.test(String(message ?? '').trim());

export interface CarriedWork { text: string; chars: number; tokens: number }

/**
 * "continue" after a job of this chat that stopped unfinished: the handover from Core's records. Null for every other
 * message, for a round Core itself started (its prompt has the handover), and when the job before ran no tool. Reads only.
 */
export function carriedWork(db: CoreDatabase, input: { attemptId: string; conversationId: string | null | undefined; message: string }): CarriedWork | null {
  if (!input.conversationId || !asksToGoOn(input.message)) return null;
  try {
    const attempt = getAttempt(db, input.attemptId);
    if (attempt.predecessorAttemptId && inJob(db, input.attemptId)) return null;
    const request = getRequest(db, attempt.requestId);
    const earlier = db.get<{ id: string }>(
      `SELECT a.id AS id FROM attempts a JOIN requests q ON q.id = a.requestId
        WHERE q.conversationId = ? AND q.id != ? AND q.createdAt <= ? AND a.kind IN ('baat_kar','saath_kar')
        ORDER BY q.createdAt DESC, a.createdAt DESC, a.rowid DESC LIMIT 1`,
      [input.conversationId, request.id, request.createdAt],
    );
    if (!earlier) return null;
    const last = getAttempt(db, earlier.id);
    const end = roundEndOf(db, last);
    if (end === 'running' || (end === 'finished' && !hasEvent(db, last.id, 'turn_unfinished'))) return null;
    const facts = collectHandover(db, last.id);
    if (!facts.toolCalls) return null;
    const text = renderHandover(facts, { purpose: 'continue' });
    return { text, chars: text.length, tokens: tokensOf(text) };
  } catch { return null; }
}
