/**
 * A Kandev this Core started is recorded as owned (the cmd.exe root of its tree) and ended with Core's shutdown after its
 * identity is verified again; a Kandev that was already running is never recorded and never stopped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { recordStartedKandev, resetStartedKandev, stopStartedKandev } from '../runtime/kandev/kandevClient';
import { createPortProcessManager } from '../runtime/portManager';
import { setServiceLaunchRecorder, recordStartedChild, stopStartedChild } from '../runtime/serviceLaunches';
import type { ProcessIdentitySnapshot } from '../runtime/processOwnership';

const SPAWNED = 1_700_000_000_000;
const ROOT = 4321;
const CMD = 'C:\\Windows\\System32\\cmd.exe';
const KANDEV_CMD = `cmd.exe /c C:\\Users\\x\\.kkd-kandev\\pkg\\node_modules\\.bin\\kandev.cmd --headless --port 48442`;

function identity(over: Partial<ProcessIdentitySnapshot> = {}): ProcessIdentitySnapshot {
  return { pid: ROOT, alive: true, executablePath: CMD, creationTimeMs: SPAWNED + 4_000, commandLine: KANDEV_CMD, ...over };
}
function setup(current: () => ProcessIdentitySnapshot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kandev-own-'));
  const killFn = vi.fn(() => true);
  const manager = createPortProcessManager({ dataDir: dir, selfPid: 500, isAliveFn: () => true, identityProvider: async () => current(), killFn });
  const lines: string[] = [];
  setServiceLaunchRecorder({ manager, log: (l) => lines.push(l) });
  return { dir, manager, killFn, lines };
}
afterEach(() => { setServiceLaunchRecorder(null); resetStartedKandev(); });

describe('kandev started by this Core', () => {
  it('is recorded with its real creation time and ended on shutdown, whole tree, after identity is checked again', async () => {
    const { dir, killFn } = setup(() => identity());
    const pid = await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity() });
    expect(pid).toBe(ROOT);
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, 'process-ownership-ledger.json'), 'utf8')) as Record<string, { source: string; lifetime: string; creationTimeMs: number; executablePath: string }>;
    expect(ledger[String(ROOT)]).toMatchObject({ source: 'kandev:launcher', lifetime: 'session', creationTimeMs: SPAWNED + 4_000, executablePath: CMD });

    const line = await stopStartedKandev();
    expect(line).toContain('stopped the Kandev this Core started');
    expect(killFn).toHaveBeenCalledTimes(1);
    expect(killFn).toHaveBeenCalledWith(ROOT);
    expect(await stopStartedKandev()).toBeNull(); // nothing more to stop
  });

  it('is NOT stopped when the pid now belongs to a different process (creation time changed)', async () => {
    let now = identity();
    const { killFn } = setup(() => now);
    await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity() });
    now = identity({ creationTimeMs: SPAWNED + 3_600_000 }); // pid reused hours later
    const line = await stopStartedKandev();
    expect(line).toContain('left running');
    expect(killFn).not.toHaveBeenCalled();
  });

  it('is NOT stopped when the executable is not the recorded one', async () => {
    let now = identity();
    const { killFn } = setup(() => now);
    await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity() });
    now = identity({ executablePath: 'C:\\Users\\x\\notepad.exe' });
    expect(await stopStartedKandev()).toContain('left running');
    expect(killFn).not.toHaveBeenCalled();
  });
});

describe('kandev that was already running', () => {
  it('a process created before this launch is never recorded, so shutdown never stops it', async () => {
    const { dir, killFn } = setup(() => identity({ creationTimeMs: SPAWNED - 60_000 }));
    expect(await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity({ creationTimeMs: SPAWNED - 60_000 }) })).toBeNull();
    expect(fs.existsSync(path.join(dir, 'process-ownership-ledger.json'))).toBe(false);
    expect(await stopStartedKandev()).toBeNull();
    expect(killFn).not.toHaveBeenCalled();
  });

  it('a recorded pid that is not a kandev.cmd wrapper, or no endpoint pid, is not recorded', async () => {
    setup(() => identity());
    expect(await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity({ commandLine: 'C:\\Windows\\notepad.exe' }) })).toBeNull();
    expect(await recordStartedKandev(SPAWNED, { readRootPid: () => null, identity: async () => identity() })).toBeNull();
    expect(await recordStartedKandev(SPAWNED, { readRootPid: () => ROOT, identity: async () => identity({ alive: false }) })).toBeNull();
  });

  it('stopStartedChild refuses a pid that has no session launch record, and the recorder-less case is a plain "no"', async () => {
    const { killFn } = setup(() => identity());
    expect(await stopStartedChild(ROOT)).toMatchObject({ stopped: false });
    expect(killFn).not.toHaveBeenCalled();
    setServiceLaunchRecorder(null);
    expect(await stopStartedChild(ROOT)).toMatchObject({ stopped: false, reason: expect.stringContaining('no launch recorder') });
  });

  it('a launch recorded for another pid does not authorise stopping this one', async () => {
    const { killFn } = setup(() => identity());
    recordStartedChild({ pid: 999, executable: CMD, source: 'other', spawnedAtMs: SPAWNED, creationTimeMs: SPAWNED + 1_000 });
    expect(await stopStartedChild(ROOT)).toMatchObject({ stopped: false });
    expect(killFn).not.toHaveBeenCalled();
  });
});
