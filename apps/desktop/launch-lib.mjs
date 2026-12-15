// The decisions of the dev launcher, kept free of side effects so they can be tested (launch.mjs builds and starts Electron on import).
import path from 'node:path';

/**
 * The Chromium debug port for this launch: only the one the caller asked for, never a default.
 * A host with a debug port passes its listener to every child it starts (the Core included), so the port stays taken
 * after the host exits for as long as any child lives. An ordinary launch therefore opens none.
 * Returns null when none was asked for; throws on a value that is not a port.
 */
export function requestedDebugPort(env) {
  const raw = String(env.KARKEDIKHA_DESKTOP_CDP_PORT ?? '').trim();
  if (!raw) return null;
  if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    throw new Error(`KARKEDIKHA_DESKTOP_CDP_PORT is not a port: ${raw}`);
  }
  return String(Number(raw));
}

/**
 * The host's command-line switches and environment. The debug port appears in both or in neither: a blank or
 * leftover KARKEDIKHA_DESKTOP_CDP_PORT in the caller's environment never reaches the host.
 */
export function hostLaunch(callerEnv, port) {
  const env = { ...callerEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.KARKEDIKHA_DESKTOP_CDP_PORT;
  if (!port) return { switches: [], env };
  env.KARKEDIKHA_DESKTOP_CDP_PORT = port;
  return { switches: [`--remote-debugging-port=${port}`], env };
}

const normalDir = (dir) => {
  const resolved = path.resolve(String(dir)).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/**
 * Pids that may be a host already running on this data folder. Hints only: they say whose answer to accept, never
 * that a host is up. The launch record counts only when it was written for this same data folder.
 */
export function existingHostHints({ windowState, launchRecord, dataDir, isRunning }) {
  const pids = [];
  if (typeof windowState?.mainPid === 'number') pids.push(windowState.mainPid);
  if (typeof launchRecord?.pid === 'number' && typeof launchRecord.dataDir === 'string'
    && normalDir(launchRecord.dataDir) === normalDir(dataDir)) pids.push(launchRecord.pid);
  return [...new Set(pids)].filter((pid) => isRunning(pid));
}

/**
 * The outcome of one launch, decided only from the window state in the launch's own data folder.
 * Confirmed means: a running host this launch knows (the process it started, or one hinted as already running here)
 * wrote, after the launch began, that its window is on screen. An older record says where a window was and a live
 * pid says a process exists, so neither confirms. The debug port is not an input at all: a debug page that answers
 * says neither which data folder it serves nor that a window is visible.
 */
export function launchResult({ state, sinceMs, spawnedPid, hintPids, isRunning }) {
  const unconfirmed = { confirmed: false, kind: 'unconfirmed', pid: null };
  if (!state || typeof state !== 'object') return unconfirmed;
  if (state.visible !== true || state.minimized !== false) return unconfirmed;
  const pid = state.mainPid;
  if (typeof pid !== 'number' || !isRunning(pid)) return unconfirmed;
  const writtenAt = typeof state.updatedAt === 'string' ? Date.parse(state.updatedAt) : NaN;
  if (!Number.isFinite(writtenAt) || writtenAt < sinceMs) return unconfirmed;
  if (pid === spawnedPid) return { confirmed: true, kind: 'launched', pid };
  if (hintPids.includes(pid)) return { confirmed: true, kind: 'restored', pid };
  return unconfirmed;
}

/**
 * One line for the launcher's output, saying only what this launch knows: what it asked for, and whether an endpoint
 * responded there. A host that was already running keeps the setting it started with, and a responding endpoint may
 * belong to a host on another data folder.
 */
export function debugPortReport(port, pageAnswers) {
  if (!port) return 'Debug port: none requested by this launch (set KARKEDIKHA_DESKTOP_CDP_PORT to ask for one)';
  return pageAnswers
    ? `Debug port: ${port} requested; a Pandesh page answers there`
    : `Debug port: ${port} requested; no Pandesh page confirmed there (a host that was already running keeps the setting it started with)`;
}
