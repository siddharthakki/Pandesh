/**
 * A Core that fails to start gets exactly ONE automatic retry after a short wait (never a loop); a database that cannot be
 * opened is not retried; after the retry fails the failed state and the launcher's reason stay.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopSession } from '../src/host/desktopSession';
import type { LauncherOutcome } from '../../../src/core-client/CoreLauncher';

const dirs: string[] = [];
const sessions: DesktopSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const CONNECTED: LauncherOutcome = { state: 'connected', baseUrl: 'http://127.0.0.1:1', info: { instanceId: 'i1', bundleHash: 'h', busy: false } as never };
const LOCK_FAILED: LauncherOutcome = { state: 'start_failed', detail: 'Core process stopped while starting (exit code 1).' };
const DB_FAILED: LauncherOutcome = { state: 'database_failed', detail: 'Core could not open its database and stopped.' };

function makeSession(outcomes: LauncherOutcome[]) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-first-start-data-'));
  const productRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-first-start-product-'));
  dirs.push(dataDir, productRoot);
  const host = new DesktopSession({ productRoot, dataDir, firstStartRetryDelayMs: 15 });
  sessions.push(host);
  const ensureCoreRunning = vi.fn(async () => outcomes.shift() ?? LOCK_FAILED);
  const attachCoreClient = vi.fn(async () => undefined);
  const startPostConnectServices = vi.fn(async () => undefined);
  // No real Core, model migration, voice or Google work: only the launcher outcome sequence is under test.
  Object.assign(host as unknown as Record<string, unknown>, {
    runLegacyModelMigrationIfNeeded: async () => undefined,
    refreshProviderSoft: () => undefined,
    warmVoiceStudio: () => undefined,
    newCoreLauncher: () => ({ ensureCoreRunning }),
    attachCoreClient,
    startPostConnectServices,
  });
  const h = host as unknown as { gmailTokenManager: { onCoreReady(): Promise<void> }; googleExtraAccounts: { onCoreReady(): Promise<void> } };
  vi.spyOn(h.gmailTokenManager, 'onCoreReady').mockResolvedValue(undefined);
  vi.spyOn(h.googleExtraAccounts, 'onCoreReady').mockResolvedValue(undefined);
  return { host, ensureCoreRunning, attachCoreClient, startPostConnectServices };
}
const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));

describe('first Core start: one automatic retry', () => {
  it('fails once, then succeeds: connected, with exactly one extra launch and the post-connect services started', async () => {
    const { host, ensureCoreRunning, attachCoreClient, startPostConnectServices } = makeSession([LOCK_FAILED, CONNECTED]);
    await host.start();
    expect(host.snapshot().coreState).toBe('start_failed');
    expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(host.snapshot().coreState).toBe('connected'));
    expect(ensureCoreRunning).toHaveBeenCalledTimes(2);
    expect(attachCoreClient).toHaveBeenCalledTimes(1);
    expect(startPostConnectServices).toHaveBeenCalledTimes(1);
    await settle();
    expect(ensureCoreRunning).toHaveBeenCalledTimes(2); // never a loop
  });

  it('fails twice: the failed state and the launcher reason stay, exactly one extra launch', async () => {
    const { host, ensureCoreRunning, attachCoreClient } = makeSession([LOCK_FAILED, LOCK_FAILED, CONNECTED]);
    await host.start();
    await vi.waitFor(() => expect(ensureCoreRunning).toHaveBeenCalledTimes(2));
    await settle(200);
    expect(ensureCoreRunning).toHaveBeenCalledTimes(2);
    const snap = host.snapshot();
    expect(snap.coreState).toBe('start_failed');
    expect(snap.coreDetail).toContain('exit code 1');
    expect(attachCoreClient).not.toHaveBeenCalled();
  });

  it('a database that could not be opened is not retried', async () => {
    const { host, ensureCoreRunning } = makeSession([DB_FAILED, CONNECTED]);
    await host.start();
    await settle(200);
    expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
    expect(host.snapshot().coreState).toBe('database_failed');
  });

  it('a person who presses "Try again" before the timer is not followed by a second automatic launch', async () => {
    const { host, ensureCoreRunning } = makeSession([LOCK_FAILED, CONNECTED]);
    await host.start();
    await host.retryCoreConnection();
    expect(host.snapshot().coreState).toBe('connected');
    await settle(200);
    expect(ensureCoreRunning).toHaveBeenCalledTimes(2); // the manual one only
  });

  it('dispose cancels the pending retry', async () => {
    const { host, ensureCoreRunning } = makeSession([LOCK_FAILED, CONNECTED]);
    await host.start();
    host.dispose();
    await settle(200);
    expect(ensureCoreRunning).toHaveBeenCalledTimes(1);
  });
});
