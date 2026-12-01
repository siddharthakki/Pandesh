/**
 * The loop must never freeze on a GPU query, and a freeze that happens anyway must be reported while it lasts
 * (observe-mode hang, 2026-12-01).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectGpu, detectGpuAsync, gpuDetectionKnown, gpuLaneLimit, gpuStateFreshness, parseNvidiaSmi, setGpuQueryForTests, type GpuQuery } from '../runtime/hardwareCapacity';
import { listingEnvironment, startFrozenLoopWatchdog, startFrozenLoopWatchdogSafely } from '../runtime/frozenLoopWatchdog';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

const CSV = 'NVIDIA GeForce RTX 3090, 24576, 21000\n';
const NEVER = new Promise<never>(() => { /* never settles */ });

/**
 * A fake nvidia-smi child, shaped like production's: the answer settles by itself within the bound (an answer, or
 * "timed out"), while `exited` resolves only when the child really closes, which a driver-stuck one does not.
 */
function child(answer: { out: string | null; timedOut: boolean } | 'never', exits: boolean): ReturnType<GpuQuery> & { exit: () => void } {
  let exit = () => {};
  const exited = exits ? Promise.resolve() : new Promise<void>((r) => { exit = r; });
  return { result: answer === 'never' ? NEVER : Promise.resolve(answer), exited, exit: () => exit() };
}

/** Longest gap between 10 ms ticks while `during` runs: how long the loop was blocked. */
async function maxLoopGap<T>(during: () => Promise<T>): Promise<{ value: T; gapMs: number }> {
  let last = Date.now(); let gap = 0;
  const t = setInterval(() => { const n = Date.now(); gap = Math.max(gap, n - last); last = n; }, 10);
  try { const value = await during(); return { value, gapMs: gap }; } finally { clearInterval(t); }
}

afterEach(() => setGpuQueryForTests(null));

