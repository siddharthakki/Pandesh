/**
 * Core runtime reliability, step 4: who a registered pid or a listening port really belongs to.
 * Health is not ownership, ownership is not orphanhood, and a process-table match is a hint.
 */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createPortManagementCapabilityAdapter } from '../runtime/portManagementCapability';
import { createPortProcessManager, type PortProcessManagerOptions } from '../runtime/portManager';
import { createWindowsProcessIdentityProvider, type ProcessIdentitySnapshot } from '../runtime/processOwnership';
import { listLiveProcesses, type ProcessEntry } from '../runtime/processTree';
import { createProjectPortsController, inStartedTree } from '../runtime/projectPorts';
import type { ListeningPort } from '../runtime/software/inventory';

const EXE = 'C:\\Program Files\\Pandesh\\runtime\\node.exe';
const T = 1_700_000_000_000;
function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'pid-')); }
function identity(pid: number, overrides: Partial<ProcessIdentitySnapshot> = {}): ProcessIdentitySnapshot {
  return { pid, alive: true, executablePath: EXE, creationTimeMs: T, commandLine: 'node.exe service.js', ...overrides };
}
/** A manager whose every pid is alive and reads as `identity(pid)` unless the test says otherwise. */
function managerIn(dataDir: string, options: Partial<PortProcessManagerOptions> = {}) {
  const killFn = vi.fn(() => true);
  const manager = createPortProcessManager({ dataDir, isAliveFn: () => true, identityProvider: async (pid) => identity(pid), killFn, ...options });
  return { manager, killFn };
}
/** Registers a service and records that Pandesh started it, the way trusted code does. */
function startedByPandesh(manager: ReturnType<typeof managerIn>['manager'], name: string, pid: number, extra: { healthUrl?: string } = {}): void {
  manager.register({ name, port: 9000, pid, ownedByPandesh: true, processStartMs: T, executable: EXE, ...extra });
  manager.recordOwnership({ pid, creationTimeMs: T, executablePath: EXE, source: 'test' });
}

describe('port manager: the liveness option is used', () => {
  it('a record stays while isAliveFn says its pid runs and goes when it says it does not', () => {
    const dir = tmpDir();
    const alive = createPortProcessManager({ dataDir: dir, isAliveFn: () => true });
    alive.register({ name: 'svc', port: 9000, pid: 2_000_000_001, ownedByPandesh: true });
    expect(createPortProcessManager({ dataDir: dir, isAliveFn: () => true }).list()).toHaveLength(1);
    expect(createPortProcessManager({ dataDir: dir, isAliveFn: () => false }).list()).toHaveLength(0);
  });
});

describe('port manager: only a confirmed absence counts as not running', () => {
  function probeFailsWith(code: string | null) {
    return vi.spyOn(process, 'kill').mockImplementation(() => {
      if (code === null) return true;
      throw Object.assign(new Error(code), { code });
    });
  }

  it.each([['EPERM', 1], ['EINVAL', 1], ['ESRCH', 0]] as const)('a liveness probe that fails with %s leaves %i record(s)', (code, kept) => {
    const dir = tmpDir();
    const probe = probeFailsWith(null);
    try {
      createPortProcessManager({ dataDir: dir }).register({ name: 'svc', port: 9000, pid: 4321, ownedByPandesh: true });
      probe.mockRestore();
      const failing = probeFailsWith(code);
      try { expect(createPortProcessManager({ dataDir: dir }).list()).toHaveLength(kept); } finally { failing.mockRestore(); }
    } finally {
      probe.mockRestore();
    }
  });

  it('a registrar whose liveness probe is refused (EPERM) is not taken for gone: its service is not an orphan', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const killFn = vi.fn(() => true);
    const failing = probeFailsWith('EPERM');
    try {
      const later = createPortProcessManager({ dataDir: dir, selfPid: 600, killFn, identityProvider: async (pid) => identity(pid) });
      const cleanup = await later.cleanupOrphans({ killOrphans: true });
      expect(cleanup.notOrphans).toEqual(['voice']);
      expect(killFn).not.toHaveBeenCalled();
    } finally {
      failing.mockRestore();
    }
  });
});

