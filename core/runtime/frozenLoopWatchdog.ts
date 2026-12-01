/**
 * Reports a frozen event loop WHILE it is frozen (observe-mode hang, 2026-12-01: Core stopped for 6 minutes and left no
 * trace, because the in-loop watcher can only log after the loop resumes). A worker thread watches a heartbeat the main
 * thread stamps; past the threshold it writes straight to Core's log file descriptor (a synchronous write from the worker,
 * which needs nothing from the frozen thread) and lists this process's child processes, which names a synchronous child
 * (nvidia-smi, powershell, git) holding the loop. Bounded: one report when the freeze starts, then one every `repeatMs`,
 * one on resume; the child listing has its own timeout and never overlaps itself.
 *
 * The worker is evaluated from a string so it survives the single-file Core bundle (esbuild).
 */
import { Worker } from 'node:worker_threads';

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
}

const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const beat = new BigInt64Array(workerData.sab);
const o = workerData.opts;
let frozenSince = 0, lastReport = 0, listing = false;
const write = (msg) => { try { fs.writeSync(o.logFd, '[karkedikha-core ' + new Date().toISOString() + '] ' + o.label + ': ' + msg + '\\n'); } catch {} };
// Core's log is normally redacted on the main thread, which is frozen here: mask anything secret-looking ourselves.
const mask = (s) => s
  .replace(/((?:token|key|secret|password|passwd|auth|bearer)[\\w-]*\\s*[=: ]\\s*)\\S+/gi, '$1[redacted]')
  .replace(/[A-Za-z0-9+\\/_=-]{32,}/g, '[redacted]');
const listChildren = () => {
  if (!o.listChildren || listing) return;
  listing = true;
  const done = (text) => { listing = false; write('children while frozen: ' + (text || '(none)')); };
  const win = process.platform === 'win32';
  const file = win ? 'powershell.exe' : 'ps';
  const args = win
    ? ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process -Filter "ParentProcessId=' + workerData.pid + '" | ForEach-Object { "$($_.ProcessId) $($_.Name) since $($_.CreationDate.ToUniversalTime().ToString(\\'o\\')) :: $($_.CommandLine)" }']
    : ['-o', 'pid=,etime=,args=', '--ppid', String(workerData.pid)];
  try {
    execFile(file, args, { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 256 * 1024 }, (err, out) => done(err && !out ? 'listing failed: ' + err.message : String(out).trim().split(/\\r?\\n/).map((l) => mask(l).slice(0, 300)).join(' | ').slice(0, 4000)));
  } catch (err) { done('listing failed: ' + err.message); }
};
setInterval(() => {
  const now = Date.now();
  const last = Number(Atomics.load(beat, 0));
  const lag = now - last;
  if (lag >= o.thresholdMs) {
    if (!frozenSince) { frozenSince = last; lastReport = now; write('event loop FROZEN for ' + lag + ' ms (since ' + new Date(last).toISOString() + ', still frozen)'); listChildren(); }
    else if (now - lastReport >= o.repeatMs) { lastReport = now; write('event loop still FROZEN after ' + lag + ' ms'); listChildren(); }
  } else if (frozenSince) {
    write('event loop resumed after ' + (last - frozenSince) + ' ms frozen');
    frozenSince = 0;
  }
}, o.checkMs);
`;

/** Starts the watchdog; returns a stop function. The worker and the heartbeat timer never keep the process alive. */
export function startFrozenLoopWatchdog(options: FrozenLoopWatchdogOptions = {}): () => void {
  const opts = {
    thresholdMs: options.thresholdMs ?? 10_000,
    checkMs: options.checkMs ?? 1_000,
    repeatMs: options.repeatMs ?? 30_000,
    logFd: options.logFd ?? 1,
    label: options.label ?? 'core',
    listChildren: options.listChildren ?? true,
  };
  const sab = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(sab);
  const stamp = () => Atomics.store(beat, 0, BigInt(Date.now()));
  stamp();
  const heartbeat = setInterval(stamp, 250);
  heartbeat.unref?.();
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { sab, opts, pid: process.pid } });
  worker.unref();
  worker.on('error', () => { /* a broken watchdog must never take Core down */ });
  return () => { clearInterval(heartbeat); void worker.terminate(); };
}
