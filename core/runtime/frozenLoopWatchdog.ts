/**
 * Reports a frozen event loop WHILE it is frozen (observe-mode hang, 2026-12-01: Core stopped for 6 minutes and left no
 * trace, because the in-loop watcher can only log after the loop resumes). A worker thread (its own thread, V8 isolate
 * and event loop) watches a heartbeat the main thread stamps; past the threshold it writes straight to Core's log file
 * descriptor (a synchronous write from the worker, which needs nothing from the frozen thread) and lists this process's
 * child processes, which names a synchronous child (nvidia-smi, powershell, git) holding the loop. Bounded: one report
 * when the freeze starts, then one every `repeatMs`, one on resume; the child listing has its own timeout and never
 * overlaps itself.
 *
 * Both sides use the monotonic clock (process.hrtime, shared by all threads), so a wall-clock jump never reads as a
 * freeze; and when the worker itself did not run for longer than the threshold, the whole process was suspended
 * (sleep/resume), which is not a frozen loop either: that tick is skipped.
 *
 * The worker is evaluated from a string so it survives the single-file Core bundle (esbuild).
 */
import { Worker } from 'node:worker_threads';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

export interface FrozenLoopWatchdogOptions {
  /** Report when the loop has not run for this long. */
  thresholdMs?: number;
  /** How often the worker checks. */
  checkMs?: number;
  /** While still frozen, report again this often. */
  repeatMs?: number;
  /** File descriptor to write to (Core's stdout is its log file). */
  logFd?: number;
  label?: string;
  /** List this process's children when a freeze is reported (Windows: Win32_Process; elsewhere: ps). */
  listChildren?: boolean;
  /** Test seam: a shared monotonic clock in nanoseconds, read by both threads instead of process.hrtime. */
  testClock?: SharedArrayBuffer;
}

const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const beat = new BigInt64Array(workerData.sab);
const o = workerData.opts;
const clock = workerData.testClock ? new BigInt64Array(workerData.testClock) : null;
const nowMs = () => Number((clock ? Atomics.load(clock, 0) : process.hrtime.bigint()) / 1000000n);
let frozenSince = 0, lastReport = 0, listing = false, lastCheck = nowMs(), floor = 0;
const write = (msg) => { try { fs.writeSync(o.logFd, '[karkedikha-core ' + new Date().toISOString() + '] ' + o.label + ': ' + msg + '\\n'); } catch {} };
// Core's log is normally redacted on the main thread, which is frozen here. The only free text written is the listing
// command's own error text on failure: mask anything secret-looking in it.
const mask = (s) => s
  .replace(/((?:token|key|secret|password|passwd|auth|bearer)[\\w-]*\\s*[=: ]\\s*)\\S+/gi, '$1[redacted]')
  .replace(/(?<![\\\\/])\\b(?=[A-Za-z0-9+_=-]*\\d)[A-Za-z0-9+_=-]{32,}/g, '[redacted]');
