/**
 * Build 237: ONE idle signal. The deploy guard, the in-app updater and the installer all ask Core
 * (`GET /v1/core/update-readiness`) instead of each guessing from database rows ("any running row younger than 12 h").
 *
 * Core is not idle while, in this process or by the one owner-liveness rule:
 *   - the person sent a message in the last 5 minutes;
 *   - an execution, a governed capability call or a Gmail write is in flight;
 *   - an attempt is running with a live owner (this Core, or an outside worker whose lease has not expired);
 *   - an attempt was just created (it is about to start);
 *   - a tool call is open on a live attempt (a consequential operation may be under way);
 *   - a mission is running, or a background task is being worked on;
 *   - a scheduled task is about to fire (or just fired);
 *   - anything was written to the event log in the last 2 minutes.
 * A row that merely says "running" with no live owner is not work: the boot settlement turns it into "Interrupted".
 */
import type { CoreDatabase } from '../db/connection';
import { lastRecordedActivity, ownerAlive, type HeldByThisProcess } from '../domain/ownerSettlement';
import { gmailWritesInFlight, isQuiescing } from './updateGate';
import { hasInFlightCapabilityExecutions } from '../domain/capabilityDispatch';
import { activeBackgroundTaskIds } from './backgroundWorker';

export interface UpdateReadiness {
  /** True when an update or restart now would cut nothing off. */
  idle: boolean;
  /** Why Core is not idle, one plain line each (empty when idle). */
  reasons: string[];
  quiescing: boolean;
  gmailWritesInFlight: number;
  /** Executions running in this process (kept for older hosts). */
  activeAttempts: number;
  capabilityInFlight: boolean;
  runningAttempts: number;
  externalWorkers: number;
  openToolCalls: number;
  runningMissions: number;
  activeBackgroundTasks: number;
  scheduledSoon: number;
  checkedAt: string;
}

const MIN = 60_000;

export function computeUpdateReadiness(
  db: CoreDatabase,
  live: { activeAttempts: number; held: HeldByThisProcess; capabilityInFlight?: boolean; gmailWrites?: number; backgroundTasks?: string[] },
  now: Date = new Date(),
): UpdateReadiness {
  const reasons: string[] = [];
  const nowMs = now.getTime();
  const ago = (iso: string | null | undefined) => (iso ? (nowMs - Date.parse(iso)) / MIN : Infinity);
  const gmailWrites = live.gmailWrites ?? gmailWritesInFlight();
  const capabilityInFlight = live.capabilityInFlight ?? hasInFlightCapabilityExecutions();
  const backgroundTasks = live.backgroundTasks ?? activeBackgroundTaskIds();

  // Fail closed (Build 236 review): a query that cannot be answered is not "nothing there". It adds a reason, so Core is
  // never reported idle on a read it could not make.
  const safe = <T>(what: string, fn: () => T, fallback: T): T => {
    try { return fn(); } catch (error) {
      reasons.push(`readiness unknown: ${what} could not be read (${error instanceof Error ? error.message : String(error)})`);
      return fallback;
    }
  };

  const lastUser = safe('the last user message', () => db.get<{ t: string | null }>("SELECT MAX(createdAt) AS t FROM conversation_messages WHERE role = 'user'")?.t ?? null, null);
  if (ago(lastUser) < 5) reasons.push(`user message ${ago(lastUser).toFixed(1)} min ago (< 5)`);
  if (live.activeAttempts > 0) reasons.push(`${live.activeAttempts} execution(s) running in Core`);
  if (capabilityInFlight) reasons.push('a governed capability call is in flight');
  if (gmailWrites > 0) reasons.push(`${gmailWrites} Gmail write(s) in flight`);

  let runningAttempts = 0; let externalWorkers = 0;
  const liveAttempts = new Set<string>();
  for (const a of safe('the running attempts', () => db.all<{ id: string; status: string; claimOwner: string | null; claimExpiresAt: string | null; fenceToken: string | null; createdAt: string; updatedAt: string }>(
    "SELECT id, status, claimOwner, claimExpiresAt, fenceToken, createdAt, updatedAt FROM attempts WHERE status IN ('created', 'running', 'validating', 'cancelling')",
  ), [])) {
    if (a.status === 'created') {
      if (ago(a.createdAt) < 10) reasons.push(`attempt ${a.id} was just created`);
      continue;
    }
    const lastActivity = safe(`the activity of attempt ${a.id}`, () => lastRecordedActivity(db, a), a.updatedAt);
    if (!ownerAlive(a, live.held, now, lastActivity)) continue; // no live owner: settlement makes it Interrupted
    liveAttempts.add(a.id);
    runningAttempts += 1;
    const external = Boolean(a.claimOwner) && !String(a.claimOwner).startsWith('core:') && !live.held(a.id);
    if (external) externalWorkers += 1;
    reasons.push(`attempt ${a.id} is ${a.status}${external ? ` (outside worker ${a.claimOwner})` : ''}`);
  }

  let openToolCalls = 0;
  for (const t of safe('the open tool calls', () => db.all<{ id: string; attemptId: string }>("SELECT id, attemptId FROM tool_invocations WHERE status = 'pending'"), [])) {
    if (!liveAttempts.has(t.attemptId) && !live.held(t.attemptId)) continue;
    openToolCalls += 1;
    reasons.push(`tool call ${t.id} in flight`);
  }

  const missions = safe('the running missions', () => db.all<{ id: string }>("SELECT id FROM missions WHERE status = 'running'"), []);
  for (const m of missions) reasons.push(`mission ${m.id} is running`);
  for (const b of backgroundTasks) reasons.push(`background task ${b} is being worked on`);

  let scheduledSoon = 0;
  for (const s of safe('the scheduled tasks', () => db.all<{ id: string; nextRunAt: string }>('SELECT id, nextRunAt FROM scheduled_tasks WHERE nextRunAt IS NOT NULL'), [])) {
    const d = (Date.parse(s.nextRunAt) - nowMs) / MIN;
    if (d > -2 && d < 5) { scheduledSoon += 1; reasons.push(`scheduled task ${s.id} runs in ${d.toFixed(1)} min`); }
  }

  const lastEvent = safe('the event log', () => db.get<{ t: string | null }>('SELECT MAX(createdAt) AS t FROM runtime_events')?.t ?? null, null);
  if (ago(lastEvent) < 2) reasons.push(`runtime event ${(ago(lastEvent) * 60).toFixed(0)} s ago`);

  return {
    idle: reasons.length === 0,
    reasons,
    quiescing: isQuiescing(),
    gmailWritesInFlight: gmailWrites,
    activeAttempts: live.activeAttempts,
    capabilityInFlight,
    runningAttempts,
    externalWorkers,
    openToolCalls,
    runningMissions: missions.length,
    activeBackgroundTasks: backgroundTasks.length,
    scheduledSoon,
    checkedAt: now.toISOString(),
  };
}