describe('process identity when the OS query gives no answer', () => {
  it.runIf(process.platform === 'win32')('a failed lookup plus an unexpected probe error is "alive, unreadable": the record is kept and nothing is killed', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    // The identity query prints nothing (as one that failed or timed out does), so the provider falls back to a probe.
    const silentQuery = ((_cmd: string, _args: string[], opts: object) => spawn(process.execPath, ['-e', ''], opts)) as unknown as typeof spawn;
    const killFn = vi.fn(() => true);
    const later = createPortProcessManager({ dataDir: dir, selfPid: 600, killFn, isAliveFn: (pid) => pid !== 500, identityProvider: createWindowsProcessIdentityProvider(silentQuery) });
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }); });
    try {
      for (const killOrphans of [false, true]) {
        const cleanup = await later.cleanupOrphans({ killOrphans });
        expect(cleanup.removed, String(killOrphans)).toEqual([]);
        expect(cleanup.killed, String(killOrphans)).toEqual([]);
      }
      expect((await later.healthCheck('voice')).ownership).toBe('unverified');
    } finally {
      probe.mockRestore();
    }
    expect(killFn).not.toHaveBeenCalled();
    expect(later.get('voice')?.pid).toBe(41);
  }, 30_000);
});

describe('process identity where no identity query exists', () => {
  it('off Windows the default provider reports "alive, identity unreadable" instead of inventing a creation time and executable', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      const provider = createWindowsProcessIdentityProvider(() => { throw new Error('no query may be started here'); });
      expect(await provider(process.pid)).toEqual({ pid: process.pid, alive: true, executablePath: null, creationTimeMs: null, commandLine: null });
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });
});

