/**
 * The wake-word worker is a child process that takes time to start. One that finishes starting after the wake word
 * was turned off, or after the session was disposed, is stopped and never handed to the caller that asked for it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopSession } from '../src/host/desktopSession';
import { OpenWakeWordEngine } from '../src/host/desktopWakeWord';

interface FakeEngine { name: string; dispose: ReturnType<typeof vi.fn>; pushInt16: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn> }
function fakeEngine(name: string): FakeEngine {
  return { name, dispose: vi.fn(), reset: vi.fn(), pushInt16: vi.fn(async () => ({ score: 0, detected: false, at: '' })) };
}
/** Each create() call waits until the test finishes it. */
function deferredCreates() {
  const pending: Array<(engine: FakeEngine) => void> = [];
  vi.spyOn(OpenWakeWordEngine, 'create').mockImplementation(() => new Promise((resolve) => { pending.push(resolve as unknown as (engine: FakeEngine) => void); }));
  return pending;
}
interface Internal { wakeEngine: FakeEngine | null; wakeEnabled: boolean; wakeEpoch: number; ensureWakeEngine(): Promise<FakeEngine | null> }
function session(): { host: DesktopSession; internal: Internal } {
  const host = new DesktopSession({ productRoot: process.cwd(), dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'wake-')) });
  return { host, internal: host as unknown as Internal };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('wake engine: a start that finishes late', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('disposed while the engine is starting: the engine is stopped when it arrives and the caller gets none', async () => {
    const creates = deferredCreates();
    const { host, internal } = session();
    const asked = internal.ensureWakeEngine();
    await settle();
    host.dispose();
    const a = fakeEngine('a');
    creates[0](a);
    expect(await asked).toBeNull();
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(internal.wakeEngine).toBeNull();
    expect(internal.wakeEnabled).toBe(false);
  });

  it('turned off and on again while A starts, B finishes first: the earlier caller gets nothing, A is stopped, B stays', async () => {
    const creates = deferredCreates();
    const { internal } = session();
    const first = internal.ensureWakeEngine();
    await settle();
    internal.wakeEpoch += 1; // what turning the wake word off does
    const second = internal.ensureWakeEngine();
    await settle();
    const a = fakeEngine('a');
    const b = fakeEngine('b');
    creates[1](b);
    expect(await second).toBe(b);
    creates[0](a);
    expect(await first).toBeNull();
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(b.dispose).not.toHaveBeenCalled();
    expect(internal.wakeEngine).toBe(b);
  });

  it('two calls in the same state: one engine is kept, the other is stopped, both callers get the kept one', async () => {
    const creates = deferredCreates();
    const { internal } = session();
    const first = internal.ensureWakeEngine();
    const second = internal.ensureWakeEngine();
    await settle();
    const a = fakeEngine('a');
    const b = fakeEngine('b');
    creates[0](a);
    creates[1](b);
    expect(await first).toBe(a);
    expect(await second).toBe(a);
    expect(b.dispose).toHaveBeenCalledTimes(1);
    expect(a.dispose).not.toHaveBeenCalled();
  });
});
