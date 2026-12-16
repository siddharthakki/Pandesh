/**
 * At Core shutdown the Core ends its own operation-driver children, and only when they are idle. The children here
 * are real processes (plain node) placed where the client keeps the two it spawned.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { CuaDriverClient } from '../runtime/operatorCapability';

const started: ChildProcess[] = [];
function sleeper(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  started.push(child);
  return child;
}
const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null
  ? Promise.resolve()
  : new Promise<void>((resolve) => child.once('exit', () => resolve()));
const stillRunning = async (child: ChildProcess) => { await new Promise((r) => setTimeout(r, 300)); return child.exitCode === null && child.signalCode === null; };
interface Internals { daemon?: ChildProcess; proxy?: ChildProcess; starting?: Promise<void>; pending: Map<number, { resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }> }
function client(parts: Partial<Internals> = {}): { c: CuaDriverClient; inner: Internals } {
  const c = new CuaDriverClient('C:\\does-not-matter\\cua-driver.exe');
  const inner = c as unknown as Internals;
  Object.assign(inner, parts);
  return { c, inner };
}
afterEach(() => { for (const child of started.splice(0)) { try { child.kill(); } catch { /* gone */ } } });

describe('CuaDriverClient.stopIfIdle', () => {
  it('ends both children it spawned when nothing is waiting, and only those', async () => {
    const bystander = sleeper();
    const { c, inner } = client({ daemon: sleeper(), proxy: sleeper() });
    const { daemon, proxy } = inner;
    expect(c.stopIfIdle()).toEqual({ stopped: true });
    await Promise.all([exited(daemon!), exited(proxy!)]);
    expect(inner.daemon).toBeUndefined();
    expect(inner.proxy).toBeUndefined();
    expect(await stillRunning(bystander)).toBe(true);
  });

  it('leaves both running while a call is waiting for its answer, and says so', async () => {
    const { c, inner } = client({ daemon: sleeper(), proxy: sleeper() });
    const timer = setTimeout(() => undefined, 60_000);
    inner.pending.set(1, { resolve: () => undefined, reject: () => undefined, timer });
    try {
      const result = c.stopIfIdle();
      expect(result.stopped).toBe(false);
      expect(result.reason).toContain('waiting for 1 answer');
      expect(await stillRunning(inner.daemon!)).toBe(true);
      expect(await stillRunning(inner.proxy!)).toBe(true);
    } finally { clearTimeout(timer); }
  });

  it('leaves a driver that is still starting (daemon up, proxy not yet)', async () => {
    const { c, inner } = client({ daemon: sleeper(), starting: new Promise<void>(() => undefined) });
    const result = c.stopIfIdle();
    expect(result).toEqual({ stopped: false, reason: 'the operation driver is still starting' });
    expect(await stillRunning(inner.daemon!)).toBe(true);
  });

  it('does nothing when it never started anything, or when its children already ended', async () => {
    expect(client().c.stopIfIdle()).toEqual({ stopped: false });
    const gone = sleeper();
    gone.kill();
    await exited(gone);
    expect(client({ daemon: gone, proxy: gone }).c.stopIfIdle()).toEqual({ stopped: false });
  });

  it('starts nothing again afterwards: a later call is refused before any process is spawned', async () => {
    const { c, inner } = client({ daemon: sleeper(), proxy: sleeper() });
    c.stopIfIdle();
    await expect(c.call('list_windows', {})).rejects.toThrow(/shutting down/);
    expect(inner.daemon).toBeUndefined();
  });

  it('also refuses new calls when it had to leave a busy driver running', async () => {
    const { c, inner } = client({ daemon: sleeper(), proxy: sleeper() });
    const timer = setTimeout(() => undefined, 60_000);
    inner.pending.set(1, { resolve: () => undefined, reject: () => undefined, timer });
    try {
      c.stopIfIdle();
      await expect(c.call('list_windows', {})).rejects.toThrow(/shutting down/);
    } finally { clearTimeout(timer); }
  });

  it('a second pass changes nothing', async () => {
    const { c, inner } = client({ daemon: sleeper(), proxy: sleeper() });
    const { daemon, proxy } = inner;
    expect(c.stopIfIdle().stopped).toBe(true);
    for (let i = 0; i < 200; i++) expect(c.stopIfIdle()).toEqual({ stopped: false });
    await Promise.all([exited(daemon!), exited(proxy!)]);
  });
});