describe('port manager: health is what can be observed, ownership is a separate answer', () => {
  it('a live pid with no ownership record is not marked stopped: its health address decides, ownership is reported unverified', async () => {
    const { manager } = managerIn(tmpDir(), { fetchFn: async () => ({ ok: true, status: 200 }) });
    manager.register({ name: 'svc', port: 9000, pid: 41, ownedByPandesh: true, healthUrl: 'http://127.0.0.1:9000/health' });
    expect(await manager.healthCheck('svc')).toEqual({ healthy: true, ownership: 'unverified' });
    expect(manager.get('svc')?.status).toBe('healthy');
  });

  it('a live pid with no ownership record and no health address is unknown, not stopped and not healthy', async () => {
    const { manager } = managerIn(tmpDir());
    manager.register({ name: 'svc', port: 9000, pid: 41, ownedByPandesh: true });
    const health = await manager.healthCheck('svc');
    expect(health.healthy).toBe(false);
    expect(health.ownership).toBe('unverified');
    expect(health.reason).toMatch(/could not be confirmed/);
    expect(manager.get('svc')?.status).toBe('unknown');
  });

  it('a live pid whose identity cannot be read is not marked stopped either', async () => {
    const { manager } = managerIn(tmpDir(), { identityProvider: async (pid) => identity(pid, { creationTimeMs: null, executablePath: null }) });
    startedByPandesh(manager, 'svc', 41);
    const health = await manager.healthCheck('svc');
    expect(health.ownership).toBe('unverified');
    expect(manager.get('svc')?.status).toBe('unknown');
  });

  it('a pid proven to be a different process now is reported stopped, even with a health address that answers', async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, status: 200 }));
    const { manager } = managerIn(tmpDir(), { fetchFn, identityProvider: async (pid) => identity(pid, { creationTimeMs: T + 3_600_000 }) });
    startedByPandesh(manager, 'svc', 41, { healthUrl: 'http://127.0.0.1:9000/health' });
    expect(await manager.healthCheck('svc')).toEqual({ healthy: false, reason: 'PID reused by a different process' });
    expect(manager.get('svc')?.status).toBe('stopped');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('the pid confirmed as the started process is healthy without a health address', async () => {
    const { manager } = managerIn(tmpDir());
    startedByPandesh(manager, 'svc', 41);
    expect(await manager.healthCheck('svc')).toEqual({ healthy: true, ownership: 'verified' });
  });

  it('the running Core checking its own record does not look itself up; the ownership record it wrote at boot is the proof', async () => {
    const identityProvider = vi.fn(async (pid: number) => identity(pid, { creationTimeMs: T + 3_600_000 }));
    const { manager } = managerIn(tmpDir(), { selfPid: 500, identityProvider, fetchFn: async () => ({ ok: true, status: 200 }) });
    manager.register({ name: 'karkeDikha-core', port: 9000, pid: 500, ownedByPandesh: true, executable: EXE, processStartMs: T, healthUrl: 'http://127.0.0.1:9000/v1/health' });
    manager.recordOwnership({ pid: 500, creationTimeMs: T, executablePath: EXE, source: 'core:boot' });
    expect(await manager.healthCheck('karkeDikha-core')).toEqual({ healthy: true, ownership: 'verified' });
    expect(identityProvider).not.toHaveBeenCalled();
  });

  it('with the real boot record present, only the Core own registration is verified; another row naming the Core pid is not', async () => {
    const { manager } = managerIn(tmpDir(), { selfPid: 500, fetchFn: async () => ({ ok: true, status: 200 }) });
    // What core/index.ts does at boot: register with the real start time and executable, then record ownership.
    manager.register({ name: 'karkeDikha-core', port: 9000, pid: 500, ownedByPandesh: true, executable: EXE, processStartMs: T, healthUrl: 'http://127.0.0.1:9000/v1/health' });
    manager.recordOwnership({ pid: 500, creationTimeMs: T, executablePath: EXE, source: 'core:boot' });
    // What the model-reachable tool can do: another name, the same pid, no start time.
    manager.register({ name: 'something-else', port: 9001, pid: 500, ownedByPandesh: true, executable: EXE, healthUrl: 'http://127.0.0.1:9001/health' });
    manager.register({ name: 'wrong-start', port: 9002, pid: 500, ownedByPandesh: true, executable: EXE, processStartMs: T + 60_000, healthUrl: 'http://127.0.0.1:9002/health' });
    manager.register({ name: 'wrong-exe', port: 9003, pid: 500, ownedByPandesh: true, executable: 'C:\\other\\tool.exe', processStartMs: T, healthUrl: 'http://127.0.0.1:9003/health' });
    expect(await manager.healthCheck('karkeDikha-core')).toEqual({ healthy: true, ownership: 'verified' });
    for (const name of ['something-else', 'wrong-start', 'wrong-exe']) {
      expect(await manager.healthCheck(name), name).toEqual({ healthy: true, ownership: 'unverified' });
      expect((await manager.stopOwned(name)).stopped, name).toBe(false);
    }
  });

  it('a boot record copied from another profile does not verify the Core registration', async () => {
    const dir = tmpDir();
    const { manager } = managerIn(dir, { selfPid: 500 });
    manager.register({ name: 'karkeDikha-core', port: 9000, pid: 500, ownedByPandesh: true, executable: EXE, processStartMs: T });
    manager.recordOwnership({ pid: 500, creationTimeMs: T, executablePath: EXE, source: 'core:boot' });
    const ledgerFile = path.join(dir, 'process-ownership-ledger.json');
    const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8')) as Record<string, { dataDir?: string }>;
    for (const entry of Object.values(ledger)) entry.dataDir = path.join(os.tmpdir(), 'another-profile');
    fs.writeFileSync(ledgerFile, JSON.stringify(ledger));
    expect((await manager.healthCheck('karkeDikha-core')).ownership).toBe('unverified');
  });

  it('a registration that merely names the running Core pid is a claim: unverified without the boot ownership record', async () => {
    const { manager } = managerIn(tmpDir(), { selfPid: 500 });
    manager.register({ name: 'claims-to-be-core', port: 9000, pid: 500, ownedByPandesh: true });
    const health = await manager.healthCheck('claims-to-be-core');
    expect(health).toMatchObject({ healthy: false, ownership: 'unverified' });
    expect(manager.get('claims-to-be-core')?.status).toBe('unknown');
  });

  it('the tool output says whether ownership was confirmed instead of repeating the registered claim', async () => {
    const { manager } = managerIn(tmpDir(), { fetchFn: async () => ({ ok: true, status: 200 }) });
    manager.register({ name: 'claimed', port: 9000, pid: 41, ownedByPandesh: true, healthUrl: 'http://127.0.0.1:9000/health' });
    startedByPandesh(manager, 'started', 42, { healthUrl: 'http://127.0.0.1:9001/health' });
    const adapter = createPortManagementCapabilityAdapter({ manager });
    const call = (name: string, args: Record<string, unknown> = {}) => adapter.run({ id: "c1", name, arguments: args } as never, {} as never);
    expect((await call('port_service_health', { serviceName: 'claimed' })).output).toMatch(/healthy \(not confirmed as a process Pandesh started/);
    expect((await call('port_service_health', { serviceName: 'started' })).output).toMatch(/healthy \(confirmed as the process Pandesh started\)/);
    const setup = (await call('port_check_setup')).output;
    expect(setup).toMatch(/- claimed: .*not confirmed/);
    expect(setup).not.toMatch(/owned=true/);
  });

  it('a record without a pid is still judged by its health address alone', async () => {
    const { manager } = managerIn(tmpDir(), { fetchFn: async () => ({ ok: false, status: 503 }) });
    manager.register({ name: 'svc', port: 9000, pid: null, ownedByPandesh: false, healthUrl: 'http://127.0.0.1:9000/health' });
    expect(await manager.healthCheck('svc')).toEqual({ healthy: false, reason: 'health endpoint returned 503' });
  });

  it('a service registered again while its check was running is not overwritten by the old result', async () => {
    const dir = tmpDir();
    const other = createPortProcessManager({ dataDir: dir, isAliveFn: () => true, now: () => T + 5000 });
    const { manager } = managerIn(dir, {
      identityProvider: async (pid) => {
        other.register({ name: 'svc', port: 9001, pid: 77, ownedByPandesh: true });
        return identity(pid, { creationTimeMs: T + 3_600_000 });
      },
    });
    startedByPandesh(manager, 'svc', 41);
    expect((await manager.healthCheck('svc')).healthy).toBe(false);
    expect(manager.get('svc')).toMatchObject({ pid: 77, port: 9001, status: 'starting', lastError: null });
  });
});

