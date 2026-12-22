import type { CoreDatabase } from '../db/connection';
import { scheduledRunMessage } from './scheduledRequest';
import { isEverythingStopped } from '../security/kernel';
import { createConversation } from '../domain/conversations';
import { latestRuntimeSequence, listRuntimeEventsAfter, recordRuntimeEvent } from '../domain/runtimeEvents';
import { verifyGrantRun, verifyRoutineSemantics } from '../domain/routineWriteGrants';
import { claimDueScheduledTasks, getScheduledTask, recordScheduledRun } from '../domain/scheduledTasks';
import { submitRequest } from '../domain/submission';
import { enqueueNotification } from '../domain/notificationOutbox';
import { deriveResultStatus } from '../domain/resultStatus';
import * as fs from 'node:fs';
import type { EventBroadcaster } from '../ws/broadcaster';
import type { RuntimeExecutor } from './executor';
import { runDailyBriefRoutine } from './assistantRoutine';
import { DAILY_BRIEF_ROUTINE } from '../domain/assistantRoutine';
import { runIntelligenceScoutRoutine } from './scoutRoutine';
import { SCOUT_ROUTINE } from '../domain/scoutRoutine';
import { WATCHDOG_ROUTINE } from '../domain/watchdogRoutine';
import { runReliabilityWatchdogRoutine } from './watchdogRoutine';
import { AI_RADAR_ROUTINE, runAiRadarRoutine } from './aiRadarRoutine';
import { ACADEMY_ROUTINE, defaultGpuBusy, ensureAcademySchedule, runAcademyRoutine, spawnAcademyRunner } from './academyRoutine';
import { computeUpdateReadiness } from './updateReadiness';
import { heldByThisProcess } from './cancellationRecovery';
import { FREE_MODEL_ROUTINE, runFreeModelRoutine } from './freeModelRegistryRoutine';
import type { IntelligenceScout } from './intelligenceScout';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import type { ConnectorId } from '../shared/wireTypes';
import { SCHEDULER_CLIENT_ID } from '../domain/processTerminationPolicy';
import { HOUSEHOLD_ROUTINES, recordMissedRun, settleInterruptedRuns } from '../domain/householdRoutines';
import { runHouseholdRoutine } from './householdRoutineRunner';
import { BOT_ROUTINE, runBot } from './bots/botRunner';
import { BotStore } from './bots/botStore';
import { modelSelectionFor } from '../api/modelSelectionRoutes';

const ACTOR = SCHEDULER_CLIENT_ID;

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

export interface ScheduledTaskLoopOptions {
  /** The connector registry, so a routine can read live calendar/email. */
  connectorRegistry?: Map<ConnectorId, ConnectorAdapter>;
  /** Working directory a routine's reads run in. */
  cwd?: string;
  /** The Intelligence Scout, so a watch can be checked by the scheduler itself. */
  scout?: IntelligenceScout;
}

/** A scheduled run whose model was not up, was busy or never answered waits this long and tries again, at most this often. */
export const MODEL_WAIT_MS = 10 * 60_000;
export const MODEL_WAIT_TRIES = 2;
/** The run failed before it began because the local model could not be used (the reasons Core itself writes). */
export function modelWasUnavailable(reason: string | null): boolean {
  return /timed out loading|ECONNREFUSED|local engine .* is not answering|local model \([^)]*\) stopped responding before a reply|Lost the connection to the local model server/i.test(reason ?? '');
}

/**
 * Fires due scheduled tasks as ordinary Core attempts in each task's own
 * conversation, so the result shows up in Panda (desktop and mobile) like any
 * other turn. Runs in Core, independent of which client is open.
 *
 * A task marked with a `routine` is not an instruction for the model: Core
 * executes it itself, deterministically, and delivers the result once per
 * occurrence (see `core/runtime/assistantRoutine.ts`).
 */
