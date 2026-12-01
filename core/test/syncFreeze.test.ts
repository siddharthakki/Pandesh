/**
 * The loop must never freeze on a GPU query, and a freeze that happens anyway must be reported while it lasts
 * (observe-mode hang, 2026-12-01).
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectGpu, detectGpuAsync, gpuLaneLimit, parseNvidiaSmi, setGpuQueryForTests } from '../runtime/hardwareCapacity';
import { startFrozenLoopWatchdog } from '../runtime/frozenLoopWatchdog';

const CSV = 'NVIDIA GeForce RTX 3090, 24576, 21000\n';
const NEVER = new Promise<never>(() => { /* a driver-stuck nvidia-smi */ });

/** Longest gap between 10 ms ticks while `during` runs: how long the loop was blocked. */
async function maxLoopGap<T>(during: () => Promise<T>): Promise<{ value: T; gapMs: number }> {
  let last = Date.now(); let gap = 0;
  const t = setInterval(() => { const n = Date.now(); gap = Math.max(gap, n - last); last = n; }, 10);
  try { const value = await during(); return { value, gapMs: gap }; } finally { clearInterval(t); }
}

afterEach(() => setGpuQueryForTests(null));

describe('GPU detection never blocks the event loop', () => {
  it('a query that never returns: detectGpu answers at once, detectGpuAsync within the bound, the loop keeps running', async () => {
    let calls = 0;
    setGpuQueryForTests(() => { calls += 1; return NEVER; }, 200);
    const started = Date.now();
    expect(detectGpu()).toBeNull(); // nothing known yet; returned immediately
    expect(Date.now() - started).toBeLessThan(50);
    const { value, gapMs } = await maxLoopGap(() => detectGpuAsync());
    expect(value).toBeNull();
    expect(gapMs).toBeLessThan(150); // the loop ran throughout the 450 ms wait
    expect(calls).toBe(1);
  });

  it('a stuck query is never joined by a second one, and callers keep getting the last known answer', async () => {
    let calls = 0;
    let answer: ((v: string | null) => void) | undefined;
    setGpuQueryForTests(() => { calls += 1; return calls === 1 ? Promise.resolve(CSV) : new Promise((r) => { answer = r; }); }, 100);
    const now = Date.now();
    expect((await detectGpuAsync(now))?.totalVramMb).toBe(24_576);
    // 31 s later the cache is stale; the second query hangs.
    for (let i = 0; i < 20; i += 1) expect(detectGpu(now + 31_000 + i)?.totalVramMb).toBe(24_576);
    expect((await detectGpuAsync(now + 31_500))?.totalVramMb).toBe(24_576);
    expect(calls).toBe(2); // one stuck query, not twenty
    answer?.(null);
  });

  it('a failed query keeps the last good answer (a busy driver is not "no GPU")', async () => {
    let n = 0;
    setGpuQueryForTests(async () => (n++ === 0 ? CSV : null), 100);
    const now = Date.now();
    expect((await detectGpuAsync(now))?.name).toMatch(/3090/);
    expect((await detectGpuAsync(now + 31_000))?.name).toMatch(/3090/);
    expect(gpuLaneLimit(await detectGpuAsync(now + 31_000), {})).toBe(1);
  });

  it('parses the nvidia-smi line as before', () => {
    expect(parseNvidiaSmi(CSV)).toEqual({ name: 'NVIDIA GeForce RTX 3090', totalVramMb: 24_576, freeVramMb: 21_000 });
    expect(parseNvidiaSmi('')).toBeNull();
  });
});

describe('a frozen loop is reported while it is frozen', () => {
  it('logs FROZEN during a synchronous block (not only after), names the blocking child, and logs the resume', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeze-'));
    const file = path.join(dir, 'core.log');
    const fd = fs.openSync(file, 'a');
    const stop = startFrozenLoopWatchdog({ thresholdMs: 400, checkMs: 100, repeatMs: 60_000, logFd: fd, label: 'core', listChildren: true });
    try {
      await new Promise((r) => setTimeout(r, 300)); // worker up, heartbeat flowing
      // The suspected mechanism: a synchronous child holding the loop (here a node that sleeps 6 s).
      const blockStart = Date.now();
      spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 6000)', '--', '--token=hunter2-not-for-logs', 'Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eHF1dXg='], { windowsHide: true });
      const blockEnd = Date.now();
      await new Promise((r) => setTimeout(r, 400)); // let the resume line land
      const text = fs.readFileSync(file, 'utf8');
      const frozen = text.split('\n').find((l) => l.includes('event loop FROZEN'));
      expect(frozen).toBeTruthy();
      const at = Date.parse(/\[karkedikha-core ([^\]]+)\]/.exec(frozen!)![1]);
      expect(at).toBeGreaterThanOrEqual(blockStart);
      expect(at).toBeLessThan(blockEnd); // written WHILE the loop was blocked
      expect(text).toMatch(/children while frozen: .*node/i); // the blocking child is named
      expect(text).toMatch(/event loop resumed after \d+ ms frozen/);
      // The worker writes outside the main thread's redaction: secret-looking arguments are masked.
      expect(text).not.toMatch(/hunter2-not-for-logs|Zm9vYmFyYmF6/);
      expect(text).toMatch(/\[redacted\]/);
    } finally {
      stop(); fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('a healthy loop writes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freeze-'));
    const file = path.join(dir, 'core.log');
    const fd = fs.openSync(file, 'a');
    const stop = startFrozenLoopWatchdog({ thresholdMs: 400, checkMs: 100, logFd: fd, listChildren: false });
    try {
      await new Promise((r) => setTimeout(r, 1_500));
      expect(fs.readFileSync(file, 'utf8')).toBe('');
    } finally { stop(); fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
