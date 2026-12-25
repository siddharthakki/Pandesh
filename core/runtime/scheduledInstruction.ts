/**
 * Runs scheduled instructions from their durable record (`core/domain/scheduledRuns.ts`): starts what is due, gives a run
 * back when its model was not there or a restart cut it off, and ends it with its result and, when needed, one notice.
 *
 * There is no timer per run. Every tick reads the record, so a restart continues where the last process stopped and a tick
 * with nothing to do writes nothing. The end of a run and its notice are one transaction.
 */
import * as fs from 'node:fs';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { enqueueNotification, type NotificationKind } from '../domain/notificationOutbox';
import { SCHEDULER_CLIENT_ID } from '../domain/processTerminationPolicy';
import { deriveResultStatus, INTERRUPTED_PREFIX } from '../domain/resultStatus';
import { verifyGrantRun, verifyRoutineSemantics } from '../domain/routineWriteGrants';
import { latestRuntimeSequence, listRuntimeEventsAfter, recordRuntimeEvent } from '../domain/runtimeEvents';
import { dropRun, endRun, holdRun, lastAttemptOf, markSubmitted, runKey, runningRuns, stoppedByPerson, waitingRuns, type ScheduledRun } from '../domain/scheduledRuns';
import { catchUpWindowMs, getScheduledTask, recordScheduledRun, type ScheduledTaskRecord } from '../domain/scheduledTasks';
import { submitRequest } from '../domain/submission';
import { modelSelectionFor } from '../api/modelSelectionRoutes';
import type { EventBroadcaster } from '../ws/broadcaster';
import type { RuntimeExecutor } from './executor';
import { isMutatingToolName } from '../domain/mutationPolicy';
import { isBookkeepingTool } from './bookkeepingTools';
import { inShort } from './noticeText';
import type { ConnectorId } from '../shared/wireTypes';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import { look, LOOK_FAILURES_TOLD, saveTriggerState, triggerState, type Happened, type Trigger, type TriggerState } from './scheduleTriggers';
import { saysNothingNew, scheduledRunMessage } from './scheduledRequest';

const ACTOR = SCHEDULER_CLIENT_ID;
/** A scheduled run whose model was not up, was busy or never answered waits this long and tries again, at most this often. */
export const MODEL_WAIT_MS = 10 * 60_000;
export const MODEL_WAIT_TRIES = 2;
/** After a restart the desktop and the model server come up first. */
const RESTART_WAIT_MS = 60_000;

/** The run failed before it began because the local model could not be used (the reasons Core itself writes). */
export function modelWasUnavailable(reason: string | null): boolean {
  return /timed out loading|ECONNREFUSED|local engine .* is not answering|local model \([^)]*\) stopped responding before a reply|Lost the connection to the local model server/i.test(reason ?? '');
}

/**
 * Build 326: a task that names no model of its own runs on the model the person has selected NOW (Core's model selection
 * service: conversation > default), not on the value fixed when Core started. The runs stay on provider 'ollama',
 * as the interactive submit does: a local engine model is carried in the ref itself (`llama-swap#...`). A cloud ref
 * (`provider::model`) is never taken from here, because a cloud turn needs the consent path a schedule cannot give.
 * Auto or nothing stored, or any failure, returns undefined and the caller keeps today's behaviour.
 */
export function currentSelectedModel(db: CoreDatabase, broadcaster: EventBroadcaster, dataDir: string | undefined, conversationId: string): string | undefined {
  try {
    const ref = modelSelectionFor(db, { broadcaster, dataDir: dataDir ?? null }).effectiveRef({ conversationId });
    return ref && !ref.includes('::') ? ref : undefined;
  } catch { return undefined; }
}

