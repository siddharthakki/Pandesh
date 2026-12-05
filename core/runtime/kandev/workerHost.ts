/**
 * Build 278: is the worker coordinator (Kandev) ready, and who started it? Shown in the Room so "@opencode" waiting on a Kandev that
 * is still starting, or never started, is visible instead of a silent minute.
 *
 * `startedBy` keeps the clean-reboot check honest: 'pandesh' only when this Core's own start found Kandev not running and launched it;
 * a Kandev that already answered when Core started is 'already_running' (started by something else: a previous Core, or by hand).
 */
import { KandevClient } from './kandevClient';

export type WorkerHostState = 'not_checked' | 'starting' | 'ready' | 'unavailable';
export interface WorkerHostStatus {
  state: WorkerHostState;
  detail: string | null;
  startedBy: 'pandesh' | 'already_running' | null;
  since: string;
  checkedAt: string | null;
}

const RECHECK_MS = 15_000;
let status: WorkerHostStatus = { state: 'not_checked', detail: null, startedBy: null, since: new Date().toISOString(), checkedAt: null };
let checking: Promise<void> | null = null;

function set(next: Partial<WorkerHostStatus>, now = new Date()): void {
  const changed = next.state !== undefined && next.state !== status.state;
  status = { ...status, ...next, ...(changed ? { since: now.toISOString() } : {}), checkedAt: now.toISOString() };
}

export function workerHostStatus(): WorkerHostStatus { return { ...status }; }

/** Core's start: launch Kandev when it is not running and record who started it. Never throws. */
export async function startWorkerHost(client: Pick<KandevClient, 'healthy' | 'ensureRunning'> = new KandevClient()): Promise<WorkerHostStatus> {
  set({ state: 'starting', detail: 'starting the worker coordinator (Kandev)' });
  try {
    if (await client.healthy()) { set({ state: 'ready', detail: null, startedBy: 'already_running' }); return workerHostStatus(); }
    await client.ensureRunning();
    set({ state: 'ready', detail: null, startedBy: 'pandesh' });
  } catch (err) {
    set({ state: 'unavailable', detail: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
  }
  return workerHostStatus();
}

/** A cheap health re-check (at most every 15 s) so a Kandev that stopped, or came back, is shown as such. Never throws. */
export function recheckWorkerHost(client: Pick<KandevClient, 'healthy'> = new KandevClient(), now = Date.now()): Promise<void> {
  if (status.state === 'starting' || status.state === 'not_checked') return Promise.resolve();
  if (checking) return checking;
  if (status.checkedAt && now - Date.parse(status.checkedAt) < RECHECK_MS) return Promise.resolve();
  checking = (async () => {
    try {
      const ok = await client.healthy();
      if (ok && status.state !== 'ready') set({ state: 'ready', detail: null }); // who started it this time is not known: keep what was recorded
      else if (!ok && status.state === 'ready') set({ state: 'unavailable', detail: 'the worker coordinator (Kandev) stopped answering; the next worker request starts it again' });
      else set({});
    } catch { /* stays as it was */ } finally { checking = null; }
  })();
  return checking;
}

/** For tests. */
export function resetWorkerHost(): void { status = { state: 'not_checked', detail: null, startedBy: null, since: new Date().toISOString(), checkedAt: null }; checking = null; }
