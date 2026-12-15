/**
 * Core runtime reliability, step 5: there is no unconditional restart any more. The "Start or Reconnect KarkeDikha
 * Core" command starts an absent Core, retries an unreachable one and replaces only an idle incompatible one. A Core
 * that is healthy, busy, silent about being busy, or that refuses this window's credentials is never shut down, and
 * no second Core is launched beside it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createMockExtensionContext } from '../mocks/vscode';
import { CoreLauncher, type LauncherOutcome } from '../../core-client/CoreLauncher';
import { CONNECTING_GRACE_MS, CoreManager } from '../../core-client/CoreManager';
import type { CoreConnectionStatus } from '../../core-client/ConnectionState';
import { CORE_API_VERSION } from '../../../core/shared/wireTypes';

const clients = vi.hoisted(() => ({ made: [] as Array<{ options: { onStatusChange?: (s: unknown) => void }; started: number; disposed: number }> }));
vi.mock('../../core-client/CoreClient', () => ({
  CoreClient: class {
    readonly record: (typeof clients.made)[number];
    constructor(options: { onStatusChange?: (s: unknown) => void }) {
      this.record = { options, started: 0, disposed: 0 };
      clients.made.push(this.record);
    }
    async start(): Promise<void> { this.record.started += 1; }
    dispose(): void { this.record.disposed += 1; }
  },
}));

const servers: http.Server[] = [];
afterEach(async () => {
  clients.made.length = 0;
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(undefined)))));
});

/** Something that answers like a running Core of this profile, and counts what it is asked. */
async function fakeCore(dataDir: string, info: Record<string, unknown>, status = 200) {
  const seen = { info: 0, shutdown: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/core/shutdown') { seen.shutdown += 1; res.writeHead(202).end('{}'); return; }
    seen.info += 1;
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ instanceId: 'running-core', dataDir, ...info }));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const record = { pid: process.pid, port, instanceId: 'running-core', startedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dataDir, 'core.json'), JSON.stringify(record));
  return { seen, record };
}

/** A launcher whose own bundle exists (so it has a hash) but is not a Core: spawning it could never connect. */
function launcherFor(dataDir: string, bundledCoreVersion: string): { launcher: CoreLauncher; lines: string[] } {
  const corePath = path.join(dataDir, 'not-a-core.js');
  fs.writeFileSync(corePath, 'process.exit(3);');
  const lines: string[] = [];
  return { launcher: new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion, dataDir, log: (m) => lines.push(m) }), lines };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'core-start-'));
const recordOf = (dataDir: string) => JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')) as { instanceId: string };

describe('the launcher never shuts down a Core that is not known to be idle', () => {
  it('healthy and compatible: connects to it, no shutdown request, nothing launched', async () => {
    const dataDir = tmp();
    const core = await fakeCore(dataDir, { apiVersion: CORE_API_VERSION, coreVersion: '9.0.0', busy: false });
    const { launcher, lines } = launcherFor(dataDir, '1.0.0');
    for (let i = 0; i < 5; i++) expect((await launcher.ensureCoreRunning()).state).toBe('connected');
    expect(core.seen.shutdown).toBe(0);
    expect(lines.some((l) => l.startsWith('Core started:'))).toBe(false);
    expect(recordOf(dataDir).instanceId).toBe('running-core');
  });

  it.each([
    ['an older API, busy', { apiVersion: CORE_API_VERSION - 1, coreVersion: '0.9.0', busy: true }, /apiVersion .* is incompatible .*work in flight/],
    ['an older API, busy not reported', { apiVersion: CORE_API_VERSION - 1, coreVersion: '0.9.0' }, /apiVersion .* is incompatible .*did not report whether it is idle/],
    ['an outdated build, busy', { apiVersion: CORE_API_VERSION, coreVersion: '1.0.0', bundleHash: 'old', busy: true }, /build old is outdated, but it has work in flight/],
    ['an outdated build, busy not reported', { apiVersion: CORE_API_VERSION, coreVersion: '1.0.0', bundleHash: 'old' }, /build old is outdated, but it did not report whether it is idle/],
  ] as const)('%s: reported incompatible with the real reason, no shutdown request, nothing launched', async (_name, info, reason) => {
    const dataDir = tmp();
    const core = await fakeCore(dataDir, info);
    const { launcher, lines } = launcherFor(dataDir, '1.0.0');
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('incompatible');
    expect((outcome as Extract<LauncherOutcome, { state: 'incompatible' }>).detail).toMatch(reason);
    expect(core.seen.shutdown).toBe(0);
    expect(lines.some((l) => l.startsWith('Core started:'))).toBe(false);
    expect(recordOf(dataDir).instanceId).toBe('running-core');
  });

  it('it refuses this window\'s credentials: authentication failed, no shutdown request, nothing launched', async () => {
    const dataDir = tmp();
    const core = await fakeCore(dataDir, {}, 401);
    const { launcher, lines } = launcherFor(dataDir, '1.0.0');
    expect((await launcher.ensureCoreRunning()).state).toBe('authentication_failed');
    expect(core.seen.shutdown).toBe(0);
    expect(lines.some((l) => l.startsWith('Core started:'))).toBe(false);
  });

  it('an outdated build that says it is idle is asked to stop: the upgrade path still works', async () => {
    const dataDir = tmp();
    const core = await fakeCore(dataDir, { apiVersion: CORE_API_VERSION, coreVersion: '1.0.0', bundleHash: 'old', busy: false });
    const { launcher } = launcherFor(dataDir, '1.0.0');
    // The fake never exits, so the replacement cannot complete; what matters is that the request was made.
    const outcome = await launcher.ensureCoreRunning();
    expect(core.seen.shutdown).toBe(1);
    expect(outcome.state).not.toBe('connected');
  }, 60_000);

  it('the unconditional restart is gone', () => {
    expect('restartCore' in CoreLauncher.prototype).toBe(false);
    expect('restart' in CoreManager.prototype).toBe(false);
  });
});

