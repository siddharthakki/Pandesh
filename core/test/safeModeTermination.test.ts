import { describe, expect, it, vi } from 'vitest';
import { SafeModeManager } from '../security/safeMode';
import type { ProcessIdentitySnapshot } from '../runtime/processOwnership';

describe('SAFE_MODE emergency termination', () => {
  const SPAWNED_AT = 1_700_000_000_000;

  function identity(pid: number, overrides: Partial<ProcessIdentitySnapshot> = {}): ProcessIdentitySnapshot {
    return {
      pid,
      alive: true,
      executablePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      creationTimeMs: SPAWNED_AT + 100,
      commandLine: 'powershell.exe -NoProfile -Command dir',
      ...overrides,
    };
  }

  it('terminates a tracked child whose identity still matches', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => identity(pid));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT });

    const terminated = manager.terminateAllTrackedProcesses();
    expect(terminated).toEqual([4242]);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(manager.getLastRefusedTerminations()).toHaveLength(0);
  });

  it('refuses to terminate a child whose pid was recycled', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => identity(pid, { creationTimeMs: SPAWNED_AT + 9_000_000 }));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT });

    const terminated = manager.terminateAllTrackedProcesses();
    expect(terminated).toHaveLength(0);
    expect(kill).not.toHaveBeenCalled();
    expect(manager.getLastRefusedTerminations()[0]?.reason).toMatch(/different process|creation time/i);
  });

  it('refuses to terminate a child whose identity the OS will not disclose', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => ({
      pid, alive: false, executablePath: null, creationTimeMs: null, commandLine: null,
    }));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT });

    const terminated = manager.terminateAllTrackedProcesses();
    expect(terminated).toHaveLength(0);
    expect(kill).not.toHaveBeenCalled();
    expect(manager.getLastRefusedTerminations()[0]?.reason).toMatch(/not running|identity|refus/i);
  });

  it('does not report a pid as terminated when the identity could not be read', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => ({
      pid, alive: false, executablePath: null, creationTimeMs: null, commandLine: null,
    }));
    manager.registerChildProcess(9999, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT });

    const terminated = manager.terminateAllTrackedProcesses();
    expect(terminated).not.toContain(9999);
    expect(kill).not.toHaveBeenCalled();
  });

  const silent = (pid: number): ProcessIdentitySnapshot => ({ pid, alive: true, executablePath: null, creationTimeMs: null, commandLine: null });

  it('ends its own running child although the system does not say who it is (an overloaded PC)', () => {
    const kill = vi.fn(); const asked = vi.fn(silent);
    const manager = new SafeModeManager(null, null, 'epoch-1', asked);
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT, child: { exitCode: null, signalCode: null } });
    expect(manager.terminateAllTrackedProcesses()).toEqual([4242]);
    expect(kill).toHaveBeenCalledTimes(1); expect(asked).not.toHaveBeenCalled(); expect(manager.getTrackedProcessCount()).toBe(0);
  });

  it('a child that has exited proves nothing: its number may belong to another program, so the system is asked', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => identity(pid, { creationTimeMs: SPAWNED_AT + 9_000_000 }));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT, child: { exitCode: 0, signalCode: null } });
    expect(manager.terminateAllTrackedProcesses()).toEqual([]); expect(kill).not.toHaveBeenCalled(); expect(manager.getTrackedProcessCount()).toBe(0);
  });

  it('a program nobody could identify is not forgotten: the next press of Stop asks again', () => {
    const kill = vi.fn(); let answers = false;
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => (answers ? identity(pid) : silent(pid)));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, { spawnedAtMs: SPAWNED_AT });
    expect(manager.terminateAllTrackedProcesses()).toEqual([]); expect(manager.getTrackedProcessCount()).toBe(1);
    answers = true;
    expect(manager.terminateAllTrackedProcesses()).toEqual([4242]); expect(kill).toHaveBeenCalledTimes(1);
  });

  it('uses the recorded creation time when the spawner knew it', () => {
    const kill = vi.fn();
    const manager = new SafeModeManager(null, null, 'epoch-1', (pid: number) => identity(pid, { creationTimeMs: SPAWNED_AT + 5_000 }));
    manager.registerChildProcess(4242, kill, 'powershell: dir', undefined, {
      spawnedAtMs: SPAWNED_AT,
      creationTimeMs: SPAWNED_AT + 5_000,
    });
    expect(manager.terminateAllTrackedProcesses()).toEqual([4242]);
    expect(kill).toHaveBeenCalledTimes(1);
  });
});
