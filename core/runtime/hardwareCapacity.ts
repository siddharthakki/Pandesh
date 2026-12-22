/**
 * Local GPU capacity, read from the machine rather than assumed. Used to bound how many GPU-heavy model workloads
 * (a local coding agent, an image model) may run at once.
 *
 * Never blocks the event loop (observe-mode hang, 2026-12-01): `nvidia-smi` used to run through spawnSync on the turn
 * path. On Windows a timed-out spawnSync only asks the child to terminate; an nvidia-smi stuck in a driver call (a large
 * model mapping VRAM) cannot die until that call returns, and spawnSync waits for it, freezing every timer, heartbeat and
 * HTTP answer in Core. Now the query is asynchronous and bounded, callers get the last known answer, and a new query
 * starts only after the previous nvidia-smi has really EXITED: a stuck one is never joined by another (which would pile
 * up one more process holding NVML every 30 s).
 */
import { execFile } from 'node:child_process';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

export interface GpuInfo { name: string; totalVramMb: number; freeVramMb: number; /** Percent, when the driver says. */ utilization?: number; /** Degrees Celsius, when the driver says. */ temperature?: number }

/** A resident chat/coding model plus its KV cache is budgeted at ~20 GB of VRAM: a 24 GB card carries one such workload. */
export const VRAM_PER_GPU_WORKLOAD_MB = 20 * 1024;

const CACHE_MS = 30_000;
const QUERY_TIMEOUT_MS = 4_000;

/**
 * One query. `result` settles within the bound (stdout, or null; `timedOut` when there was no answer in time);
 * `exited` resolves only when the child process has actually closed, which a driver-stuck child may never do.
 */
export type GpuQuery = (timeoutMs: number) => { result: Promise<{ out: string | null; timedOut: boolean }>; exited: Promise<void> };

export const nvidiaSmiQuery: GpuQuery = (timeoutMs) => {
  let markExited: () => void = () => {};
  const exited = new Promise<void>((r) => { markExited = r; });
  const result = new Promise<{ out: string | null; timedOut: boolean }>((resolve) => {
    let settled = false;
    const done = (v: { out: string | null; timedOut: boolean }) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    // execFile's own timeout sends the kill; this timer settles the answer even if the child never exits.
    const timer = setTimeout(() => done({ out: null, timedOut: true }), timeoutMs + 250);
    timer.unref?.();
    try {
      const child = execFile('nvidia-smi', ['--query-gpu=name,memory.total,memory.free,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
        { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env: createSanitizedChildEnvironment() },
        (err, stdout) => done(err ? { out: null, timedOut: Boolean((err as { killed?: boolean }).killed) } : { out: String(stdout ?? ''), timedOut: false }));
      child.once('close', () => markExited());
      child.once('error', () => markExited());
    } catch { done({ out: null, timedOut: false }); markExited(); }
  });
  return { result, exited };
};

let query: GpuQuery = nvidiaSmiQuery;
let timeoutMs = QUERY_TIMEOUT_MS;
/** `known`: some query has completed (an answer, or a definite failure such as no nvidia-smi); false = no answer yet. */
let cached: { at: number; gpu: GpuInfo | null; known: boolean } | null = null;
let inFlight: Promise<GpuInfo | null> | null = null;
/** The previous nvidia-smi has not exited yet: no new one starts. */
let childAlive = false;
/** When the last successful answer arrived, and whether the latest query failed or timed out. */
let lastSuccessAt: number | null = null;
let lastFailed = false;
/** Without a successful answer for this long while queries fail or hang, the last figures are stale, not authoritative. */
export const GPU_STALE_AFTER_MS = 2 * CACHE_MS;

/** Test seam: replaces the query (and its bound) and forgets everything known. */
export function setGpuQueryForTests(q: GpuQuery | null, boundMs = QUERY_TIMEOUT_MS): void { query = q ?? nvidiaSmiQuery; timeoutMs = boundMs; cached = null; inFlight = null; childAlive = false; lastSuccessAt = null; lastFailed = false; }

export function parseNvidiaSmi(csv: string): GpuInfo | null {
  const line = csv.split(/\r?\n/).map(l => l.trim()).find(Boolean);
  if (!line) return null;
  const [name, total, free, util, temp] = line.split(',').map(s => s.trim());
  const totalVramMb = Number(total);
  const freeVramMb = Number(free);
  if (!name || !Number.isFinite(totalVramMb) || totalVramMb <= 0) return null;
  return { name, totalVramMb, freeVramMb: Number.isFinite(freeVramMb) ? freeVramMb : 0, ...(util && Number.isFinite(Number(util)) ? { utilization: Number(util) } : {}), ...(temp && Number.isFinite(Number(temp)) ? { temperature: Number(temp) } : {}) };
}

/** Waits until the card is at `below` degrees or less. An unknown temperature does not wait; `stop` ends it at once; after `maxMs` it goes on. */
export async function waitForCoolGpu(opts: { below: number; stop?: () => boolean; maxMs?: number; probe?: () => Promise<GpuInfo | null>; sleep?: (ms: number) => Promise<void> }): Promise<void> {
  const probe = opts.probe ?? detectGpuFresh; const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let waited = 0; waited < (opts.maxMs ?? 5 * 60_000) && !opts.stop?.(); waited += 2_000) {
    const t = (await probe())?.temperature; if (t === undefined || t <= opts.below) return;
    await sleep(2_000);
  }
}