describe('port manager: being ours is not being orphaned', () => {
  it('never stops or cleans up the process it runs in, however well its ownership is proven', async () => {
    const { manager, killFn } = managerIn(tmpDir(), { selfPid: 500 });
    startedByPandesh(manager, 'karkeDikha-core', 500);
    const stop = await manager.stopOwned('karkeDikha-core');
    expect(stop.stopped).toBe(false);
    expect(stop.reason).toMatch(/running Core itself/);
    const cleanup = await manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.kept).toEqual(['karkeDikha-core']);
    expect(cleanup.killed).toEqual([]);
    expect(killFn).not.toHaveBeenCalled();
    expect(manager.get('karkeDikha-core')?.pid).toBe(500);
  });

  it('another process (the host) may still stop a stuck Core through the ownership boundary', async () => {
    const dir = tmpDir();
    const core = managerIn(dir, { selfPid: 500 });
    startedByPandesh(core.manager, 'karkeDikha-core', 500);
    const host = managerIn(dir, { selfPid: 600 });
    expect(await host.manager.stopOwned('karkeDikha-core')).toEqual({ stopped: true });
    expect(host.killFn).toHaveBeenCalledWith(500);
  });

  it('a proven service that this Core registered is in use, not an orphan: kill requested, nothing killed', async () => {
    const { manager, killFn } = managerIn(tmpDir(), { selfPid: 500 });
    startedByPandesh(manager, 'voice', 41);
    const cleanup = await manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.notOrphans).toEqual(['voice']);
    expect(cleanup.killed).toEqual([]);
    expect(killFn).not.toHaveBeenCalled();
    expect(manager.get('voice')?.pid).toBe(41);
  });

  it('a proven service whose registering Core is still running elsewhere is not an orphan', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const later = managerIn(dir, { selfPid: 600, isAliveFn: () => true });
    const cleanup = await later.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.notOrphans).toEqual(['voice']);
    expect(later.killFn).not.toHaveBeenCalled();
  });

  it('a record that does not say who registered it (older build) gives no orphan evidence', async () => {
    const dir = tmpDir();
    const { manager, killFn } = managerIn(dir, { selfPid: 600 });
    startedByPandesh(manager, 'voice', 41);
    const file = path.join(dir, 'port-manager-registry.json');
    const records = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
    for (const r of records) delete r.registeredByPid;
    fs.writeFileSync(file, JSON.stringify(records));
    const cleanup = await manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.notOrphans).toEqual(['voice']);
    expect(killFn).not.toHaveBeenCalled();
  });

  it('a proven service whose registering Core is gone is an orphan and is ended when asked', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const later = managerIn(dir, { selfPid: 600, isAliveFn: (pid) => pid !== 500 });
    const cleanup = await later.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.killed).toEqual(['voice']);
    expect(later.killFn).toHaveBeenCalledWith(41);
    expect(later.manager.get('voice')).toBeUndefined();
  });

  it('the same live service registered again by a new Core while the kill was being verified is not killed', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const newCore = managerIn(dir, { selfPid: 700 });
    let lookups = 0;
    const later = managerIn(dir, {
      selfPid: 600,
      isAliveFn: (pid) => pid !== 500,
      identityProvider: async (pid) => {
        lookups += 1;
        // First lookup: cleanup's own check. Second: the boundary's, just before the kill. A new Core adopts the service then.
        if (lookups === 2) startedByPandesh(newCore.manager, 'voice', 41);
        return identity(pid);
      },
    });
    const cleanup = await later.manager.cleanupOrphans({ killOrphans: true });
    expect(lookups).toBe(2);
    expect(later.killFn).not.toHaveBeenCalled();
    expect(cleanup.killed).toEqual([]);
    expect(cleanup.notOrphans).toEqual(['voice']);
    expect(later.manager.get('voice')).toMatchObject({ pid: 41, registeredByPid: 700 });
  });

  it('a registrar that turns out to be running at the moment of the kill stops the kill', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    let registrarSeemsGone = true;
    const later = managerIn(dir, {
      selfPid: 600,
      isAliveFn: (pid) => pid !== 500 || !registrarSeemsGone,
      identityProvider: async (pid) => { registrarSeemsGone = false; return identity(pid); },
    });
    registrarSeemsGone = true;
    const first = await later.manager.cleanupOrphans({ killOrphans: true });
    expect(later.killFn).not.toHaveBeenCalled();
    expect(first.killed).toEqual([]);
    expect(later.manager.get('voice')?.pid).toBe(41);
  });

  it('an orphan is left alone unless a kill was asked for', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const later = managerIn(dir, { selfPid: 600, isAliveFn: (pid) => pid !== 500 });
    const cleanup = await later.manager.cleanupOrphans();
    expect(cleanup.kept).toEqual(['voice']);
    expect(later.killFn).not.toHaveBeenCalled();
  });

  it('an orphaned record with no ownership record is refused, never killed, and kept', async () => {
    const dir = tmpDir();
    managerIn(dir, { selfPid: 500 }).manager.register({ name: 'claimed', port: 9000, pid: 41, ownedByPandesh: true });
    const later = managerIn(dir, { selfPid: 600, isAliveFn: (pid) => pid !== 500 });
    const cleanup = await later.manager.cleanupOrphans({ killOrphans: true });
    expect(cleanup.refused).toEqual(['claimed']);
    expect(later.killFn).not.toHaveBeenCalled();
    expect(later.manager.get('claimed')?.pid).toBe(41);
  });

  it('a record whose pid is proven to be another process now is removed without killing that process', async () => {
    const dir = tmpDir();
    startedByPandesh(managerIn(dir, { selfPid: 500 }).manager, 'voice', 41);
    const later = managerIn(dir, { selfPid: 600, isAliveFn: (pid) => pid !== 500, identityProvider: async (pid) => identity(pid, { creationTimeMs: T + 3_600_000 }) });
    for (const killOrphans of [false, true]) {
      const cleanup = await later.manager.cleanupOrphans({ killOrphans });
      expect(cleanup.killed).toEqual([]);
      expect(later.killFn).not.toHaveBeenCalled();
    }
    expect(later.manager.get('voice')).toBeUndefined();
  });

  it('a service registered while the cleanup was checking others is kept', async () => {
    const dir = tmpDir();
    const other = createPortProcessManager({ dataDir: dir, isAliveFn: () => true });
    const { manager } = managerIn(dir, {
      selfPid: 600,
      identityProvider: async (pid) => {
        if (!other.get('late')) other.register({ name: 'late', port: 9009, pid: 88, ownedByPandesh: false });
        return identity(pid, { creationTimeMs: T + 3_600_000 });
      },
    });
    startedByPandesh(manager, 'voice', 41);
    await manager.cleanupOrphans();
    expect(manager.list().map((r) => r.name)).toEqual(['late']);
  });
});

