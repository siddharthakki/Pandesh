import type { CoreDatabase } from '../db/connection';
import { ScheduledInstructionRunner } from './scheduledInstruction';
import { isEverythingStopped } from '../security/kernel';
import { latestRuntimeSequence, listRuntimeEventsAfter } from '../domain/runtimeEvents';
import { claimScheduledRuns } from '../domain/scheduledRuns';
import { enqueueNotification } from '../domain/notificationOutbox';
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
import { HOUSEHOLD_ROUTINES, recordMissedRun, settleInterruptedRuns } from '../domain/householdRoutines';
import { runHouseholdRoutine } from './householdRoutineRunner';
import { BOT_ROUTINE, runBot } from './bots/botRunner';
import { BotStore } from './bots/botStore';

export { currentSelectedModel, MODEL_WAIT_MS, MODEL_WAIT_TRIES, modelWasUnavailable } from './scheduledInstruction';

export interface ScheduledTaskLoopOptions {
  /** The connector registry, so a routine can read live calendar/email. */
  connectorRegistry?: Map<ConnectorId, ConnectorAdapter>;
  /** Working directory a routine's reads run in. */
  cwd?: string;
  /** The Intelligence Scout, so a watch can be checked by the scheduler itself. */
  scout?: IntelligenceScout;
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
  const instructions = new ScheduledInstructionRunner(db, broadcaster, executor, options.cwd, options.connectorRegistry);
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
    let claimed: ReturnType<typeof claimScheduledRuns>;
    try {
      claimed = claimScheduledRuns(db, new Date(), (task, dueAt) => {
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
        throw new Error(`this version of Pandesh does not know the routine "${task.routine}"`);
      } catch (err) {
        // The schedule was already advanced at claim time, so this occurrence will not come back: the owner is told, once.
        const reason = err instanceof Error ? err.message : String(err);
        console.error(`[karkedikha-core ${new Date().toISOString()}] scheduled routine ${task.id} failed to start:`, reason);
        try {
          enqueueNotification(db, { kind: 'task_failed', sourceId: `sched-submit:${task.id}:${task.nextRunAt}`, title: `Routine "${task.title}" did not run`, body: `Its run due at ${task.nextRunAt} could not be started (${reason.slice(0, 200)}), so nothing was done for that run.` });
        } catch { /* the notification is best effort; the log line above stays */ }
      } finally {
        for (const event of listRuntimeEventsAfter(db, before, 200)) broadcaster.publishRuntime(event);
      }
    }
    // Plain instructions: what was claimed just now, what waits for another try, and what a restart left open.
    instructions.tick();
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  // Build 236 pattern (cancellationRecovery.ts): the first tick is cleared too, or it survives stop() and fires on a
  // closed database ("database is not open") after a shutdown within 5 s of start.
  const first = setTimeout(tick, 5_000);
  first.unref?.();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
    // A run that waits, or is running now, stays on record; the next start continues it.
    instructions.close();
  };
}