/**
 * How far the GPU figures can be trusted: fresh (a recent answer, or nothing failing), stale (queries have failed or
 * hung for more than GPU_STALE_AFTER_MS since the last answer: a stuck driver), unknown (no answer has ever arrived).
 */
export function gpuStateFreshness(now = Date.now()): 'fresh' | 'stale' | 'unknown' {
  if (lastSuccessAt == null) return 'unknown';
  return lastFailed && now - lastSuccessAt > GPU_STALE_AFTER_MS ? 'stale' : 'fresh';
}

/** The last answer, unless it is stale: stale figures are never handed out as if they were current. */
function current(now: number): GpuInfo | null {
  return gpuStateFreshness(now) === 'stale' ? null : cached?.gpu ?? null;
}

/** Starts a refresh, unless one is running or the previous nvidia-smi is still alive (then: the last known answer). */
function refresh(now: number): Promise<GpuInfo | null> {
  if (inFlight) return inFlight;
  if (childAlive) return Promise.resolve(current(now));
  let q: ReturnType<GpuQuery>;
  try { q = query(timeoutMs); } catch { q = { result: Promise.resolve({ out: null, timedOut: false }), exited: Promise.resolve() }; }
  childAlive = true;
  const mine = q;
  void q.exited.catch(() => undefined).then(() => { if (q === mine) childAlive = false; });
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<{ out: null; timedOut: true }>((resolve) => { timer = setTimeout(() => resolve({ out: null, timedOut: true }), timeoutMs + 250); timer.unref?.(); });
  inFlight = Promise.race([q.result.catch(() => ({ out: null, timedOut: false })), bound])
    .finally(() => clearTimeout(timer))
    .then(({ out, timedOut }) => {
      const gpu = out == null ? null : parseNvidiaSmi(out);
      if (gpu) { lastSuccessAt = now; lastFailed = false; } else lastFailed = true;
      // A failed or timed-out query keeps the last good answer: a busy driver is not "no GPU". Only a query that
      // completed makes the state known; a timeout with nothing earlier stays unknown.
      cached = { at: now, gpu: gpu ?? cached?.gpu ?? null, known: Boolean(gpu) || (cached?.known ?? false) || !timedOut };
      return current(now);
    })
    .catch(() => current(now))
    .finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * The first NVIDIA GPU, or null when there is none, nothing is known yet, or the last figures are stale (see
 * gpuDetectionKnown, gpuStateFreshness). Never blocks:
 * returns the last answer and, when it is older than 30 s, refreshes it in the background. Warmed at Core start.
 */
export function detectGpu(now = Date.now()): GpuInfo | null {
  if (!cached || now - cached.at >= CACHE_MS) void refresh(now);
  return current(now);
}

/**
 * Awaitable form. With any earlier answer it returns that at once (refreshing behind it when stale), so a stuck driver
 * never costs a turn; only the very first call, with nothing known, waits for the bound (~4.25 s at most).
 */
export async function detectGpuAsync(now = Date.now()): Promise<GpuInfo | null> {
  if (cached) {
    if (now - cached.at >= CACHE_MS) void refresh(now);
    return current(now);
  }
  return refresh(now);
}

/**
 * A fresh reading for a caller that watches memory change (a settle-wait after an unload): bypasses the 30 s cache, still
 * bounded and still never spawns a second nvidia-smi while one is alive (then: the last known answer). Not for the hot path.
 */
export async function detectGpuFresh(): Promise<GpuInfo | null> { return refresh(Date.now()); }

/**
 * After an unload the driver returns memory over a second or two. Reads free VRAM until two consecutive readings grow by
 * less than `minGrowthMiB` (default 128), at most `maxReads` times `intervalMs` apart (10 x 500 ms). Returns the last
 * reading, or null when the GPU cannot be read (then there is nothing to wait for).
 */
export async function waitForVramSettle(opts: { probe?: () => Promise<GpuInfo | null>; sleep?: (ms: number) => Promise<void>; intervalMs?: number; maxReads?: number; minGrowthMiB?: number } = {}): Promise<GpuInfo | null> {
  const probe = opts.probe ?? detectGpuFresh;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let prev = await probe();
  if (!prev) return null;
  for (let i = 0; i < (opts.maxReads ?? 10); i++) {
    await sleep(opts.intervalMs ?? 500);
    const cur = await probe();
    if (!cur) return prev;
    const grew = cur.freeVramMb - prev.freeVramMb;
    prev = cur;
    if (grew < (opts.minGrowthMiB ?? 128)) break;
  }
  return prev;
}

/** False while no GPU query has completed (null then means "unknown", not "no GPU"). */
export function gpuDetectionKnown(): boolean { return cached?.known ?? false; }

/** Called once at Core start so the first turn already has an answer without waiting. */
export function warmGpuDetection(): void { void refresh(Date.now()); }

/** How many local-GPU workloads may run together. `KARKEDIKHA_GPU_LANES` overrides; otherwise it follows total VRAM, never below one. */
export function gpuLaneLimit(gpu: GpuInfo | null = detectGpu(), env: NodeJS.ProcessEnv = process.env): number {
  const forced = Number(env.KARKEDIKHA_GPU_LANES);
  if (Number.isInteger(forced) && forced >= 1) return forced;
  return gpu ? Math.max(1, Math.floor(gpu.totalVramMb / VRAM_PER_GPU_WORKLOAD_MB)) : 1;
}