/** The tools scheduled runs really use to look something up (counted over three weeks of use, 2026-12-22). A name that is not here counts as an effect. */
const LOOKS_ONLY = /^(?:get|list|read|search|find)_|^(?:system|port)_list_|^(?:web_research|gmail_search|calendar_list_events|system_hardware_telemetry|activity_report|personal_overview)$/;
/** True when every tool the attempt called looks something up or keeps Pandesh's own records, so doing the run again repeats no effect. Every attempt of the request counts. */
export function changedNothing(db: CoreDatabase, attemptId: string): boolean {
  return db.all<{ toolName: string }>('SELECT DISTINCT toolName FROM tool_invocations WHERE attemptId IN (SELECT id FROM attempts WHERE requestId = (SELECT requestId FROM attempts WHERE id = ?))', [attemptId])
    .every(({ toolName }) => isBookkeepingTool(toolName) || (LOOKS_ONLY.test(toolName) && !isMutatingToolName(toolName)));
}

const log = (text: string): void => console.log(`[karkedikha-core ${new Date().toISOString()}] ${text}`);
const inTime = (ms: number): string => new Date(Date.now() + ms).toISOString();
const text = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200);
type Scope = { /** Told only when there is something new. */ onlyNews?: boolean; /** It waits for something: Core looks, and the model runs only when it is there. */ trigger?: Trigger; workspaceRoot?: string; workspaceAccess?: 'read' | 'read_write'; internet?: 'off' } | null;
const folderOf = (task: ScheduledTaskRecord): string | null => {
  const root = (task.scope as Scope)?.workspaceRoot;
  return root && typeof root === 'string' ? root : null;
};

export class ScheduledInstructionRunner {
  /** Attempts this process is executing; an open run whose attempt is not here was left by an earlier process. */
  private readonly active = new Set<string>();
  private closed = false;
  /** Runs whose look is under way. */
  private readonly looking = new Set<string>();

  constructor(private readonly db: CoreDatabase, private readonly broadcaster: EventBroadcaster, private readonly executor: RuntimeExecutor, private readonly dataDir?: string, private readonly adapters: Map<ConnectorId, ConnectorAdapter> = new Map()) {}

  close(): void { this.closed = true; }

  tick(now = new Date()): void {
    for (const run of runningRuns(this.db)) {
      if (!run.state.attemptId || this.active.has(run.state.attemptId)) continue;
      this.guarded(run, () => this.adopt(run));
    }
    for (const run of waitingRuns(this.db)) if (Date.parse(run.state.notBefore) <= now.getTime()) this.guarded(run, () => this.begin(run, now));
  }

  /** A job that waits for something begins with a look; every other one begins. */
  private begin(run: ScheduledRun, now: Date): void {
    const task = getScheduledTask(this.db, run.taskId); const trigger = (task.scope as Scope)?.trigger;
    if (!trigger || run.state.attemptId || stoppedByPerson(this.db, task)) return this.start(run, now);
    if (this.looking.has(run.id)) return;
    this.looking.add(run.id);
    const before = triggerState(this.db, task.id);
    void look(trigger, before, { db: this.db, adapters: this.adapters, cwd: this.dataDir ?? process.cwd(), timezone: task.timezone, since: Date.parse(task.createdAt) })
      .catch((err): { ok: false; reason: string } => ({ ok: false, reason: text(err) }))
      .then((r) => {
        if (this.closed) return; // the run is still on record; the next start looks again
        this.guarded(run, () => {
          if (r.ok && r.happened.length) return this.start(run, new Date(), { happened: r.happened, state: r.state });
          this.db.transaction(() => {
            dropRun(this.db, run);
            if (r.ok) { if (!before || before.failures || r.state.seen.length !== before.seen.length || JSON.stringify(r.state.events) !== JSON.stringify(before.events)) saveTriggerState(this.db, task.id, r.state); return; }
            const failures = Math.min((before?.failures ?? 0) + 1, LOOK_FAILURES_TOLD);
            if (failures !== before?.failures) saveTriggerState(this.db, task.id, { ...(before ?? { seen: [] }), failures });
            if (failures === LOOK_FAILURES_TOLD) enqueueNotification(this.db, { kind: 'task_failed', sourceId: `sched-look:${task.id}:${new Date().toISOString().slice(0, 10)}`, title: `"${task.title}" cannot look`, body: `It waits for something but could not look for it: ${r.reason}. It keeps trying.` });
          });
        });
      })
      .finally(() => this.looking.delete(run.id));
  }

