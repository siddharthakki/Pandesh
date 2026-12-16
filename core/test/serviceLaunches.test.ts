/**
 * Core runtime reliability, step 3b slice 2: the helper processes the Core starts outside the workload list are
 * recorded. A private helper gets a launch record and no port row. A service on a reusable port gets a port row only
 * when that port is seen held by the process that was started. Recording never decides whether a start succeeded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { createPortProcessManager, type PortProcessManagerOptions } from '../runtime/portManager';
import type { ProcessIdentitySnapshot } from '../runtime/processOwnership';
import { createProjectPortsController } from '../runtime/projectPorts';
import { publishStartedService, recordStartedChild, setServiceLaunchRecorder, type ServiceLaunchRecorder } from '../runtime/serviceLaunches';

const EXE = 'C:\\Tools\\hermes\\hermes.exe';
const T = 1_700_000_000_000;
const CORE = 500;
function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'launches-')); }
function identity(pid: number): ProcessIdentitySnapshot { return { pid, alive: true, executablePath: EXE, creationTimeMs: T, commandLine: 'hermes gateway run' }; }
function setup(options: { listeners?: Array<{ port: number; pid: number }>; processes?: Array<{ pid: number; parentPid: number; createdMs?: number }>; manager?: Partial<PortProcessManagerOptions> } = {}) {
  const dir = tmpDir();
  const manager = createPortProcessManager({ dataDir: dir, selfPid: CORE, isAliveFn: () => true, identityProvider: async (pid) => identity(pid), killFn: vi.fn(() => true), ...options.manager });
  const lines: string[] = [];
  const recorder: ServiceLaunchRecorder = { manager, log: (l) => lines.push(l), listeners: async () => options.listeners ?? [], processes: async () => options.processes ?? [] };
  setServiceLaunchRecorder(recorder);
  const ledger = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'process-ownership-ledger.json'), 'utf8')) as Record<string, { source: string; lifetime?: string; spawnedAtMs: number | null; executablePath: string | null }>; } catch { return {}; } };
  return { dir, manager, lines, ledger };
}
const child = (pid: number | undefined, source = 'hermes:gateway') => ({ pid, executable: EXE, source, spawnedAtMs: T });
afterEach(() => setServiceLaunchRecorder(null));

describe('a private helper: launch record only', () => {
  it('is written to the ledger as a session launch with its source, executable and spawn time, and gets no port row', () => {
    const { manager, ledger, lines } = setup();
    expect(recordStartedChild(child(71, 'operator:cua-driver-daemon'))).toBe(true);
    expect(recordStartedChild(child(72, 'operator:cua-driver-proxy'))).toBe(true);
    expect(ledger()['71']).toMatchObject({ source: 'operator:cua-driver-daemon', lifetime: 'session', spawnedAtMs: T, executablePath: EXE });
    expect(ledger()['72']).toMatchObject({ source: 'operator:cua-driver-proxy', lifetime: 'session' });
    expect(manager.list()).toEqual([]);
    expect(manager.sessionServices()).toEqual([]); // nothing a later Core would take over
    expect(lines).toEqual([]);
  });

  it('does nothing and reports false when no recorder was set', () => {
    setServiceLaunchRecorder(null);
    expect(recordStartedChild(child(71))).toBe(false);
  });

  it('a start without a process id is reported and not recorded', () => {
    const { ledger, lines } = setup();
    expect(recordStartedChild(child(undefined))).toBe(false);
    expect(ledger()).toEqual({});
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('no process id');
  });

  it('a ledger that cannot be written is "not recorded", never an exception', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'process-ownership-ledger.json')); // a directory where the ledger file belongs
    const manager = createPortProcessManager({ dataDir: dir, selfPid: CORE, isAliveFn: () => true, identityProvider: async (pid) => identity(pid) });
    const lines: string[] = [];
    setServiceLaunchRecorder({ manager, log: (l) => lines.push(l), listeners: async () => [{ port: 8642, pid: 71 }], processes: async () => [] });
    expect(recordStartedChild(child(71))).toBe(false);
    expect(lines.join('\n')).toContain('could not be written');
  });

  it('a recorder that throws does not reach the starter', () => {
    const lines: string[] = [];
    setServiceLaunchRecorder({ manager: { recordOwnership: () => { throw new Error('disk gone'); }, register: vi.fn(), get: vi.fn(), verifyOwned: vi.fn() } as never, log: (l) => lines.push(l) });
    expect(recordStartedChild(child(71))).toBe(false);
    expect(lines[0]).toContain('disk gone');
  });
});

describe('a service on a reusable port: listed only when the port is seen held by what was started', () => {
  it('the started process holds the port: recorded and listed, so a later Core can take it over', async () => {
    const { manager, ledger } = setup({ listeners: [{ port: 8642, pid: 71 }] });
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: 8642 })).toBe('registered');
    expect(ledger()['71']).toMatchObject({ source: 'hermes:gateway', lifetime: 'session' });
    expect(manager.get('hermes-gateway')).toMatchObject({ pid: 71, port: 8642, ownedByPandesh: true });
    expect(manager.sessionServices()).toEqual([{ name: 'hermes-gateway', port: 8642, pid: 71 }]);
  });

  it('a process the started one started holds the port (a launcher and its server): listed under the started pid', async () => {
    const { manager } = setup({ listeners: [{ port: 8642, pid: 90 }], processes: [{ pid: 71, parentPid: 1, createdMs: T }, { pid: 90, parentPid: 71, createdMs: T + 500 }] });
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: 8642 })).toBe('registered');
    expect(manager.get('hermes-gateway')?.pid).toBe(71);
  });

  it('a different process won the port (found running, or a concurrent start): the launch is recorded, the port is not listed', async () => {
    const { manager, ledger, lines } = setup({ listeners: [{ port: 8642, pid: 3333 }], processes: [{ pid: 71, parentPid: 1, createdMs: T }, { pid: 3333, parentPid: 1, createdMs: T - 60_000 }] });
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: 8642 })).toBe('recorded_only');
    expect(ledger()['71']).toBeDefined();
    expect(manager.get('hermes-gateway')).toBeUndefined();
    expect(manager.sessionServices()).toEqual([]);
    expect(lines.join('\n')).toContain('held by pid 3333');
  });

  it('nothing is seen listening, or the port number is unusable: recorded, not listed', async () => {
    const { manager } = setup({ listeners: [] });
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: 8642 })).toBe('recorded_only');
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: Number('') })).toBe('recorded_only');
    expect(manager.list()).toEqual([]);
  });

  it('a still-valid earlier registration under the same name is not replaced by a later start', async () => {
    const { manager } = setup({ listeners: [{ port: 8188, pid: 80 }] });
    manager.register({ name: 'comfyui', port: 8188, pid: 60, ownedByPandesh: true, processStartMs: T, executable: EXE });
    manager.recordOwnership({ pid: 60, creationTimeMs: T, executablePath: EXE, source: 'earlier', lifetime: 'session' });
    expect(await publishStartedService(child(80, 'narrated-video:comfyui'), { name: 'comfyui', port: 8188 })).toBe('recorded_only');
    expect(manager.get('comfyui')?.pid).toBe(60);
  });

  it('an earlier registration whose process is gone is replaced', async () => {
    const { manager } = setup({ listeners: [{ port: 8188, pid: 80 }], manager: { isAliveFn: (pid) => pid !== 60 } });
    manager.register({ name: 'comfyui', port: 8188, pid: 60, ownedByPandesh: true, processStartMs: T, executable: EXE });
    expect(await publishStartedService(child(80, 'narrated-video:comfyui'), { name: 'comfyui', port: 8188 })).toBe('registered');
    expect(manager.get('comfyui')?.pid).toBe(80);
  });

  it('a failing listener read leaves the launch recorded and the port unlisted', async () => {
    const { manager, ledger } = setup();
    setServiceLaunchRecorder({ manager, log: () => undefined, listeners: async () => { throw new Error('netstat failed'); } });
    expect(await publishStartedService(child(71), { name: 'hermes-gateway', port: 8642 })).toBe('recorded_only');
    expect(ledger()['71']).toBeDefined();
    expect(manager.list()).toEqual([]);
  });

  it('without a recorded launch nothing is listed', async () => {
    const { manager } = setup({ listeners: [{ port: 8642, pid: 71 }] });
    expect(await publishStartedService(child(undefined), { name: 'hermes-gateway', port: 8642 })).toBe('not_recorded');
    expect(manager.list()).toEqual([]);
  });
});

describe('the workload lifetime: session by default, persistent by explicit choice', () => {
  function controllerFor(dir: string, manager: ReturnType<typeof setup>['manager'], pid: number) {
    return createProjectPortsController({ dataDir: dir, manager, now: () => T, spawnFn: vi.fn(() => ({ pid } as unknown as ChildProcess)), listProcesses: async () => [], listListeners: async () => [] });
  }
  const base = () => ({ label: 'Voice Studio', folder: tmpDir(), kind: 'inference' as const, preferredPort: 4100, launchCommand: { command: EXE, args: ['run'] } });

  it('a new entry and an entry saved before the field existed are session', async () => {
    const { dir, manager, ledger } = setup();
    const controller = controllerFor(dir, manager, 4242);
    const created = await controller.configure(base());
    expect(created.lifetime).toBe('session');
    // An entry as an older build saved it: no lifetime at all.
    const file = path.join(dir, 'project-ports.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { workloads: Array<Record<string, unknown>> };
    delete saved.workloads[0].lifetime;
    fs.writeFileSync(file, JSON.stringify(saved));
    expect((await controller.start(created.id)).started).toBe(true);
    expect(ledger()['4242'].lifetime).toBe('session');
  });

  it('a persistent entry starts a persistent instance, which is not a session service', async () => {
    const { dir, manager, ledger } = setup();
    const controller = controllerFor(dir, manager, 4242);
    const created = await controller.configure({ ...base(), lifetime: 'persistent' });
    expect((await controller.start(created.id)).started).toBe(true);
    expect(ledger()['4242'].lifetime).toBe('persistent');
    expect(manager.sessionServices()).toEqual([]);
  });

  it('an edit by a caller that does not send the field keeps the saved choice', async () => {
    const { dir, manager } = setup();
    const controller = controllerFor(dir, manager, 4242);
    const created = await controller.configure({ ...base(), lifetime: 'persistent' });
    const edited = await controller.configure({ ...base(), id: created.id, label: 'Voice Studio (renamed)' });
    expect(edited.lifetime).toBe('persistent');
  });

  it('changing the entry does not change an instance that is already running, in either direction', async () => {
    const { dir, manager, ledger } = setup();
    const controller = controllerFor(dir, manager, 4242);
    const created = await controller.configure({ ...base(), lifetime: 'persistent' });
    await controller.start(created.id);
    await controller.configure({ ...base(), id: created.id, lifetime: 'session' });
    expect(ledger()['4242'].lifetime).toBe('persistent'); // still protected
    expect(manager.sessionServices()).toEqual([]);
    const later = await manager.reclaimSessionServices();
    expect(later.reclaimed).toEqual([]);
  });
});
