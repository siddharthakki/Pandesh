/**
 * Core runtime reliability, step 3a: every service Pandesh starts carries a recorded lifetime.
 * A session service left running by an earlier Core is taken over by the next one, never duplicated and never
 * stopped by force. A persistent service is not an orphan. A record with no lifetime is left exactly as it was.
 */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { createPortProcessManager, type PortProcessManagerOptions } from '../runtime/portManager';
import { createProcessOwnershipBoundary, createProcessOwnershipLedger, type ProcessIdentitySnapshot, type ProcessLifetime } from '../runtime/processOwnership';
import { createProjectPortsController } from '../runtime/projectPorts';

const EXE = 'C:\\Program Files\\Pandesh\\runtime\\node.exe';
const T = 1_700_000_000_000;
const OLD_CORE = 500;
const NEW_CORE = 600;
function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'life-')); }
function identity(pid: number, overrides: Partial<ProcessIdentitySnapshot> = {}): ProcessIdentitySnapshot {
  return { pid, alive: true, executablePath: EXE, creationTimeMs: T, commandLine: 'node.exe service.js', ...overrides };
}
function core(dataDir: string, selfPid: number, options: Partial<PortProcessManagerOptions> = {}) {
  const killFn = vi.fn(() => true);
  const manager = createPortProcessManager({ dataDir, selfPid, isAliveFn: () => true, identityProvider: async (pid) => identity(pid), killFn, ...options });
  return { manager, killFn };
}
function start(manager: ReturnType<typeof core>['manager'], name: string, pid: number, lifetime?: ProcessLifetime): void {
  manager.register({ name, port: 9000 + pid, pid, ownedByPandesh: true, processStartMs: T, executable: EXE });
  manager.recordOwnership({ pid, creationTimeMs: T, executablePath: EXE, source: 'test', ...(lifetime ? { lifetime } : {}) });
}
/** The old Core is gone; every other pid runs. */
const oldCoreGone = (pid: number) => pid !== OLD_CORE;
const registrarOf = (dataDir: string, name: string) =>
  (JSON.parse(fs.readFileSync(path.join(dataDir, 'port-manager-registry.json'), 'utf8')) as Array<{ name: string; registeredByPid?: number }>).find((r) => r.name === name)?.registeredByPid;

describe('lifetime is recorded with the launch', () => {
  it('the ledger keeps the lifetime trusted code recorded, and leaves it out when none was given', () => {
    const dir = tmpDir();
    const { manager } = core(dir, OLD_CORE);
    start(manager, 'voice', 41, 'session');
    start(manager, 'old', 42);
    const ledger = JSON.parse(fs.readFileSync(path.join(dir, 'process-ownership-ledger.json'), 'utf8')) as Record<string, { lifetime?: string }>;
    expect(ledger['41'].lifetime).toBe('session');
    expect('lifetime' in ledger['42']).toBe(false);
  });

  it('a service started from the ports screen is recorded as a session service', async () => {
    const dir = tmpDir();
    const { manager } = core(dir, OLD_CORE);
    const controller = createProjectPortsController({
      dataDir: dir, manager, now: () => T,
      spawnFn: vi.fn(() => ({ pid: 4242 } as unknown as ChildProcess)),
      listProcesses: async () => [], listListeners: async () => [],
    });
    const workload = await controller.configure({ label: 'Voice Studio', folder: tmpDir(), kind: 'inference', preferredPort: 4100, launchCommand: { command: EXE, args: ['run'] } });
    expect((await controller.start(workload.id)).started).toBe(true);
    expect(manager.sessionServices().map((s) => s.pid)).toEqual([4242]);
  });

  it('session services lists only running session services: not persistent, not unrecorded, not the Core itself, not a dead one', () => {
    const dir = tmpDir();
    const { manager } = core(dir, OLD_CORE, { isAliveFn: (pid) => pid !== 44 });
    start(manager, 'voice', 41, 'session');
    start(manager, 'kandev', 42, 'persistent');
    start(manager, 'old', 43);
    start(manager, 'dead', 44, 'session');
    start(manager, 'self', OLD_CORE, 'session');
    manager.register({ name: 'claimed', port: 9100, pid: 45, ownedByPandesh: true });
    expect(manager.sessionServices()).toEqual([{ name: 'voice', port: 9041, pid: 41 }]);
  });

  it('a lifetime written by another profile or another owner is not evidence of one', () => {
    const dir = tmpDir();
    const { manager } = core(dir, OLD_CORE);
    start(manager, 'voice', 41, 'session');
    const ledgerPath = path.join(dir, 'process-ownership-ledger.json');
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as Record<string, { dataDir?: string }>;
    ledger['41'].dataDir = tmpDir();
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
    expect(core(dir, OLD_CORE).manager.sessionServices()).toEqual([]);
  });
});