const listChildren = () => {
  if (!o.listChildren || listing) return;
  listing = true;
  const done = (text) => { listing = false; write('children while frozen: ' + (text || '(none)')); };
  const win = process.platform === 'win32';
  const { file, args } = workerData.listing;
  try {
    execFile(file, args, { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 256 * 1024, env: workerData.env }, (err, out, errOut) => {
      if (err && !out) {
        // Say why: a timeout, or the command's own error text (masked, capped), not just "Command failed: <argv>".
        const why = err.killed ? 'timed out after 30 s' : 'exit ' + err.code + ': ' + mask(String(errOut || '').replace(/\\s+/g, ' ').trim()).slice(0, 300);
        return done('listing failed (' + why + ')');
      }
      // ps lists itself: its own line (comm "ps") is left out. The fields are PID, name, parent PID and age only.
      const lines = String(out).trim().split(/\\r?\\n/).map((l) => l.trim()).filter((l) => l && !(!win && /^\\d+\\s+ps\\s/.test(l)));
      done(lines.map((l) => l.slice(0, 300)).join(' | ').slice(0, 4000));
    });
  } catch (err) { done('listing failed: ' + err.message); }
};
setInterval(() => {
  const now = nowMs();
  const ownGap = now - lastCheck;
  lastCheck = now;
  // The worker itself did not run either: the whole process was suspended (sleep/resume), not a frozen loop. Freeze
  // time then counts from the resume, not from a heartbeat the main thread has had no chance to renew yet.
  if (ownGap >= o.thresholdMs) { floor = now; return; }
  const last = Math.max(Number(Atomics.load(beat, 0) / 1000000n), floor);
  const lag = now - last;
  if (lag >= o.thresholdMs) {
    const since = new Date(Date.now() - lag).toISOString();
    if (!frozenSince) { frozenSince = last; lastReport = now; write('event loop FROZEN for ' + lag + ' ms (since ' + since + ', still frozen)'); listChildren(); }
    else if (now - lastReport >= o.repeatMs) { lastReport = now; write('event loop still FROZEN after ' + lag + ' ms'); listChildren(); }
  } else if (frozenSince) {
    write('event loop resumed after ' + (last - frozenSince) + ' ms frozen');
    frozenSince = 0;
  }
}, o.checkMs);
`;

/**
 * The child listing: one fixed, read-only command (built here, on the main thread, so the worker and the tests run the
 * same thing). The listing's own process is left out ($PID in PowerShell; the ps line itself in the worker).
 */
export function listingCommand(pid: number, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  return platform === 'win32'
    // Importing CimCmdlets up front spares command discovery a module scan (measured: not slower, ~0.9 s locally).
    // Privacy-safe evidence only: PID, executable name, parent PID and age. Command lines are never queried (they can
    // carry secrets or personal data, and this output bypasses the main thread's log redaction).
    ? { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `Import-Module CimCmdlets; Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" -Property ProcessId,Name,ParentProcessId,CreationDate | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { $age = if ($_.CreationDate) { [int]((Get-Date) - $_.CreationDate).TotalSeconds } else { '?' }; "pid $($_.ProcessId) $($_.Name) ppid $($_.ParentProcessId) age $($age)s" }`] }
    : { file: 'ps', args: ['-o', 'pid=,comm=,ppid=,etimes=', '--ppid', String(pid)] };
}

/**
 * The listing's environment: the one the sanctioned PowerShell runners use (windowsShellExec, processTree), i.e. the
 * shared allowlist with no credentials, plus one non-secret path: PSModuleAnalysisCachePath.
 *
 * Evidence (PR #170, CI run 46648311694, bisection of the runner's non-allowlisted variables): under the allowlist alone
 * the listing timed out at 15 s on a cold CI runner; with PSModuleAnalysisCachePath added it took ~440 ms (twice), and no
 * other single variable helped. Without it, Windows PowerShell rebuilds its command-analysis cache under the user
 * profile before running the command (~12-15 s+ on a fresh host); where that default cache already exists (a used PC)
 * the allowlist alone is fast. Computed on the main thread (the eval'd worker cannot import Core's modules).
 */
export function listingEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = createSanitizedChildEnvironment(source);
  if (source.PSModuleAnalysisCachePath) env.PSModuleAnalysisCachePath = source.PSModuleAnalysisCachePath;
  return env;
}

/**
 * Starts the watchdog; returns a stop function. The worker and the heartbeat timer never keep the process alive.
 * Throws when a worker cannot be created; the caller decides whether to carry on without it.
 */
export function startFrozenLoopWatchdog(options: FrozenLoopWatchdogOptions = {}): () => void {
  const opts = {
    thresholdMs: options.thresholdMs ?? 10_000,
    checkMs: options.checkMs ?? 1_000,
    repeatMs: options.repeatMs ?? 30_000,
    logFd: options.logFd ?? 1,
    label: options.label ?? 'core',
    listChildren: options.listChildren ?? true,
  };
  const clock = options.testClock ? new BigInt64Array(options.testClock) : null;
  const sab = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(sab);
  const stamp = () => Atomics.store(beat, 0, clock ? Atomics.load(clock, 0) : process.hrtime.bigint());
  stamp();
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { sab, opts, pid: process.pid, env: listingEnvironment(), listing: listingCommand(process.pid), testClock: options.testClock } });
  worker.unref();
  worker.on('error', () => { /* a broken watchdog must never take Core down */ });
  const heartbeat = setInterval(stamp, 250);
  heartbeat.unref?.();
  return () => { clearInterval(heartbeat); void worker.terminate(); };
}

/**
 * The watchdog is optional: when a worker cannot be created (ERR_WORKER_INIT_FAILED, low memory, code generation
 * disallowed), Core logs one line and runs on without it. Never throws.
 */
export function startFrozenLoopWatchdogSafely(log: (message: string) => void, options: FrozenLoopWatchdogOptions = {}, start: typeof startFrozenLoopWatchdog = startFrozenLoopWatchdog): (() => void) | undefined {
  try {
    return start(options);
  } catch (err) {
    log(`frozen-loop watchdog not started: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}
