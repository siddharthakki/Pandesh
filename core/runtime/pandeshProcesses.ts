/**
 * Owner directive 2026-12-15 (CU-1, CU-2): Pandesh ends only processes it started itself. An approval card does not make the
 * user's own app (their Word with an unsaved document, their Calculator) Pandesh's to end.
 *
 * The processes Pandesh's operator started in this Core run, by pid, program and start time (a recycled pid is a different
 * process: its start time differs). In memory only: after a restart nothing is Pandesh's, so nothing is ended (fails closed).
 */
import * as path from 'node:path';

interface StartedProcess { pid: number; exe: string; startedMs: number }

const started = new Map<number, StartedProcess>();
const MAX_ENTRIES = 500;
const START_TOLERANCE_MS = 1_500;

export function notePandeshProcess(entry: StartedProcess): void {
  if (!Number.isInteger(entry.pid) || entry.pid <= 0 || !Number.isFinite(entry.startedMs)) return;
  started.delete(entry.pid);
  started.set(entry.pid, { ...entry, exe: path.basename(entry.exe).toLowerCase() });
  while (started.size > MAX_ENTRIES) started.delete(started.keys().next().value as number);
}

/** Whether this live process (pid, executable, creation time) is one Pandesh started in this run. */
export function isPandeshProcess(identity: { pid: number; executablePath: string | null; creationTimeMs: number | null }): boolean {
  const e = started.get(identity.pid);
  if (!e || !identity.executablePath || identity.creationTimeMs === null) return false;
  if (path.basename(identity.executablePath).toLowerCase() !== e.exe) return false;
  return Math.abs(identity.creationTimeMs - e.startedMs) <= START_TOLERANCE_MS;
}

/** Tests only. */
export function clearPandeshProcessesForTests(): void { started.clear(); }