describe('after a restart: the next Core takes over the session services the earlier one left running', () => {
  it('earlier Core gone, process confirmed: the service becomes this Core\'s, nothing is killed or started', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    expect(await next.manager.reclaimSessionServices()).toEqual({ reclaimed: ['voice'], left: [] });
    expect(registrarOf(dir, 'voice')).toBe(NEW_CORE);
    expect(next.killFn).not.toHaveBeenCalled();
  });

  it('taken over means no longer an orphan: cleanup with kill leaves it running, even if Start is never pressed again', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    await next.manager.reclaimSessionServices();
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.kept).toEqual(['voice']);
    expect(cleanup.killed).toEqual([]);
    expect(next.killFn).not.toHaveBeenCalled();
  });

  it('cleanup with kill that runs before the take-over has finished still leaves the session service running', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.kept).toEqual(['voice']);
    expect(next.killFn).not.toHaveBeenCalled();
    expect((await next.manager.reclaimSessionServices()).reclaimed).toEqual(['voice']);
    expect((await next.manager.stopOwned('voice')).stopped).toBe(true);
  });

  it('run a hundred times and across another construction with nothing changed: one take-over, then nothing is written', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const writes: string[] = [];
    const writeFileFn = (file: string, content: string) => { writes.push(file); fs.writeFileSync(file, content); };
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone, writeFileFn });
    expect((await next.manager.reclaimSessionServices()).reclaimed).toEqual(['voice']);
    const again = core(dir, NEW_CORE, { isAliveFn: oldCoreGone, writeFileFn });
    writes.length = 0;
    for (let i = 0; i < 100; i++) {
      expect(await next.manager.reclaimSessionServices()).toEqual({ reclaimed: [], left: [] });
      expect(await again.manager.reclaimSessionServices()).toEqual({ reclaimed: [], left: [] });
    }
    expect(writes).toEqual([]);
  });

  it('the registry cannot be written: not reported as taken over, the earlier registrar stays, and the reason says so', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    let failWrites = false;
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone, writeFileFn: (file, content) => { if (failWrites && file.endsWith('port-manager-registry.json')) throw new Error('disk full'); fs.writeFileSync(file, content); } });
    failWrites = true;
    expect(await next.manager.reclaimSessionServices()).toEqual({ reclaimed: [], left: [{ name: 'voice', reason: 'the take-over could not be saved' }] });
    expect(registrarOf(dir, 'voice')).toBe(OLD_CORE);
    expect(next.manager.get('voice')?.registeredByPid).toBe(OLD_CORE);
    failWrites = false;
    expect((await next.manager.reclaimSessionServices()).reclaimed).toEqual(['voice']);
  });

  it('listing session services writes nothing', () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const writes: string[] = [];
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone, writeFileFn: (file, content) => { writes.push(file); fs.writeFileSync(file, content); } });
    writes.length = 0;
    for (let i = 0; i < 100; i++) expect(next.manager.sessionServices()).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  it('the earlier Core still runs (or cannot be confirmed gone): left alone, with the reason', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE);
    const r = await next.manager.reclaimSessionServices();
    expect(r.reclaimed).toEqual([]);
    expect(r.left).toEqual([{ name: 'voice', reason: 'the Core that registered it is not confirmed gone' }]);
    expect(registrarOf(dir, 'voice')).toBe(OLD_CORE);
  });

  it('the pid now belongs to another process: not taken over', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone, identityProvider: async (pid) => identity(pid, { creationTimeMs: T + 60_000 }) });
    const r = await next.manager.reclaimSessionServices();
    expect(r.reclaimed).toEqual([]);
    expect(r.left.map((l) => l.name)).toEqual(['voice']);
    expect(registrarOf(dir, 'voice')).toBe(OLD_CORE);
  });

  it('persistent services and records with no lifetime are not taken over', async () => {
    const dir = tmpDir();
    const old = core(dir, OLD_CORE).manager;
    start(old, 'kandev', 42, 'persistent');
    start(old, 'old', 43);
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    expect(await next.manager.reclaimSessionServices()).toEqual({ reclaimed: [], left: [] });
    expect(registrarOf(dir, 'kandev')).toBe(OLD_CORE);
    expect(registrarOf(dir, 'old')).toBe(OLD_CORE);
  });

  it('the service is registered again while its identity is being read: the new registration is not touched', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'voice', 41, 'session');
    const other = core(dir, 700, { isAliveFn: oldCoreGone }).manager;
    const next = core(dir, NEW_CORE, {
      isAliveFn: oldCoreGone,
      identityProvider: async (pid) => {
        other.register({ name: 'voice', port: 9041, pid: 41, ownedByPandesh: true, processStartMs: T, executable: EXE });
        return identity(pid);
      },
    });
    const r = await next.manager.reclaimSessionServices();
    expect(r.reclaimed).toEqual([]);
    expect(r.left).toEqual([{ name: 'voice', reason: 'the registration changed while it was being checked' }]);
    expect(registrarOf(dir, 'voice')).toBe(700);
  });

  it('the service is made persistent while its identity is being read: not taken over', async () => {
    const dir = tmpDir();
    const old = core(dir, OLD_CORE).manager;
    start(old, 'voice', 41, 'session');
    const next = core(dir, NEW_CORE, {
      isAliveFn: oldCoreGone,
      identityProvider: async (pid) => {
        old.recordOwnership({ pid: 41, creationTimeMs: T, executablePath: EXE, source: 'test', lifetime: 'persistent' });
        return identity(pid);
      },
    });
    expect((await next.manager.reclaimSessionServices()).reclaimed).toEqual([]);
    expect(registrarOf(dir, 'voice')).toBe(OLD_CORE);
  });
});

