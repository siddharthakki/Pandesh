/**
 * Local GPU capacity, read from the machine rather than assumed. Used to bound how many GPU-heavy model workloads
 * (a local coding agent, an image model) may run at once.
 *
 * Never blocks the event loop (observe-mode hang, 2026-12-01): `nvidia-smi` used to run through spawnSync on the turn
 * path. On Windows a timed-out spawnSync only asks the child to terminate; an nvidia-smi stuck in a driver call (a large
 * model mapping VRAM) cannot die until that call returns, and spawnSync waits for it, freezing every timer, heartbeat and
 * HTTP answer in Core. Now the query is asynchronous and bounded, at most one runs at a time (a stuck one is never
 * joined by another), and callers get the last known answer.
 */
import { execFile } from 'node:child_process';

export interface GpuInfo { name: string; totalVramMb: number; freeVramMb: number }

/** A resident chat/coding model plus its KV cache is budgeted at ~20 GB of VRAM: a 24 GB card carries one such workload. */
export const VRAM_PER_GPU_WORKLOAD_MB = 20 * 1024;

const CACHE_MS = 30_000;
const QUERY_TIMEOUT_MS = 4_000;

/** Runs the query; resolves with stdout or null. Must never block and must settle by itself within `timeoutMs`. */
export type GpuQuery = (timeoutMs: number) => Promise<string | null>;

export const nvidiaSmiQuery: GpuQuery = (timeoutMs) => new Promise((resolve) => {
  let settled = false;
  const done = (v: string | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
  // execFile's own timeout sends the kill; this timer settles the promise even if the child never exits.
  const timer = setTimeout(() => done(null), timeoutMs + 250);
  timer.unref?.();
  try {
    execFile('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout) => done(err ? null : String(stdout ?? '')));
  } catch { done(null); }
});

let query: GpuQuery = nvidiaSmiQuery;
let timeoutMs = QUERY_TIMEOUT_MS;
let cached: { at: number; gpu: GpuInfo | null } | null = null;
let inFlight: Promise<GpuInfo | null> | null = null;
let running: Promise<unknown> | null = null;

/** Test seam: replaces the query (and its bound) and forgets everything known. */
export function setGpuQueryForTests(q: GpuQuery | null, boundMs = QUERY_TIMEOUT_MS): void { query = q ?? nvidiaSmiQuery; timeoutMs = boundMs; cached = null; inFlight = null; running = null; }

export function parseNvidiaSmi(csv: string): GpuInfo | null {
  const line = csv.split(/\r?\n/).map(l => l.trim()).find(Boolean);
  if (!line) return null;
  const [name, total, free] = line.split(',').map(s => s.trim());
  const totalVramMb = Number(total);
  const freeVramMb = Number(free);
  if (!name || !Number.isFinite(totalVramMb) || totalVramMb <= 0) return null;
  return { name, totalVramMb, freeVramMb: Number.isFinite(freeVramMb) ? freeVramMb : 0 };
}

/**
 * Starts a refresh. Callers wait at most the bound; a query still running past it (a stuck nvidia-smi) is not joined by
 * a second one: until it settles, callers get the last known answer.
 */
function refresh(now: number): Promise<GpuInfo | null> {
  if (inFlight) return inFlight;
  if (running) return Promise.resolve(cached?.gpu ?? null);
  const q = query(timeoutMs).catch(() => null);
  running = q.finally(() => { running = null; });
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs + 250); timer.unref?.(); });
  inFlight = Promise.race([q, bound])
    .finally(() => clearTimeout(timer))
    .then((out) => {
      const gpu = out == null ? null : parseNvidiaSmi(out);
      // A failed or timed-out query keeps the last good answer: a busy driver is not "no GPU".
      cached = { at: now, gpu: gpu ?? cached?.gpu ?? null };
      return cached.gpu;
    })
    .catch(() => cached?.gpu ?? null)
    .finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * The first NVIDIA GPU, or null when there is none (or nothing is known yet). Never blocks: returns the last answer and,
 * when it is older than 30 s, refreshes it in the background. Core warms it at start (warmGpuDetection).
 */
export function detectGpu(now = Date.now()): GpuInfo | null {
  if (!cached || now - cached.at >= CACHE_MS) void refresh(now);
  return cached?.gpu ?? null;
}

/** Awaitable form for callers that can wait: at most `QUERY_TIMEOUT_MS` (+250 ms), then the last known answer. */
export async function detectGpuAsync(now = Date.now()): Promise<GpuInfo | null> {
  if (cached && now - cached.at < CACHE_MS) return cached.gpu;
  return refresh(now);
}

/** Called once at Core start so the first turn already has an answer without waiting. */
export function warmGpuDetection(): void { void refresh(Date.now()); }

/** How many local-GPU workloads may run together. `KARKEDIKHA_GPU_LANES` overrides; otherwise it follows total VRAM, never below one. */
export function gpuLaneLimit(gpu: GpuInfo | null = detectGpu(), env: NodeJS.ProcessEnv = process.env): number {
  const forced = Number(env.KARKEDIKHA_GPU_LANES);
  if (Number.isInteger(forced) && forced >= 1) return forced;
  return gpu ? Math.max(1, Math.floor(gpu.totalVramMb / VRAM_PER_GPU_WORKLOAD_MB)) : 1;
}