  private guarded(run: ScheduledRun, step: () => void): void {
    const before = latestRuntimeSequence(this.db);
    try { step(); } catch (err) {
      console.error(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${run.taskId} run ${run.id}:`, text(err));
    } finally {
      for (const event of listRuntimeEventsAfter(this.db, before, 200)) this.broadcaster.publishRuntime(event);
    }
  }

  /** The end of a run together with what the person is told about it, once. */
  private end(run: ScheduledRun, status: 'succeeded' | 'failed' | 'skipped', summary: string, notice?: { kind?: NotificationKind; sourceId: string; title: string; body: string }): void {
    this.db.transaction(() => {
      if (endRun(this.db, run.id, status, summary) && notice) enqueueNotification(this.db, { kind: notice.kind ?? 'task_failed', sourceId: notice.sourceId, title: notice.title, body: notice.body });
    });
  }

  private start(run: ScheduledRun, now: Date, found?: { happened: Happened[]; state: TriggerState }): void {
    const { db } = this;
    const task = getScheduledTask(db, run.taskId);
    const { dueAt, attemptId: last, why } = run.state;
    if (stoppedByPerson(db, task)) return this.end(run, 'skipped', 'Switched off by the person before it ran.');
    // The same bound a missed run has: a briefing of this morning is not given tonight.
    if (now.getTime() - Date.parse(dueAt) > catchUpWindowMs(task)) {
      return this.end(run, 'failed', `Not run: ${why ?? 'it could not start in time'}, and then it was too late.`, {
        sourceId: last ? `sched-run:${last}` : `sched-submit:${task.id}:${dueAt}`, title: `Routine "${task.title}" did not run`,
        body: `Its run due at ${dueAt} did not happen (${why ?? 'it could not start in time'}), and it is too late for it now.` });
    }
    // M3: the folder and access the routine was created with (frozen by schedule_task). A routine whose folder is gone does
    // not run blind: the owner is told.
    const workspaceRoot = folderOf(task);
    if (workspaceRoot && !fs.existsSync(workspaceRoot)) {
      console.error(`[karkedikha-core ${now.toISOString()}] scheduled task ${task.id} not run: its folder ${workspaceRoot} is gone`);
      return this.end(run, 'failed', 'Not run: its folder no longer exists.', { sourceId: `sched-missing:${task.id}:${now.toISOString().slice(0, 10)}`, title: `Routine "${task.title}" did not run`, body: `Its folder ${workspaceRoot} no longer exists, so it was not run. Nothing was changed.` });
    }
    let submitted: ScheduledRun | null;
    try {
      // The attempt and the record that it exists are one transaction: a crash leaves both or neither.
      submitted = db.transaction(() => {
        const conversationId = task.conversationId ?? createConversation(db, { mode: 'saath_kar', title: task.title, actor: ACTOR }).id;
        const model = task.model ?? currentSelectedModel(db, this.broadcaster, this.dataDir, conversationId) ?? this.executor.contextDefaults().selectedModel;
        const key = runKey(run);
        const { attempt } = submitRequest(db, {
          clientId: ACTOR,
          currentMessage: scheduledRunMessage({ instruction: task.instruction, title: workspaceRoot ? null : task.title, late: run.state.late, retry: run.state.emptyRetry, onlyNews: (task.scope as Scope)?.onlyNews === true, happened: found?.happened.map((h) => h.text) }),
          requestedMode: 'saath_kar',
          conversationId,
          requestedProvider: 'ollama',
          requestedModel: model,
          selectedProvider: 'ollama',
          selectedModel: model,
          workspaceRoot,
          effectiveAllowedTools: [],
          toolPermissionPolicy: { ...((task.scope as Scope)?.internet === 'off' ? { internet: 'off' } : {}), ...(workspaceRoot ? { profile: 'local-core-question', worker: 'local-core', workspaceAccess: (task.scope as Scope)?.workspaceAccess === 'read_write' ? 'read_write' : 'read' } : {}) },
          capability: { hasWorkspace: Boolean(workspaceRoot), gitCapable: false },
          correlationId: key,
          idempotencyKey: key,
        });
        recordScheduledRun(db, task.id, { attemptId: attempt.id, conversationId });
        // Seen from the moment a run acts on it, in the same transaction.
        if (found) saveTriggerState(db, task.id, found.state);
        const next = markSubmitted(db, run, attempt.id);
        if (!next) throw new Error('another scheduler already took this run');
        return next;
      });
    } catch (err) {
      // Build 326: the schedule was already advanced at claim time, so this occurrence will not come back. The owner is told once.
      const reason = text(err);
      console.error(`[karkedikha-core ${now.toISOString()}] scheduled task ${task.id} failed to submit:`, reason);
      return this.end(run, 'failed', `Could not be started: ${reason}`, { sourceId: `sched-submit:${task.id}:${dueAt}`, title: `Routine "${task.title}" did not run`, body: `Its run due at ${dueAt} could not be started (${reason}), so nothing was done for that run.` });
    }
    log(`scheduled task ${task.id} fired attempt=${submitted.state.attemptId} (try ${submitted.state.tries})`);
    this.execute(submitted, workspaceRoot);
  }

  private execute(run: ScheduledRun, workspaceRoot: string | null): void {
    const attemptId = run.state.attemptId!;
    this.active.add(attemptId);
    void this.executor.execute(attemptId, workspaceRoot ? { workingDirectory: workspaceRoot } : undefined)
      .catch(() => { /* terminal failure is durably recorded */ })
      .finally(() => {
        // While Core closes nothing more is decided here: the next start finds the run open and settles it.
        if (!this.closed) this.guarded(run, () => this.settle(run));
        this.active.delete(attemptId);
      });
  }

  /** An open run of an earlier process: started if its attempt never began, settled if it ended, left alone while it waits for the person. */
  private adopt(run: ScheduledRun): void {
    const status = this.db.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [lastAttemptOf(this.db, run.state.attemptId!)])?.status;
    if (status === 'created' && lastAttemptOf(this.db, run.state.attemptId!) === run.state.attemptId) return this.execute(run, folderOf(getScheduledTask(this.db, run.taskId)));
    if (!status || ['completed', 'failed', 'cancelled'].includes(status)) this.settle(run);
  }

  /** The last thing said in the conversation of this run since it began, in short; '' when it said nothing. */
  private answerOf(attemptId: string): string {
    const said = this.db.get<{ content: string }>(`SELECT m.content FROM conversation_messages m JOIN requests r ON r.conversationId = m.conversationId JOIN attempts a ON a.requestId = r.id
      WHERE a.id = ? AND m.role = 'assistant' AND m.createdAt >= a.createdAt ORDER BY m.seq DESC LIMIT 1`, [attemptId]);
    return said ? inShort(said.content) : '';
  }

  private settle(run: ScheduledRun): void {
    const { db } = this;
    // Judged by the attempt that ended it: a run whose first model failed and whose second one did the work is done.
    const attemptId = lastAttemptOf(db, run.state.attemptId!);
    const task = getScheduledTask(db, run.taskId);
    const workspaceRoot = folderOf(task);
    try {
      // A run that wrote under a standing permission is checked against the disk, not against what the model said.
      const audit = verifyGrantRun(db, attemptId);
      if (audit.uses > 0) {
        // Read-back proves the file holds what was written; the semantic check proves what was written is right.
        const semantic = verifyRoutineSemantics(db, attemptId, task.instruction, workspaceRoot);
        const problems = [...audit.problems, ...semantic.problems];
        recordRuntimeEvent(db, { domain: 'authorization', entityId: attemptId, eventType: problems.length ? 'routine_run_verification_failed' : 'routine_run_verified', actor: ACTOR, metadata: { taskId: task.id, writes: audit.uses, matched: audit.matched, semanticChecked: semantic.checked, problems: problems.slice(0, 5) } });
        if (problems.length) enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-verify:${attemptId}`, title: `Routine "${task.title}": the result is not correct`, body: problems.join('; ') });
      }
    } catch { /* the audit record is best effort; the grant-use rows stay */ }

    const row = db.get<{ status: string; failureReason: string | null; tools: number }>(
      `SELECT status, failureReason, (SELECT COUNT(*) FROM tool_invocations t JOIN attempts x ON x.id = t.attemptId WHERE x.requestId = a.requestId) AS tools FROM attempts a WHERE id = ?`, [attemptId]);
    if (!row) return this.end(run, 'failed', 'Its task is no longer on record.');
    // A run that answered without calling a single tool did nothing (day 5 of the grant evaluation: a routine ended
    // "completed" with no write). Nothing ran, so repeating it once is safe; a second empty run is reported.
    if (row.status === 'completed' && row.tools === 0 && workspaceRoot) {
      if (run.state.emptyRetry) {
        return this.end(run, 'failed', 'Answered without using any tool, twice.', { sourceId: `sched-run:${attemptId}`, title: `Routine "${task.title}" did not do its work`, body: 'The run answered without using any tool, twice, so nothing was done. Open the conversation for details.' });
      }
      log(`scheduled task ${task.id} attempt ${attemptId} called no tool; running it once more`);
      const again = holdRun(db, run, { notBefore: new Date().toISOString(), why: 'the first answer used no tool', emptyRetry: true });
      if (again) this.start(again, new Date());
      return;
    }
    // Nothing had happened yet, so the same run is given back and tried again later, at most twice: the model was not up or was
    // busy (half of the failed 07:00 briefings, 2026-12-22), or Pandesh was restarted while the run was only looking things up.
    if (row.status === 'failed' && run.state.waits < MODEL_WAIT_TRIES) {
      const noModel = row.tools === 0 && modelWasUnavailable(row.failureReason);
      const cutOff = !noModel && (row.failureReason ?? '').startsWith(INTERRUPTED_PREFIX) && changedNothing(db, attemptId);
      if (noModel || cutOff) {
        const waits = run.state.waits + 1;
        log(`scheduled task ${task.id} attempt ${attemptId}: ${noModel ? 'the model was not available' : 'a restart cut it off before it changed anything'}; trying again (${waits}/${MODEL_WAIT_TRIES})`);
        holdRun(db, run, { notBefore: inTime(noModel ? MODEL_WAIT_MS : RESTART_WAIT_MS), why: noModel ? 'the model was not available' : 'Pandesh was restarted during it', waits });
        return;
      }
    }
    // A scheduled run that did not finish its work must reach the owner: a notification, not a silent record.
    const outcome = deriveResultStatus(db, attemptId);
    if (outcome.status === 'running') return;
    if (outcome.status === 'completed') {
      // What it found is what the person set it up for: told as well, not only when something went wrong.
      const answer = this.answerOf(attemptId);
      if (saysNothingNew(answer)) return this.end(run, 'succeeded', 'Nothing new.');
      return this.end(run, 'succeeded', 'Done.', answer ? { kind: 'routine_report', sourceId: `sched-run:${attemptId}`, title: task.title, body: answer } : undefined);
    }
    if (outcome.status === 'cancelled') return this.end(run, 'skipped', 'Stopped by the person.');
    const notice = { kind: (outcome.status === 'blocked' ? 'task_blocked' : 'task_failed') as NotificationKind, sourceId: `sched-run:${attemptId}`, title: `Routine "${task.title}" ${outcome.status === 'partial' ? 'did part of its work' : outcome.status === 'blocked' ? 'is waiting' : outcome.status === 'interrupted' ? 'was interrupted' : 'failed'}`, body: outcome.reason ?? 'It did not finish; open the conversation for details.' };
    // Parked on the person's answer: told now, and the run stays open until its attempt ends.
    if (!['completed', 'failed', 'cancelled'].includes(row.status)) { enqueueNotification(db, notice); return; }
    this.end(run, 'failed', outcome.reason ?? 'It did not finish.', notice);
  }
}