describe('start() is safe to call again and again in one window', () => {
  const connected: LauncherOutcome = { state: 'connected', baseUrl: 'http://127.0.0.1:1', info: { coreVersion: '1.0.0', apiVersion: CORE_API_VERSION } as never };
  function managerWith(outcomes: () => Promise<LauncherOutcome>) {
    const ensureCoreRunning = vi.fn(outcomes);
    const context = { ...createMockExtensionContext(), extensionUri: { fsPath: '/mock-extension' } };
    const manager = new CoreManager(context as never, () => ({ ensureCoreRunning }) as unknown as CoreLauncher);
    return { manager, ensureCoreRunning };
  }
  const handshake = (index: number) => clients.made[index].options.onStatusChange?.({ state: 'connected' });

  it('many calls at once share one launch and make one client', async () => {
    let release: (o: LauncherOutcome) => void = () => undefined;
    const { manager, ensureCoreRunning } = managerWith(() => new Promise((r) => { release = r; }));
    const calls = [manager.start(), manager.start(), manager.start()];
    await new Promise((r) => setTimeout(r, 0));
    release(connected);
    await Promise.all(calls);
    expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
    expect(clients.made).toHaveLength(1);
    manager.dispose();
  });

  it('connected, or still connecting: another call does nothing, the client is kept', async () => {
    const { manager, ensureCoreRunning } = managerWith(async () => connected);
    await manager.start();
    await manager.start(); // socket handshake not yet done
    handshake(0);
    for (let i = 0; i < 20; i++) await manager.start();
    expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
    expect(clients.made).toHaveLength(1);
    expect(clients.made[0].disposed).toBe(0);
    manager.dispose();
  });

  it('a client that lost its Core is closed before the next one is made: one socket, one event delivery', async () => {
    const { manager, ensureCoreRunning } = managerWith(async () => connected);
    await manager.start();
    handshake(0);
    clients.made[0].options.onStatusChange?.({ state: 'disconnected' });
    await manager.start();
    expect(ensureCoreRunning).toHaveBeenCalledTimes(2);
    expect(clients.made).toHaveLength(2);
    expect(clients.made[0].disposed).toBe(1);
    expect(clients.made[1].disposed).toBe(0);
    manager.dispose();
  });

  it('success is reported at the handshake, which comes after start() returns', async () => {
    const { manager } = managerWith(async () => connected);
    await manager.start();
    expect(manager.getStatus().state).toBe('starting');
    const settled = manager.whenSettled(5_000);
    let seen: CoreConnectionStatus | undefined;
    void settled.then((s) => { seen = s; });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toBeUndefined();
    handshake(0);
    expect((await settled).state).toBe('connected');
    manager.dispose();
  });

  it('a handshake that never comes: the wait ends at its limit and says still connecting, not failed', async () => {
    const { manager } = managerWith(async () => connected);
    await manager.start();
    expect((await manager.whenSettled(30)).state).toBe('starting');
    manager.dispose();
  });

  it('a client still connecting after the wait is stuck: the next call replaces it, and only it', async () => {
    const { manager, ensureCoreRunning } = managerWith(async () => connected);
    const clock = vi.spyOn(Date, 'now');
    try {
      const t0 = 1_800_000_000_000;
      clock.mockReturnValue(t0);
      await manager.start();
      clock.mockReturnValue(t0 + CONNECTING_GRACE_MS - 1);
      await manager.start(); // an ordinary second click: nothing happens
      expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(t0 + CONNECTING_GRACE_MS);
      await manager.start(); // a retry after the wait
      expect(ensureCoreRunning).toHaveBeenCalledTimes(2);
      expect(clients.made).toHaveLength(2);
      expect(clients.made[0].disposed).toBe(1);
      expect(clients.made[1].disposed).toBe(0);
    } finally {
      clock.mockRestore();
      manager.dispose();
    }
  });

  it('a terminal answer is returned at once', async () => {
    const { manager } = managerWith(async () => ({ state: 'authentication_failed', detail: 'a running Core rejected our credentials' }));
    await manager.start();
    expect((await manager.whenSettled(5_000)).state).toBe('authentication_failed');
    manager.dispose();
  });
});