describe('GPU detection never blocks the event loop', () => {
  it('a query that never answers: detectGpu answers at once, the first detectGpuAsync within the bound, the loop keeps running; the state is unknown', async () => {
    let calls = 0;
    setGpuQueryForTests(() => { calls += 1; return child('never', false); }, 200);
    const started = Date.now();
    expect(detectGpu()).toBeNull(); // nothing known yet; returned immediately
    expect(Date.now() - started).toBeLessThan(50);
    const { value, gapMs } = await maxLoopGap(() => detectGpuAsync());
    expect(value).toBeNull();
    expect(gapMs).toBeLessThan(150); // the loop ran throughout the 450 ms wait
    expect(calls).toBe(1);
    expect(gpuDetectionKnown()).toBe(false); // a timeout is "unknown", never "no GPU"
  });

  it('a child that keeps running after its answer timed out is never joined: no new nvidia-smi until it EXITS', async () => {
    const spawned: Array<ReturnType<typeof child>> = [];
    setGpuQueryForTests(() => {
      // First: answers and exits. Then: a driver-stuck child, whose answer times out but which does not exit.
      const c = spawned.length === 0 ? child({ out: CSV, timedOut: false }, true) : child({ out: null, timedOut: true }, false);
      spawned.push(c); return c;
    }, 100);
    const t0 = Date.now();
    expect((await detectGpuAsync(t0))?.totalVramMb).toBe(24_576);
    await detectGpuAsync(t0 + 31_000); // stale: starts the stuck child (answered from cache)
    await new Promise((r) => setTimeout(r, 400)); // its answer times out; the child keeps running
    // Two minutes of stale periods with the child still alive: not one more nvidia-smi. Past 60 s without an answer the
    // old figures are stale and no longer handed out.
    for (let i = 2; i <= 5; i += 1) {
      expect(detectGpu(t0 + i * 31_000)).toBeNull();
      expect(await detectGpuAsync(t0 + i * 31_000 + 1)).toBeNull();
      expect(gpuStateFreshness(t0 + i * 31_000)).toBe('stale');
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(spawned).toHaveLength(2);
    spawned[1].exit(); // the driver lets it go
    await new Promise((r) => setTimeout(r, 20));
    detectGpu(t0 + 7 * 31_000);
    expect(spawned).toHaveLength(3); // only now a new query starts
  });

  it('with any earlier answer, detectGpuAsync answers at once while a stuck refresh runs (a stuck driver never costs a turn)', async () => {
    let n = 0;
    setGpuQueryForTests(() => (n++ === 0 ? child({ out: CSV, timedOut: false }, true) : child('never', false)), 2_000);
    const t0 = Date.now();
    await detectGpuAsync(t0);
    const started = Date.now();
    expect((await detectGpuAsync(t0 + 31_000))?.name).toMatch(/3090/);
    expect(Date.now() - started).toBeLessThan(50);
  });

  it('a failed query keeps the last good answer; a completed failure with nothing earlier is "no GPU", known', async () => {
    let n = 0;
    setGpuQueryForTests(() => (n++ === 0 ? child({ out: CSV, timedOut: false }, true) : child({ out: null, timedOut: false }, true)), 100);
    const t0 = Date.now();
    expect((await detectGpuAsync(t0))?.name).toMatch(/3090/);
    detectGpu(t0 + 31_000);
    await new Promise((r) => setTimeout(r, 20));
    expect((await detectGpuAsync(t0 + 31_001))?.name).toMatch(/3090/);
    expect(gpuLaneLimit(await detectGpuAsync(t0 + 31_002), {})).toBe(1);

    setGpuQueryForTests(() => child({ out: null, timedOut: false }, true), 100); // e.g. no nvidia-smi on this PC
    expect(await detectGpuAsync()).toBeNull();
    expect(gpuDetectionKnown()).toBe(true);
  });

  it('figures go stale after 60 s without an answer while queries fail: never handed out as current, fresh again on an answer', async () => {
    let n = 0;
    setGpuQueryForTests(() => (n++ === 0 || n > 4 ? child({ out: CSV, timedOut: false }, true) : child({ out: null, timedOut: true }, true)), 100);
    const t0 = Date.now();
    expect(gpuStateFreshness(t0)).toBe('unknown');
    expect((await detectGpuAsync(t0))?.name).toMatch(/3090/);
    expect(gpuStateFreshness(t0)).toBe('fresh');
    detectGpu(t0 + 31_000); await new Promise((r) => setTimeout(r, 200)); // fails; still within 60 s of the answer
    expect(gpuStateFreshness(t0 + 31_000)).toBe('fresh');
    expect(detectGpu(t0 + 31_000)?.name).toMatch(/3090/);
    detectGpu(t0 + 62_000); await new Promise((r) => setTimeout(r, 200)); // fails again, 62 s after the last answer
    expect(gpuStateFreshness(t0 + 62_000)).toBe('stale');
    expect(detectGpu(t0 + 62_000)).toBeNull(); // the old numbers are not authoritative
    expect(await detectGpuAsync(t0 + 62_001)).toBeNull();
    for (const t of [t0 + 93_000, t0 + 124_000]) { detectGpu(t); await new Promise((r) => setTimeout(r, 200)); } // an answer arrives
    expect(gpuStateFreshness(t0 + 124_000)).toBe('fresh');
    expect(detectGpu(t0 + 124_000)?.name).toMatch(/3090/);
  });

  it('parses the nvidia-smi line as before', () => {
    expect(parseNvidiaSmi(CSV)).toEqual({ name: 'NVIDIA GeForce RTX 3090', totalVramMb: 24_576, freeVramMb: 21_000 });
    expect(parseNvidiaSmi('')).toBeNull();
  });
});

const withLog = async (run: (fd: number, file: string) => Promise<void>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeze-'));
  const file = path.join(dir, 'core.log');
  const fd = fs.openSync(file, 'a');
  try { await run(fd, file); } finally { fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }); }
};