describe('orphan cleanup and lifetimes', () => {
  /** A Core whose ledger reads go through `readFileFn`, so a test can make them fail. */
  function coreWithLedgerReads(dir: string, readFileFn: (file: string) => string, identityProvider: (pid: number) => Promise<ProcessIdentitySnapshot>) {
    const ownerToken = core(dir, NEW_CORE).manager.ownershipToken;
    const ownershipBoundary = createProcessOwnershipBoundary({ dataDir: dir, ownerToken, identityProvider, ledger: createProcessOwnershipLedger({ dataDir: dir, readFileFn }) });
    return core(dir, NEW_CORE, { isAliveFn: oldCoreGone, ownershipBoundary });
  }
  const real = (file: string) => fs.readFileSync(file, 'utf8');

  it.each(['session', 'persistent'] as const)('a %s service is not killed when ledger reads fail now and then, whichever reads fail', async (lifetime) => {
    // Every pattern of failing reads over the first six ledger reads of one sweep.
    for (let pattern = 0; pattern < 64; pattern++) {
      const dir = tmpDir();
      start(core(dir, OLD_CORE).manager, 'svc', 42, lifetime);
      let reads = 0;
      const next = coreWithLedgerReads(dir, (file) => { if ((pattern >> reads++) & 1) throw new Error('read failed'); return real(file); }, async (pid) => identity(pid));
      const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
      expect(next.killFn, `pattern ${pattern}`).not.toHaveBeenCalled();
      expect(cleanup.killed).toEqual([]);
    }
  });

  it('a record with no lifetime is not killed when its launch record cannot be read at the kill', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'old', 43);
    let identityReads = 0;
    let failing = false;
    // The entry is verified, then becomes unreadable during the second identity read, just before the kill.
    const next = coreWithLedgerReads(dir, (file) => { if (failing) throw new Error('read failed'); return real(file); },
      async (pid) => { if (++identityReads === 2) setTimeout(() => { failing = true; }, 0); await new Promise((r) => setTimeout(r, 5)); return identity(pid); });
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(identityReads).toBe(2);
    expect(next.killFn).not.toHaveBeenCalled();
    expect(cleanup.killed).toEqual([]);
  });

  it('a launch record that is removed or rewritten during the second identity read stops the kill', async () => {
    for (const change of ['removed', 'rewritten'] as const) {
      const dir = tmpDir();
      const old = core(dir, OLD_CORE).manager;
      start(old, 'old', 43);
      const ledgerPath = path.join(dir, 'process-ownership-ledger.json');
      let reads = 0;
      const next = core(dir, NEW_CORE, {
        isAliveFn: oldCoreGone,
        identityProvider: async (pid) => {
          if (++reads === 2) {
            if (change === 'removed') fs.writeFileSync(ledgerPath, '{}');
            else old.recordOwnership({ pid: 43, creationTimeMs: T, executablePath: EXE, source: 'another launch' });
          }
          return identity(pid);
        },
      });
      const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
      expect(next.killFn, change).not.toHaveBeenCalled();
      expect(cleanup.killed).toEqual([]);
    }
  });

  it('a lifetime this build does not know is kept', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'svc', 42, 'forever' as ProcessLifetime);
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    expect((await next.manager.cleanupOrphans({ killOrphans: true })).kept).toEqual(['svc']);
    expect(next.killFn).not.toHaveBeenCalled();
  });

  it('a persistent service whose Core is gone is not an orphan: kept, not killed', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'kandev', 42, 'persistent');
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.kept).toEqual(['kandev']);
    expect(cleanup.killed).toEqual([]);
    expect(next.killFn).not.toHaveBeenCalled();
  });

  it('a service that becomes persistent while its identity is being read is not killed', async () => {
    const dir = tmpDir();
    const old = core(dir, OLD_CORE).manager;
    start(old, 'svc', 42, 'task');
    let reads = 0;
    const next = core(dir, NEW_CORE, {
      isAliveFn: oldCoreGone,
      identityProvider: async (pid) => {
        if (++reads === 2) old.recordOwnership({ pid: 42, creationTimeMs: T, executablePath: EXE, source: 'test', lifetime: 'persistent' });
        return identity(pid);
      },
    });
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(next.killFn).not.toHaveBeenCalled();
    expect(cleanup.killed).toEqual([]);
  });

  it('a record with no lifetime behaves as before this change: an explicit cleanup with kill still ends a proven orphan', async () => {
    const dir = tmpDir();
    start(core(dir, OLD_CORE).manager, 'old', 43);
    const next = core(dir, NEW_CORE, { isAliveFn: oldCoreGone });
    const cleanup = await next.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.killed).toEqual(['old']);
    expect(next.killFn).toHaveBeenCalledWith(43);
  });
});