describe('project ports: is the listener in the tree Pandesh started', () => {
  const row = (pid: number, parentPid: number, createdMs?: number): ProcessEntry => ({ pid, parentPid, ...(createdMs === undefined ? {} : { createdMs }) });
  // launcher 10 (created 100) -> 11 (200) -> listener 12 (300); 99 is unrelated.
  const table = [row(1, 0, 1), row(10, 1, 100), row(11, 10, 200), row(12, 11, 300), row(99, 1, 150)];

  it('the started process itself, its child and its grandchild are in the tree', () => {
    expect(inStartedTree(10, 10, [])).toBe(true);
    expect(inStartedTree(10, 11, table)).toBe(true);
    expect(inStartedTree(10, 12, table)).toBe(true);
  });

  it('an unrelated process and an ancestor of the started process are not', () => {
    expect(inStartedTree(10, 99, table)).toBe(false);
    expect(inStartedTree(10, 1, table)).toBe(false);
  });

  it('the started process missing from the table means no, even if something names it as parent', () => {
    expect(inStartedTree(10, 11, table.filter((e) => e.pid !== 10))).toBe(false);
  });

  it('a process older than its "parent" was not started by it: the parent pid was reused', () => {
    expect(inStartedTree(10, 11, [row(10, 1, 500), row(11, 10, 200)])).toBe(false);
    expect(inStartedTree(10, 12, [row(10, 1, 100), row(11, 10, 400), row(12, 11, 300)])).toBe(false);
  });

  it('a missing creation time, a pid listed twice or a parent loop is "cannot tell", which is no', () => {
    expect(inStartedTree(10, 11, [row(10, 1, 100), row(11, 10)])).toBe(false);
    expect(inStartedTree(10, 11, [row(10, 1), row(11, 10, 200)])).toBe(false);
    expect(inStartedTree(10, 11, [row(10, 1, 100), row(11, 10, 200), row(11, 7, 200)])).toBe(false);
    expect(inStartedTree(10, 21, [row(10, 1, 100), row(20, 21, 200), row(21, 20, 200)])).toBe(false);
  });

  it.runIf(process.platform === 'win32')('real processes: a launcher this test starts, and the child it starts', async (ctx) => {
    // The child's code lives in a file: cmd.exe would read ">" in inline code as a redirect.
    const script = path.join(tmpDir(), 'wait.js');
    fs.writeFileSync(script, 'setTimeout(function () {}, 20000);');
    const launcher = spawn('cmd.exe', ['/c', process.execPath, script], { stdio: 'ignore', windowsHide: true });
    let child: ProcessEntry | undefined;
    try {
      let rows: ProcessEntry[] = [];
      // Bounded by time, not by attempts: one read of the process table can take seconds on a loaded machine.
      const deadline = Date.now() + 40_000;
      const reads: string[] = [];
      while (!child && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250));
        const t0 = Date.now();
        rows = await listLiveProcesses();
        reads.push(`${rows.length} rows in ${Date.now() - t0} ms`);
        child = rows.find((e) => e.parentPid === launcher.pid);
      }
      // A machine that cannot read its process table within the product's limit (the hosted CI runner: 0 rows after 5 s,
      // every read) gives this test nothing to check. Skipped there, visibly; the product then answers "cannot tell".
      if (rows.length === 0) { ctx.skip(); return; }
      expect(child, `the launcher started a child (process table reads: ${reads.join('; ')})`).toBeDefined();
      expect(rows.find((e) => e.pid === launcher.pid)?.createdMs).toBeGreaterThan(Date.now() - 60_000);
      expect(inStartedTree(launcher.pid as number, (child as ProcessEntry).pid, rows)).toBe(true);
      expect(inStartedTree(launcher.pid as number, process.pid, rows)).toBe(false);
    } finally {
      if (child) { try { process.kill(child.pid); } catch { /* already gone */ } }
      launcher.kill();
    }
  }, 60_000);
});