describe('a frozen loop is reported while it is frozen (worker thread: its own thread, isolate and event loop)', () => {
  it('logs FROZEN during a synchronous block (not only after), names the blocking child, masks secrets, keeps paths, logs the resume', async () => {
    await withLog(async (fd, file) => {
      const stop = startFrozenLoopWatchdog({ thresholdMs: 400, checkMs: 100, repeatMs: 60_000, logFd: fd, label: 'core', listChildren: true });
      try {
        await new Promise((r) => setTimeout(r, 300)); // worker up, heartbeat flowing
        // The suspected mechanism: a synchronous child holding the loop. It holds it until the worker has written the
        // child listing (a cold PowerShell + CIM query can take longer than a fixed sleep on CI runners), at most 40 s.
        // A script file keeps the child's command line short, and the evidence arguments come before the (long, on CI) log
        // path, so they fit the listing's 300-char per-line cap.
        const holder = path.join(path.dirname(file), 'hold.js');
        fs.writeFileSync(holder, `const fs=require('fs');const f=process.argv[process.argv.length-1];const end=Date.now()+40000;`
          + `const t=setInterval(()=>{let s='';try{s=fs.readFileSync(f,'utf8');}catch{}if(s.includes('children while frozen')||Date.now()>end){clearInterval(t);}},100);`);
        const blockStart = Date.now();
        spawnSync(process.execPath, [holder, '--token=hunter2-not-for-logs', 'Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eHF1dXg0=', 'C:/data/models/blobs/abcdefghij0123456789abcdefghij0123', file], { windowsHide: true });
        const blockEnd = Date.now();
        await new Promise((r) => setTimeout(r, 400)); // let the resume line land
        const text = fs.readFileSync(file, 'utf8');
        const frozen = text.split('\n').find((l) => l.includes('event loop FROZEN'));
        expect(frozen).toBeTruthy();
        const at = Date.parse(/\[karkedikha-core ([^\]]+)\]/.exec(frozen!)![1]);
        expect(at).toBeGreaterThanOrEqual(blockStart);
        expect(at).toBeLessThan(blockEnd); // written WHILE the main loop was blocked
        const children = text.split('\n').find((l) => l.includes('children while frozen'))!;
        expect(children).toMatch(/node/i); // the blocking child is named
        expect(children).not.toMatch(/Get-CimInstance/); // the listing's own process is left out
        expect(text).toMatch(/event loop resumed after \d+ ms frozen/);
        // The worker writes outside the main thread's redaction: secret-looking arguments are masked, paths are not.
        expect(text).not.toMatch(/hunter2-not-for-logs|Zm9vYmFyYmF6/);
        expect(text).toMatch(/\[redacted\]/);
        expect(text).toContain('C:/data/models/blobs/abcdefghij0123456789abcdefghij0123');
      } finally { stop(); }
    });
  }, 60_000);

  it('a suspended process (sleep/resume: both threads stopped, the clock jumped an hour) is not reported as a freeze', async () => {
    await withLog(async (fd, file) => {
      const clockSab = new SharedArrayBuffer(8);
      const clock = new BigInt64Array(clockSab);
      Atomics.store(clock, 0, 1_000_000_000_000n);
      const stop = startFrozenLoopWatchdog({ thresholdMs: 400, checkMs: 100, logFd: fd, listChildren: true, testClock: clockSab });
      try {
        await new Promise((r) => setTimeout(r, 500));
        Atomics.add(clock, 0, 3_600_000_000_000n); // one hour passes for both threads at once
        // After the resume the worker runs first: the main thread has not renewed its heartbeat yet (held here for
        // 600 ms, several worker checks). Without the suspend check this reads as "FROZEN for 3,600,000 ms".
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
        await new Promise((r) => setTimeout(r, 500));
        expect(fs.readFileSync(file, 'utf8')).toBe('');
      } finally { stop(); }
    });
  });

  it('a healthy loop writes nothing', async () => {
    await withLog(async (fd, file) => {
      const stop = startFrozenLoopWatchdog({ thresholdMs: 2_000, checkMs: 250, logFd: fd, listChildren: false });
      try {
        await new Promise((r) => setTimeout(r, 3_000));
        expect(fs.readFileSync(file, 'utf8')).toBe('');
      } finally { stop(); }
    });
  });

  it('when a worker cannot be created, Core logs one line and runs on without the watchdog', () => {
    const lines: string[] = [];
    const stop = startFrozenLoopWatchdogSafely((m) => lines.push(m), {}, () => { throw new Error('ERR_WORKER_INIT_FAILED'); });
    expect(stop).toBeUndefined();
    expect(lines).toEqual(['frozen-loop watchdog not started: ERR_WORKER_INIT_FAILED']);
  });
});

describe('the child listing environment', () => {
  it('is the sanctioned runners\' allowlist plus PSModuleAnalysisCachePath only: no secret under any name', () => {
    const env = listingEnvironment({
      SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32', TEMP: 'C:\\Temp', SOME_RUNNER_SETTING: '1', PSModuleAnalysisCachePath: 'C:\\cache\\ModuleAnalysisCache',
      KARKEDIKHA_CORE_TOKEN: 'secret', GITHUB_TOKEN: 'secret', OPENAI_API_KEY: 'secret', FOO_SECRET: 'secret', UNEXPECTED_NAME: 'secret',
    });
    expect(env).toEqual({ ...createSanitizedChildEnvironment({ SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32', TEMP: 'C:\\Temp' }), PSModuleAnalysisCachePath: 'C:\\cache\\ModuleAnalysisCache' });
    expect(listingEnvironment({ PATH: 'C:\\Windows\\System32' }).PSModuleAnalysisCachePath).toBeUndefined(); // only when set
    for (const k of ['KARKEDIKHA_CORE_TOKEN', 'GITHUB_TOKEN', 'OPENAI_API_KEY', 'FOO_SECRET', 'UNEXPECTED_NAME', 'SOME_RUNNER_SETTING']) expect(env[k]).toBeUndefined();
  });
});