export function startScheduledTaskLoop(
  db: CoreDatabase,
  broadcaster: EventBroadcaster,
  executor: RuntimeExecutor,
  intervalMs = 30_000,
  options: ScheduledTaskLoopOptions = {},
): () => void {
  /** Runs that wait for their model, with how to report each one if it never gets its turn. */
  const waiting = new Map<ReturnType<typeof setTimeout>, () => void>();
  try {
    const settled = settleInterruptedRuns(db);
    if (settled) console.log(`[karkedikha-core ${new Date().toISOString()}] ${settled} household routine run(s) interrupted by the last shutdown recorded as failed`);
  } catch { /* the routine tables are optional in very old databases */ }
  try {
    // A Bot run cut off by the last shutdown, sleep or crash is recorded as interrupted, never as done.
    const interrupted = options.cwd ? new BotStore(options.cwd).settleInterrupted() : 0;
    if (interrupted) console.log(`[karkedikha-core ${new Date().toISOString()}] ${interrupted} Bot run(s) interrupted by the last shutdown recorded as interrupted`);
  } catch { /* no Bots yet */ }
  let academyEnsured = false;
  const tick = () => {
    // Stop-all: paused, not lost. Nothing is claimed, advanced, recorded or sent while the owner has stopped everything.
    if (isEverythingStopped(db)) return;
    // The Academy schedule row is created on the first tick that runs: never while stopped (that would be a write).
    if (!academyEnsured) { academyEnsured = true; try { ensureAcademySchedule(db); } catch { /* the schedule is optional in very old databases */ } }
    let claimed: ReturnType<typeof claimDueScheduledTasks>;
    try {
      claimed = claimDueScheduledTasks(db, new Date(), (task, dueAt) => {
        recordMissedRun(db, task, dueAt);
        console.log(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} missed its ${dueAt} run (outside the catch-up window); recorded`);
      });
    } catch (err) {
      console.error(`[karkedikha-core ${new Date().toISOString()}] scheduler claim failed:`, err instanceof Error ? err.message : err);
      return;
    }
    for (const { task, late } of claimed) {
      const before = latestRuntimeSequence(db);
      try {
        if (task.routine === DAILY_BRIEF_ROUTINE) {
          void runDailyBriefRoutine(db, broadcaster, {
            task,
            connectorRegistry: options.connectorRegistry,
            cwd: options.cwd,
          }).then((result) => {
            console.log(`[karkedikha-core ${new Date().toISOString()}] daily brief ${task.id} ${result.delivered ? 'delivered' : 'skipped'} (${result.reason})`);
          }).catch((err) => {
            console.error(`[karkedikha-core ${new Date().toISOString()}] daily brief ${task.id} failed:`, err instanceof Error ? err.message : err);
          });
          continue;
        }
        if (task.routine && HOUSEHOLD_ROUTINES.has(task.routine)) {
          void runHouseholdRoutine(db, broadcaster, task, late ? 'catch_up' : 'schedule', { connectorRegistry: options.connectorRegistry, cwd: options.cwd })
            .then((result) => {
              console.log(`[karkedikha-core ${new Date().toISOString()}] household routine ${task.id} (${task.routine}) ${result.reason}`);
            })
            .catch((err) => {
              console.error(`[karkedikha-core ${new Date().toISOString()}] household routine ${task.id} failed:`, err instanceof Error ? err.message : err);
            });
          continue;
        }
        if (task.routine === WATCHDOG_ROUTINE) {
          void runReliabilityWatchdogRoutine(db, broadcaster, { task })
            .then((result) => {
              console.log(`[karkedikha-core ${new Date().toISOString()}] reliability watchdog ${task.id} ${result.delivered ? 'reported' : 'quiet'} (${result.reason})`);
            })
            .catch((err) => {
              console.error(`[karkedikha-core ${new Date().toISOString()}] reliability watchdog ${task.id} failed:`, err instanceof Error ? err.message : err);
            });
          continue;
        }
        if (task.routine === ACADEMY_ROUTINE) {
          void runAcademyRoutine(db, { task, productionDataDir: options.cwd, deps: { readiness: () => computeUpdateReadiness(db, { activeAttempts: executor.activeCount(), held: heldByThisProcess(db, executor) }), gpuBusy: defaultGpuBusy, run: spawnAcademyRunner } })
            .then((r) => console.log(`[karkedikha-core ${new Date().toISOString()}] academy ${task.id}: ${r.action}`))
            .catch((err) => console.error(`[karkedikha-core ${new Date().toISOString()}] academy ${task.id} failed:`, err instanceof Error ? err.message : err));
          continue;
        }
        if (task.routine === AI_RADAR_ROUTINE) {
          if (!options.cwd) { console.error(`[karkedikha-core ${new Date().toISOString()}] ai radar ${task.id} skipped: no data dir`); continue; }
          void runAiRadarRoutine(db, broadcaster, { task, dataDir: options.cwd })
            .then((r) => console.log(`[karkedikha-core ${new Date().toISOString()}] ai radar ${task.id}: ${r.newFindings.length} new, ${r.urgent.length} urgent, ${r.errors.length} errors`))
            .catch((err) => console.error(`[karkedikha-core ${new Date().toISOString()}] ai radar ${task.id} failed:`, err instanceof Error ? err.message : err));
          continue;
        }
        if (task.routine === BOT_ROUTINE) {
          const botId = (task.scope as { botId?: string } | null)?.botId;
          if (!options.cwd || !botId) { console.error(`[karkedikha-core ${new Date().toISOString()}] bot routine ${task.id} skipped: ${options.cwd ? 'it names no Bot' : 'no data dir'}`); continue; }
          void runBot({ db, broadcaster, dataDir: options.cwd, connectorRegistry: options.connectorRegistry }, { botId, trigger: late ? 'catch_up' : 'schedule', task })
            .then((run) => console.log(`[karkedikha-core ${new Date().toISOString()}] bot routine ${task.id} (${botId}) ${run.status}: ${run.reason}`))
            .catch((err) => console.error(`[karkedikha-core ${new Date().toISOString()}] bot routine ${task.id} failed:`, err instanceof Error ? err.message : err));
          continue;
        }
        if (task.routine === FREE_MODEL_ROUTINE) {
          void runFreeModelRoutine(db, broadcaster, { task })
            .then((summary) => console.log(`[karkedikha-core ${new Date().toISOString()}] free model registry ${task.id}: ${summary}`))
            .catch((err) => console.error(`[karkedikha-core ${new Date().toISOString()}] free model registry ${task.id} failed:`, err instanceof Error ? err.message : err));
          continue;
        }
        if (task.routine === SCOUT_ROUTINE) {
          if (!options.scout) {
            console.error(`[karkedikha-core ${new Date().toISOString()}] scout watch ${task.id} skipped: no Intelligence Scout is registered`);
            continue;
          }
          void runIntelligenceScoutRoutine(db, broadcaster, { task, scout: options.scout })
            .then((result) => {
              console.log(`[karkedikha-core ${new Date().toISOString()}] scout watch ${task.id} ${result.delivered ? 'delivered' : 'skipped'} (${result.reason})`);
            })
            .catch((err) => {
              console.error(`[karkedikha-core ${new Date().toISOString()}] scout watch ${task.id} failed:`, err instanceof Error ? err.message : err);
            });
          continue;
        }
        const conversationId = task.conversationId
          ?? createConversation(db, { mode: 'saath_kar', title: task.title, actor: ACTOR }).id;
        const model = task.model ?? currentSelectedModel(db, broadcaster, options.cwd, conversationId) ?? executor.contextDefaults().selectedModel;
        const key = `sched:${task.id}:${Date.now()}`;
        // M3: the folder and access the routine was created with (frozen by schedule_task). A routine whose folder is gone does
        // not run blind: the owner is told.
        const scope = task.scope as { workspaceRoot?: string; workspaceAccess?: 'read' | 'read_write' } | null;
        const workspaceRoot = scope?.workspaceRoot && typeof scope.workspaceRoot === 'string' ? scope.workspaceRoot : null;
        if (workspaceRoot && !fs.existsSync(workspaceRoot)) {
          enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-missing:${task.id}:${new Date().toISOString().slice(0, 10)}`, title: `Routine "${task.title}" did not run`, body: `Its folder ${workspaceRoot} no longer exists, so it was not run. Nothing was changed.` });
          console.error(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} not run: its folder ${workspaceRoot} is gone`);
          continue;
        }
        const fire = (retry: boolean, waits = 0): void => {
        const runKey = waits ? `${key}:wait${waits}` : retry ? `sched:${task.id}:${Date.now()}` : key;
        const result = submitRequest(db, {
          clientId: ACTOR,
          currentMessage: scheduledRunMessage({ instruction: task.instruction, title: workspaceRoot ? null : task.title, late, retry }),
          requestedMode: 'saath_kar',
          conversationId,
          requestedProvider: 'ollama',
          requestedModel: model,
          selectedProvider: 'ollama',
          selectedModel: model,
          workspaceRoot,
          effectiveAllowedTools: [],
          toolPermissionPolicy: workspaceRoot ? { profile: 'local-core-question', worker: 'local-core', workspaceAccess: scope?.workspaceAccess === 'read_write' ? 'read_write' : 'read' } : {},
          capability: { hasWorkspace: Boolean(workspaceRoot), gitCapable: false },
          correlationId: runKey,
          idempotencyKey: runKey,
        });
        recordScheduledRun(db, task.id, { attemptId: result.attempt.id, conversationId });
        console.log(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} fired attempt=${result.attempt.id}`);
        const attemptId = result.attempt.id;
        void executor.execute(attemptId, workspaceRoot ? { workingDirectory: workspaceRoot } : undefined)
          .catch(() => { /* terminal failure is durably recorded */ })
          .finally(() => {
            // A scheduled run that did not finish its work must reach the owner: a notification, not a silent record.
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
            try {
              // A run that answered without calling a single tool did nothing (day 5 of the grant evaluation: a routine ended
              // "completed" with no write). Nothing ran, so repeating it once is safe; a second empty run is reported.
              const toolCalls = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ?', [attemptId])?.n ?? 0;
              const finished = db.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [attemptId])?.status;
              if (toolCalls === 0 && finished === 'completed' && workspaceRoot) {
                if (!retry) { console.log(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} attempt ${attemptId} called no tool; running it once more`); fire(true); return; }
                enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-run:${attemptId}`, title: `Routine "${task.title}" did not do its work`, body: 'The run answered without using any tool, twice, so nothing was done. Open the conversation for details.' });
                return;
              }
            } catch { /* fall through to the ordinary outcome check */ }
            try {
              // Half of the failed 07:00 briefings met a model that was not up yet or was busy, once, and the day was lost (2026-12-22).
              // Nothing had run, so the same run is tried again later, at most twice; the outcome of the last try is reported below.
              const row = db.get<{ status: string; failureReason: string | null; taken: number; tools: number }>(
                `SELECT status, failureReason, (SELECT COUNT(*) FROM attempts n WHERE n.predecessorAttemptId = a.id) AS taken,
                   (SELECT COUNT(*) FROM tool_invocations t WHERE t.attemptId = a.id) AS tools FROM attempts a WHERE id = ?`, [attemptId]);
              if (row && row.status === 'failed' && row.taken === 0 && row.tools === 0 && waits < MODEL_WAIT_TRIES && modelWasUnavailable(row.failureReason)) {
                console.log(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} attempt ${attemptId}: the model was not available; trying again in ${MODEL_WAIT_MS / 60_000} min (${waits + 1}/${MODEL_WAIT_TRIES})`);
                const notRun = (why: string) => { enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-run:${attemptId}`, title: `Routine "${task.title}" did not run`, body: `The model was not available, and ${why}. Nothing was changed.` }); };
                const again = setTimeout(() => {
                  waiting.delete(again);
                  // A one-time routine is switched off when it is claimed; any other one that is off now was cancelled by the person.
                  try { if (task.repeat === 'once' || getScheduledTask(db, task.id).enabled) fire(false, waits + 1); }
                  catch (err) { notRun(`trying again failed (${(err instanceof Error ? err.message : String(err)).slice(0, 200)})`); }
                }, MODEL_WAIT_MS);
                again.unref?.(); waiting.set(again, () => notRun('Pandesh was closed before it could try again'));
                return;
              }
            } catch { /* fall through to the ordinary outcome check */ }
            try {
              const outcome = deriveResultStatus(db, attemptId);
              if (outcome.status !== 'completed' && outcome.status !== 'running' && outcome.status !== 'cancelled') {
                enqueueNotification(db, { kind: outcome.status === 'blocked' ? 'task_blocked' : 'task_failed', sourceId: `sched-run:${attemptId}`, title: `Routine "${task.title}" ${outcome.status === 'partial' ? 'did part of its work' : outcome.status === 'blocked' ? 'is waiting' : outcome.status === 'interrupted' ? 'was interrupted' : 'failed'}`, body: outcome.reason ?? 'It did not finish; open the conversation for details.' });
              }
            } catch { /* the notification is best effort; the attempt record stays */ }
          });
        };
        fire(false);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error(`[karkedikha-core ${new Date().toISOString()}] scheduled task ${task.id} failed to submit:`, reason);
        // Build 326: the schedule was already advanced at claim time, so this occurrence will not come back. The owner is told,
        // once: the source id is the task and the due time of THIS occurrence (the claimed row still holds it), so a repeated
        // tick or a restart finds the same row in the outbox and adds nothing.
        try {
          enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-submit:${task.id}:${task.nextRunAt}`, title: `Routine "${task.title}" did not run`, body: `Its run due at ${task.nextRunAt} could not be started (${reason.slice(0, 200)}), so nothing was done for that run.` });
        } catch { /* the notification is best effort; the log line above stays */ }
      } finally {
        for (const event of listRuntimeEventsAfter(db, before, 200)) broadcaster.publishRuntime(event);
      }
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
  return () => {
    clearInterval(timer);
    // Pandesh closes while a run waits for its model: that run will not come, so it is reported instead of vanishing.
    for (const [t, tell] of waiting) { clearTimeout(t); try { tell(); } catch { /* best effort at shutdown */ } }
    waiting.clear();
  };
}