describe('project ports: a service started through a launcher', () => {
  const LAUNCHER = 'C:\\tools\\launcher.exe';
  const PORT = 4100;
  const listener = (pid: number): ListeningPort => ({ port: PORT, address: '127.0.0.1', pid, processName: 'python.exe', executablePath: null, pandeshService: null, windowsService: null });
  // launcher 4242 -> listener 4300; 9999 is someone else.
  const table: ProcessEntry[] = [{ pid: 4242, parentPid: 1, createdMs: T }, { pid: 4300, parentPid: 4242, createdMs: T + 800 }, { pid: 9999, parentPid: 1, createdMs: T - 5000 }];

  function setup(options: { listeners: () => ListeningPort[]; identityOf?: (pid: number) => ProcessIdentitySnapshot; alive?: (pid: number) => boolean }) {
    const dataDir = tmpDir();
    const folder = tmpDir();
    const spawnFn = vi.fn(() => ({ pid: 4242 } as unknown as ChildProcess));
    const listProcesses = vi.fn(async () => table);
    const killFn = vi.fn(() => true);
    const manager = createPortProcessManager({
      dataDir, killFn, selfPid: 500,
      isAliveFn: options.alive ?? (() => true),
      identityProvider: async (pid) => (options.identityOf ?? ((p) => identity(p, { executablePath: LAUNCHER })))(pid),
    });
    const controller = createProjectPortsController({ dataDir, manager, now: () => T, spawnFn, listProcesses, listListeners: async () => options.listeners() });
    const configure = () => controller.configure({ label: 'Voice Studio', folder, kind: 'inference', preferredPort: PORT, launchCommand: { command: LAUNCHER, args: ['run'] } });
    return { controller, manager, spawnFn, listProcesses, killFn, configure };
  }

  it('the launcher child on the port: Start succeeds, the list says running, a second Start says already running', async () => {
    let listeners: ListeningPort[] = [];
    const s = setup({ listeners: () => listeners });
    const workload = await s.configure();
    s.spawnFn.mockImplementationOnce(() => { listeners = [listener(4300)]; return { pid: 4242 } as unknown as ChildProcess; });
    expect(await s.controller.start(workload.id)).toEqual({ started: true, port: PORT });
    expect((await s.controller.list())[0].status).toBe('running');
    expect(await s.controller.start(workload.id)).toEqual({ started: true, port: PORT, reason: 'already running' });
    expect(s.spawnFn).toHaveBeenCalledTimes(1);
  });

  it('a tree match is only a hint: when the started process cannot be confirmed, Start does not claim it is running', async () => {
    let confirmed = true;
    let listeners: ListeningPort[] = [];
    const s = setup({ listeners: () => listeners, identityOf: (pid) => identity(pid, { executablePath: LAUNCHER, creationTimeMs: confirmed ? T : T + 3_600_000 }) });
    const workload = await s.configure();
    s.spawnFn.mockImplementationOnce(() => { listeners = [listener(4300)]; return { pid: 4242 } as unknown as ChildProcess; });
    await s.controller.start(workload.id);
    confirmed = false; // the launcher pid now belongs to another process
    const again = await s.controller.start(workload.id);
    expect(again.started).toBe(false);
    expect(again.reason).toMatch(/already in use/);
    expect(s.spawnFn).toHaveBeenCalledTimes(1);
  });

  it('someone else on the port after Start: refused, and the started process stays recorded so it can be stopped', async () => {
    let listeners: ListeningPort[] = [];
    const s = setup({ listeners: () => listeners });
    const workload = await s.configure();
    s.spawnFn.mockImplementationOnce(() => { listeners = [listener(9999)]; return { pid: 4242 } as unknown as ChildProcess; });
    const started = await s.controller.start(workload.id);
    expect(started.started).toBe(false);
    expect(started.reason).toMatch(/pid 9999/);
    expect(s.manager.get(`project-port:${workload.id}`)?.pid).toBe(4242);
    expect((await s.controller.list())[0].status).toBe('conflict');
    expect(await s.controller.stop(workload.id)).toEqual({ stopped: true });
    expect(s.killFn).toHaveBeenCalledWith(4242);
    expect(s.killFn).not.toHaveBeenCalledWith(9999);
  });

  it('a second Start while the first is still coming up starts nothing and keeps the first record', async () => {
    const s = setup({ listeners: () => [] });
    const workload = await s.configure();
    expect((await s.controller.start(workload.id)).reason).toBe('started; no listener observed yet');
    const before = s.manager.get(`project-port:${workload.id}`);
    expect(await s.controller.start(workload.id)).toEqual({ started: true, port: PORT, reason: 'already started; no listener observed yet' });
    expect(s.spawnFn).toHaveBeenCalledTimes(1);
    expect(s.manager.get(`project-port:${workload.id}`)).toEqual(before);
  });

  it('an earlier start whose process is gone does not block a new Start', async () => {
    let alive = true;
    const s = setup({ listeners: () => [], alive: () => alive });
    const workload = await s.configure();
    await s.controller.start(workload.id);
    alive = false;
    s.spawnFn.mockImplementationOnce(() => { alive = true; return { pid: 4343 } as unknown as ChildProcess; });
    expect((await s.controller.start(workload.id)).started).toBe(true);
    expect(s.manager.get(`project-port:${workload.id}`)?.pid).toBe(4343);
  });

  it('an earlier start that is alive but cannot be confirmed is not started over: Stop first', async () => {
    let readable = true;
    const s = setup({ listeners: () => [], identityOf: (pid) => identity(pid, readable ? { executablePath: LAUNCHER } : { executablePath: null, creationTimeMs: null }) });
    const workload = await s.configure();
    await s.controller.start(workload.id);
    readable = false;
    const again = await s.controller.start(workload.id);
    expect(again.started).toBe(false);
    expect(again.reason).toMatch(/earlier start .* pid 4242/);
    expect(s.spawnFn).toHaveBeenCalledTimes(1);
  });

  it('the process table is read only when a listener is not the started pid itself', async () => {
    let listeners: ListeningPort[] = [];
    const s = setup({ listeners: () => listeners });
    const workload = await s.configure();
    await s.controller.list();
    s.spawnFn.mockImplementationOnce(() => { listeners = [listener(4242)]; return { pid: 4242 } as unknown as ChildProcess; });
    await s.controller.start(workload.id);
    await s.controller.list();
    expect(s.listProcesses).not.toHaveBeenCalled();
    listeners = [listener(4300)];
    await s.controller.list();
    expect(s.listProcesses).toHaveBeenCalledTimes(1);
  });
});

describe('project ports: a started service is not blocked by its own output', () => {
  it('a real child that writes 2 MB and exits does exit: nobody reads its output, so it must not be a pipe', async () => {
    const dataDir = tmpDir();
    const folder = tmpDir();
    const writer = "const line='x'.repeat(1024)+'\\n';let n=0;const go=()=>{while(n<2048){n++;if(!process.stdout.write(line)){process.stdout.once('drain',go);return;}}};go();";
    const manager = createPortProcessManager({ dataDir });
    const controller = createProjectPortsController({ dataDir, manager, listListeners: async () => [] });
    const workload = await controller.configure({ label: 'chatty', folder, kind: 'dev', preferredPort: 4100, launchCommand: { command: process.execPath, args: ['-e', writer] } });
    const started = await controller.start(workload.id);
    expect(started.started).toBe(true);
    const pid = manager.get(`project-port:${workload.id}`)?.pid as number;
    const running = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const deadline = Date.now() + 10_000;
    while (running() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const stillRunning = running();
    if (stillRunning) { try { process.kill(pid); } catch { /* gone */ } }
    expect(stillRunning).toBe(false);
  }, 20_000);
});
