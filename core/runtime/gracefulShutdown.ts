/**
 * Build 236 (audit F3): Core's graceful shutdown leaves no attempt or mission "running" behind.
 *
 * Before, shutdown drained Gmail writes and closed the database: an attempt that was executing stayed `running` until
 * the next boot, and the desktop cancelled it first, which made it impossible to resume. Now, in order:
 *   1. Nothing new starts (the caller has stopped the loops and the executor; `quiesce` stops new Gmail writes).
 *   2. Bounded grace: wait until no execution, governed capability call or Gmail write is in flight, or `graceMs`.
 *   3. The one settlement (`settleOwnersGone`): every attempt this Core owned becomes "Interrupted: …" (resumable),
 *      its open tool calls `outcome_unknown`. An outside worker with a live lease, and a Saath turn waiting on a card
 *      that can still be answered, are left alone. Running missions become `interrupted`.
 *   4. Only then are live executions aborted: their attempts are already terminal, so unwinding cannot rewrite them.
 *      Settlement and abort run in the same tick, so no new tool call can start in between.
 */
import type { CoreDatabase } from '../db/connection';
import { settleOwnersGone, type OwnerGoneOutcome } from '../domain/ownerSettlement';
import { interruptRunningMissionsOnBoot } from '../domain/missions';
import { hasInFlightCapabilityExecutions } from '../domain/capabilityDispatch';
import { gmailWritesInFlight, setQuiescing } from './updateGate';

export interface ShutdownExecutor {
  activeCount(): number;
  abortAll(): number;
}

export interface ShutdownDrainOptions {
  db: CoreDatabase;
  executor: ShutdownExecutor;
  /** How long work in flight may take to finish on its own (default 30 s, the old Gmail drain bound). */
  graceMs?: number;
  /** How long aborted executions get to unwind after settlement (default 5 s). */
  unwindMs?: number;
  actor?: string;
  why?: string;
  /** Injected for tests. */
  capabilityInFlight?: () => boolean;
  gmailInFlight?: () => number;
  pollMs?: number;
}

export interface ShutdownDrainResult {
  /** True when everything finished on its own within the grace period. */
  drained: boolean;
  settled: OwnerGoneOutcome[];
  missions: string[];
  aborted: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function drainAndSettle(options: ShutdownDrainOptions): Promise<ShutdownDrainResult> {
  const graceMs = options.graceMs ?? 30_000;
  const unwindMs = options.unwindMs ?? 5_000;
  const pollMs = options.pollMs ?? 100;
  const capabilityInFlight = options.capabilityInFlight ?? hasInFlightCapabilityExecutions;
  const gmailInFlight = options.gmailInFlight ?? gmailWritesInFlight;
  setQuiescing(true);
  const busy = () => options.executor.activeCount() > 0 || capabilityInFlight() || gmailInFlight() > 0;
  const deadline = Date.now() + graceMs;
  while (busy() && Date.now() < deadline) await sleep(pollMs);
  const drained = !busy();

  // 3 + 4 in one synchronous span: settle, then abort.
  const settled = settleOwnersGone(options.db, {
    held: () => false,
    actor: options.actor ?? 'core:shutdown',
    why: options.why ?? 'Pandesh shut down',
  }).filter((o) => o.outcome !== 'skipped' || (o.reason !== 'terminal' && o.reason !== 'not_started' && o.reason !== 'no_owner'));
  let missions: string[] = [];
  try { missions = interruptRunningMissionsOnBoot(options.db, options.why ?? 'Pandesh shut down'); } catch { /* a database from before missions */ }
  const aborted = options.executor.abortAll();

  const unwindBy = Date.now() + unwindMs;
  while (options.executor.activeCount() > 0 && Date.now() < unwindBy) await sleep(pollMs);
  return { drained, settled, missions, aborted };
}
