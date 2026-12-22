/**
 * Logs every stretch where this process's event loop did not run for `thresholdMs`, so a stall leaves a trace.
 *
 * With `explain`, the line also says what was running: the functions that held the thread, from V8's sampling profiler. Production
 * 2026-12-16 to 22: 113 stalls of 2 to 6.8 s with nothing in the log that says why. The profiler runs in this process (no
 * debugging port), samples every 20 ms and starts afresh every `windowMs`, so it keeps little. Function names only, no values.
 */
import * as inspector from 'node:inspector';

export interface CpuProfile {
  nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }>;
  startTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

const NATIVE = new Set(['(root)', '(program)', '(idle)', '']);

/** One sample speaks for at most this long. A longer gap means that the sampler itself did not run: the PC was starved or asleep. */
const MAX_SAMPLE_US = 250_000;
/** Below this share of the stall no function is named: a chance sample is not a cause. */
const MIN_COVERAGE = 0.25;
export const NOT_IN_PROCESS = 'nothing found in this process (the PC was busy or asleep)';

/**
 * The call chains that held the thread during the last `stallMs` of the profile, longest first: "a < b < c 82%". The percentage is of
 * the whole stall, not of the samples found. Null when too little of the stall is covered to name anything. Pure.
 */
export function explainStall(profile: CpuProfile, stallMs: number, max = 2): string | null {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const samples = profile.samples ?? []; const deltas = profile.timeDeltas ?? [];
  const end = deltas.reduce((a, b) => a + b, 0); const from = end - stallMs * 1000;
  const held = new Map<string, number>(); let at = 0; let total = 0;
  for (let i = 0; i < samples.length; i++) {
    at += deltas[i];
    if (at < from) continue;
    const chain: string[] = [];
    for (let id: number | undefined = samples[i]; id !== undefined && chain.length < 5; id = parent.get(id)) {
      const name = byId.get(id)?.callFrame.functionName ?? '';
      if (!NATIVE.has(name) && chain[chain.length - 1] !== name) chain.push(name.replace(/[^\x20-\x7e]/g, '?').slice(0, 60));
    }
    const idle = byId.get(samples[i])?.callFrame.functionName === '(idle)';
    if (idle) continue;
    const took = Math.min(MAX_SAMPLE_US, Math.max(0, deltas[i])); total += took;
    const key = chain.length ? chain.join(' < ') : 'native code';
    held.set(key, (held.get(key) ?? 0) + took);
  }
  const stall = stallMs * 1000;
  if (total < stall * MIN_COVERAGE) return null;
  return [...held].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k, v]) => `${k} ${Math.min(100, Math.round((100 * v) / stall))}%`).join('; ');
}

/** A rolling profile of this process. Null when the profiler is not available: the watch then works as before. */
function rollingProfile(): { take(): CpuProfile | null; stop(): void } | null {
  try {
    const session = new inspector.Session();
    session.connect();
    const post = (method: string, params?: object): any => { let out: any; let bad: Error | null = null; session.post(method as never, params as never, ((err: Error | null, r: unknown) => { bad = err; out = r; }) as never); if (bad) throw bad; return out; };
    post('Profiler.enable'); post('Profiler.setSamplingInterval', { interval: 20_000 }); post('Profiler.start');
    return {
      take() { try { const r = post('Profiler.stop'); post('Profiler.start'); return (r?.profile as CpuProfile) ?? null; } catch { return null; } },
      stop() { try { post('Profiler.stop'); session.disconnect(); } catch { /* already gone */ } },
    };
  } catch { return null; }
}

const PROFILER_PAUSE_MS = 200;

export function watchEventLoopStalls(log: (message: string) => void, options: { thresholdMs?: number; intervalMs?: number; label?: string; explain?: boolean; windowMs?: number } = {}): () => void {
  const interval = options.intervalMs ?? 500;
  const threshold = options.thresholdMs ?? 2_000;
  const profile = options.explain ? rollingProfile() : null;
  let last = Date.now();
  let fresh = last;
  // The profiler's own pauses are not part of the next lag, so a long one is logged by itself.
  const take = (): CpuProfile | null => {
    const from = Date.now();
    const taken = profile?.take() ?? null;
    const took = Date.now() - from;
    if (took >= PROFILER_PAUSE_MS) log(`${options.label ?? 'process'}: the freeze watch itself held the loop for ${took} ms`);
    return taken;
  };
  const timer = setInterval(() => {
    const at = Date.now();
    const lag = at - last - interval;
    if (lag >= threshold) {
      const taken = take(); fresh = at;
      let why: string | null = null;
      try { why = taken ? explainStall(taken, lag) ?? NOT_IN_PROCESS : null; } catch { /* the line below still says that it happened */ }
      log(`${options.label ?? 'process'}: event loop did not run for ${Math.round(lag)} ms (until ${new Date(at).toISOString()})${why ? `; held by ${why}` : ''}`);
    } else if (profile && at - fresh >= (options.windowMs ?? 30_000)) { take(); fresh = at; }
    last = Date.now();
  }, interval);
  timer.unref?.();
  return () => { clearInterval(timer); profile?.stop(); };
}
