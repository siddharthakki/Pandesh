import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { explainStall, NOT_IN_PROCESS, watchEventLoopStalls, type CpuProfile } from '../runtime/eventLoopWatch';

const node = (id: number, functionName: string, children: number[] = []) => ({ id, callFrame: { functionName, url: '', lineNumber: 0 }, children });
const profile = (samples: number[], ms = 100): CpuProfile => ({
  startTime: 0, samples, timeDeltas: samples.map(() => ms * 1000),
  nodes: [node(1, '(root)', [2, 3, 6]), node(2, '(idle)'), node(3, 'tick', [4, 5]), node(4, 'readAll'), node(5, 'parse'), node(6, '(program)')],
});

describe('explainStall', () => {
  it('names the chains that held the thread, longest first', () => {
    expect(explainStall(profile([4, 4, 4, 5]), 400)).toBe('readAll < tick 75%; parse < tick 25%');
  });
  it('counts only the stall itself, and no idle time', () => {
    expect(explainStall(profile([5, 5, 5, 5, 2, 4, 4]), 250)).toBe('readAll < tick 80%');
  });
  it('does not blame a chance sample when the PC was starved or asleep', () => {
    const p = profile([4, 4]); p.timeDeltas = [100_000, 10_000_000];
    expect(explainStall(p, 10_000)).toBeNull();
  });
  it('keeps odd characters in a function name out of the log', () => {
    const p = profile([4, 4]); p.nodes[3].callFrame.functionName = 'bad\nname';
    expect(explainStall(p, 200)).toBe('bad?name < tick 100%');
  });
  it('says native code where no function is known, and nothing where nothing ran', () => {
    expect(explainStall(profile([6, 6]), 200)).toBe('native code 100%');
    expect(explainStall(profile([2, 2]), 200)).toBeNull();
    expect(explainStall({ nodes: [], startTime: 0 }, 200)).toBeNull();
  });
});

describe('watchEventLoopStalls', () => {
  let stop = () => {};
  afterEach(() => stop());
  const stalled = async (hold: () => void, explain: boolean) => {
    const lines: string[] = [];
    stop = watchEventLoopStalls((l) => lines.push(l), { thresholdMs: 200, intervalMs: 20, label: 'core', explain });
    await new Promise((r) => setTimeout(r, 80));
    hold();
    await new Promise((r) => setTimeout(r, 80));
    return lines;
  };
  function busyLoopForTest() { const end = Date.now() + 400; let n = 0; while (Date.now() < end) n += Math.sqrt(n + 1); return n; }
  function waitForChildForTest() { spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},400)'], { windowsHide: true }); }

  it('names a function that computes too long', async () => {
    const lines = await stalled(busyLoopForTest, true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^core: event loop did not run for \d+ ms .*; held by .*busyLoopForTest/);
  });
  it('names a function that waits for a child process', async () => {
    expect((await stalled(waitForChildForTest, true)).join()).toMatch(/held by .*waitForChildForTest/);
  });
  it('still writes one line, with a reason, when the clock jumps (the PC slept)', async () => {
    const lines: string[] = []; const real = Date.now;
    try {
      stop = watchEventLoopStalls((l) => lines.push(l), { thresholdMs: 5_000, intervalMs: 20, explain: true });
      await new Promise((r) => setTimeout(r, 60));
      Date.now = () => real() + 60_000;
      await new Promise((r) => setTimeout(r, 200));
    } finally { Date.now = real; }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(NOT_IN_PROCESS);
  });
  it('without explain the line is the old one', async () => {
    expect((await stalled(busyLoopForTest, false)).join()).toMatch(/did not run for \d+ ms \(until [^)]+\)$/);
  });
});
