/**
 * Core runtime reliability, step 3b slice 2: the helper processes the Core starts outside the workload list are
 * recorded: a launch record each, and no port row for any of them. Recording never decides whether a start succeeded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { createPortProcessManager, type PortProcessManagerOptions } from '../runtime/portManager';
import { createProcessOwnershipBoundary, createProcessOwnershipLedger, type ProcessIdentitySnapshot } from '../runtime/processOwnership';
import { createProjectPortsController } from '../runtime/projectPorts';
import { recordStartedChild, setServiceLaunchRecorder, type ServiceLaunchRecorder } from '../runtime/serviceLaunches';

const EXE = 'C:\\Tools\\hermes\\hermes.exe';
const T = 1_700_000_000_000;
const CORE = 500;
function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'launches-')); }
function identity(pid: number): ProcessIdentitySnapshot { return { pid, alive: true, executablePath: EXE, creationTimeMs: T, commandLine: 'hermes gateway run' }; }
function setup(options: { manager?: Partial<PortProcessManagerOptions> } = {}) {
  const dir = tmpDir();
  const manager = createPortProcessManager({ dataDir: dir, selfPid: CORE, isAliveFn: () => true, identityProvider: async (pid) => identity(pid), killFn: vi.fn(() => true), ...options.manager });
  const lines: string[] = [];
  const recorder: ServiceLaunchRecorder = { manager, log: (l) => lines.push(l) };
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
    setServiceLaunchRecorder({ manager, log: (l) => lines.push(l) });
    expect(recordStartedChild(child(71))).toBe(false);
    expect(lines.join('\n')).toContain('could not be written');
  });

  it('a recorder that throws does not reach the starter', () => {
    const lines: string[] = [];
    setServiceLaunchRecorder({ manager: { recordOwnership: () => { throw new Error('disk gone'); } }, log: (l) => lines.push(l) });
    expect(recordStartedChild(child(71))).toBe(false);
    expect(lines[0]).toContain('disk gone');
  });
});

describe('the built-in starters add no port rows', () => {
  it.each(['hermes:gateway', 'narrated-video:comfyui', 'operator:cua-driver-daemon', 'operator:cua-driver-proxy', 'opencode:server'])(
    '%s: a launch record, nothing a stop-by-name or a later Core could act on', async (source) => {
      const { manager, ledger } = setup();
      expect(recordStartedChild(child(71, source))).toBe(true);
      expect(ledger()['71']).toMatchObject({ source, lifetime: 'session' });
      expect(manager.list()).toEqual([]);
      expect(manager.sessionServices()).toEqual([]);
      expect((await manager.reclaimSessionServices()).reclaimed).toEqual([]);
      expect(await manager.stopOwned(source)).toMatchObject({ stopped: false });
    });

  it('the record that is read back is the one that was written: a different record under the same pid is "not recorded"', () => {
    const dir = tmpDir();
    const ownerToken = createPortProcessManager({ dataDir: dir, selfPid: CORE }).ownershipToken;
    // The ledger keeps what it is given, except the lifetime: what is read back is not what was written.
    const writeFileFn = (file: string, content: string) => {
      const parsed = JSON.parse(content) as Record<string, { lifetime?: string }>;
      for (const entry of Object.values(parsed)) entry.lifetime = 'task';
      fs.writeFileSync(file, JSON.stringify(parsed));
    };
    const ownershipBoundary = createProcessOwnershipBoundary({ dataDir: dir, ownerToken, identityProvider: async (pid) => identity(pid), ledger: createProcessOwnershipLedger({ dataDir: dir, writeFileFn }) });
    const manager = createPortProcessManager({ dataDir: dir, selfPid: CORE, isAliveFn: () => true, ownershipBoundary });
    expect(manager.recordOwnership({ pid: 71, spawnedAtMs: T, executablePath: EXE, source: 'hermes:gateway', lifetime: 'session' })).toBe(false);
    const lines: string[] = [];
    setServiceLaunchRecorder({ manager, log: (l) => lines.push(l) });
    expect(recordStartedChild(child(72))).toBe(false);
    expect(lines).toHaveLength(1);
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
