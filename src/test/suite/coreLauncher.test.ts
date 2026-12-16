import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CoreLauncher, defaultCorePath, noteCoreShutdownRequest, observeCoreChild } from '../../core-client/CoreLauncher';
import { CORE_EXIT_DATABASE_FAILED } from '../../../core/shared/wireTypes';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const corePath = defaultCorePath(repoRoot); // repoRoot/out-core/core.js

/**
 * Integration tests driving the real extension-side CoreLauncher against
 * the real esbuild-bundled Core process (spawned via plain `node` here for
 * CI portability — the ELECTRON_RUN_AS_NODE launch strategy itself was
 * verified manually against this machine's installed VS Code; see M31 docs).
 */
beforeAll(() => {
  execFileSync(process.execPath, [path.join(repoRoot, 'esbuild.core.js')], { cwd: repoRoot, stdio: 'inherit' });
});

/**
 * The same Core, one comment longer: a different bundle hash, which is what a newer build looks like to the launcher.
 * It sits beside the real bundle so it loads the same way, and is removed when this file's tests end.
 */
const newerCorePath = path.join(path.dirname(corePath), `core.newer-build-test-${process.pid}.js`);
function newerBuild(): string {
  if (!fs.existsSync(newerCorePath)) fs.writeFileSync(newerCorePath, `${fs.readFileSync(corePath, 'utf8')}\n// newer build (test)\n`);
  return newerCorePath;
}
afterAll(() => { fs.rmSync(newerCorePath, { force: true }); });

const tempDirs: string[] = [];
const cleanupTargets: Array<{ dataDir: string; token: string }> = [];
function makeDataDir(token = 'test-token'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karkedikha-launcher-test-'));
  tempDirs.push(dir);
  cleanupTargets.push({ dataDir: dir, token });
  return dir;
}

async function shutdownAll(): Promise<void> {
  const ownedPids: number[] = [];
  for (const { dataDir, token } of cleanupTargets.splice(0)) {
    const discoveryPath = path.join(dataDir, 'core.json');
    if (!fs.existsSync(discoveryPath)) continue;
    const record = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { pid: number; port: number; instanceId: string };
    ownedPids.push(record.pid);
    try {
      const response = await fetch(`http://127.0.0.1:${record.port}/v1/core/shutdown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': `cleanup-${record.instanceId}`, 'X-Client-Id': 'test' },
        body: '{}',
      });
      if (!response.ok && response.status !== 202) {
        throw new Error(`Core cleanup rejected with HTTP ${response.status}`);
      }
    } catch {
      // This PID came from a discovery record under a unique test-owned data
      // directory. A failed authenticated shutdown must not leak the detached
      // test process; force termination is the bounded cleanup fallback.
      try { process.kill(record.pid, 'SIGKILL'); } catch { /* already exited */ }
    }
  }
  const deadline = Date.now() + 5000;
  while (ownedPids.some(pid => isPidAlive(pid)) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const pid of ownedPids.filter(pid => isPidAlive(pid))) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
  }
  await new Promise((r) => setTimeout(r, 100));
  expect(ownedPids.filter(pid => isPidAlive(pid))).toEqual([]);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function rmSyncWithRetry(dir: string): Promise<void> {
  // The Core is a real detached child process; shutdownAll() only waits for its HTTP response,
  // not for the OS to finish releasing its file handles on the (WAL) database files in this
  // directory, which can lag slightly on Windows. Retry rather than race it.
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM' && (err as NodeJS.ErrnoException).code !== 'EBUSY') throw err;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

afterEach(async () => {
  await shutdownAll();
  while (tempDirs.length) {
    await rmSyncWithRetry(tempDirs.pop()!);
  }
});

describe('shutdown intent belongs to one observed child', () => {
  it('an accepted shutdown of a Core this process did not start leaves nothing for a later child with the same pid', () => {
    noteCoreShutdownRequest(4_000_001, 'attached')(true); // attached Core: no exit listener here, nothing kept
    const later = observeCoreChild(4_000_001);
    expect(later.describeExit()).toContain('expected=no');
  });

  it('a late answer to an earlier child\'s request does not mark the next child that got the same pid', () => {
    const first = observeCoreChild(4_000_002);
    const lateAnswer = noteCoreShutdownRequest(4_000_002, undefined);
    expect(first.describeExit()).toContain('expected=unknown'); // exited before any answer
    const second = observeCoreChild(4_000_002);
    lateAnswer(true);
    expect(second.describeExit()).toContain('expected=no');
  });

  it('a request that names another instance than the child confirmed is not remembered', () => {
    const child = observeCoreChild(4_000_003);
    child.core.instanceId = 'mine';
    noteCoreShutdownRequest(4_000_003, 'someone-else')(true);
    expect(child.describeExit()).toContain('expected=no');
  });

  it('accepted and recent is expected; the same request two minutes on has expired', () => {
    const a = observeCoreChild(4_000_004);
    noteCoreShutdownRequest(4_000_004, undefined)(true);
    expect(a.describeExit()).toContain('expected=yes');
    const b = observeCoreChild(4_000_005);
    noteCoreShutdownRequest(4_000_005, undefined)(true);
    expect(b.describeExit(Date.now() + 121_000)).toContain('request expired');
  });
});

describe('CoreLauncher (real spawned Core)', () => {
  it('spawns a fresh Core when none is running', async () => {
    const dataDir = makeDataDir();
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('connected');
  }, 15000);

  it('replaces an idle Core when the bundled file hash no longer matches', async () => {
    const dataDir = makeDataDir();
    const copies = path.join(dataDir, 'bundles');
    fs.mkdirSync(copies);
    const original = path.join(copies, 'core-a.js');
    const rebuilt = path.join(copies, 'core-b.js');
    fs.copyFileSync(corePath, original);
    fs.copyFileSync(corePath, rebuilt);
    fs.appendFileSync(rebuilt, '\n/* rebuilt desktop bundle */\n');
    const first = new CoreLauncher({ corePath: original, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const connected = await first.ensureCoreRunning();
    expect(connected.state).toBe('connected');
    const firstId = connected.state === 'connected' ? connected.info.instanceId : '';
    const firstHash = connected.state === 'connected' ? connected.info.bundleHash : '';
    expect(firstHash).toBeTruthy();

    // The second launcher offers the SAME version but a DIFFERENT bundle.
    // It has to be the running Core's own version: the launcher refuses to
    // downgrade a newer running Core, so a made-up older version would test
    // the downgrade guard instead of the hash-replacement path.
    const runningVersion = connected.state === 'connected' ? connected.info.coreVersion : '0.1.0';
    const second = new CoreLauncher({ corePath: rebuilt, token: 'test-token', bundledCoreVersion: runningVersion, dataDir });
    const replaced = await second.ensureCoreRunning();
    expect(replaced.state).toBe('connected');
    if (replaced.state === 'connected') {
      expect(replaced.info.instanceId).not.toBe(firstId);
      expect(replaced.info.bundleHash).not.toBe(firstHash);
    }
  }, 25000);

  it('a second launcher instance (simulating a second VS Code window) reuses the same Core', async () => {
    const dataDir = makeDataDir();
    const launcherA = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcomeA = await launcherA.ensureCoreRunning();
    expect(outcomeA.state).toBe('connected');

    const launcherB = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcomeB = await launcherB.ensureCoreRunning();
    expect(outcomeB.state).toBe('connected');
    if (outcomeA.state === 'connected' && outcomeB.state === 'connected') {
      expect(outcomeB.info.instanceId).toBe(outcomeA.info.instanceId);
      expect(outcomeB.baseUrl).toBe(outcomeA.baseUrl);
    }
  }, 15000);

  it('a mismatched token surfaces authentication_failed without spawning a second Core', async () => {
    const dataDir = makeDataDir('correct-token');
    const launcherA = new CoreLauncher({ corePath, token: 'correct-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcomeA = await launcherA.ensureCoreRunning();
    expect(outcomeA.state).toBe('connected');

    const launcherB = new CoreLauncher({ corePath, token: 'wrong-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcomeB = await launcherB.ensureCoreRunning();
    expect(outcomeB.state).toBe('authentication_failed');

    // Confirm no second Core process was spawned: the lock file/discovery record still point at
    // the original instance.
    const discoveryPath = path.join(dataDir, 'core.json');
    const record = JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
    if (outcomeA.state === 'connected') expect(record.instanceId).toBe(outcomeA.info.instanceId);
  }, 15000);

  it('a newer build replaces a running idle Core with a fresh instance; the same build leaves it running', async () => {
    const dataDir = makeDataDir();
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const first = await launcher.ensureCoreRunning();
    expect(first.state).toBe('connected');

    const again = await launcher.ensureCoreRunning();
    expect(again.state).toBe('connected');
    if (first.state === 'connected' && again.state === 'connected') expect(again.info.instanceId).toBe(first.info.instanceId);

    const upgraded = await new CoreLauncher({ corePath: newerBuild(), token: 'test-token', bundledCoreVersion: '99.0.0', dataDir }).ensureCoreRunning();
    expect(upgraded.state).toBe('connected');
    if (first.state === 'connected' && upgraded.state === 'connected') {
      expect(upgraded.info.instanceId).not.toBe(first.info.instanceId);
    }
  }, 30000);

  async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }

  it('records the exit of a Core it started, once, and says no shutdown was requested when it was killed', async () => {
    const dataDir = makeDataDir();
    const lines: string[] = [];
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir, log: (m) => lines.push(m) });
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('connected');
    const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')) as { pid: number };
    expect(lines.filter((l) => l.startsWith(`Core started: pid=${record.pid} `))).toHaveLength(1);

    process.kill(record.pid); // this test's own Core, in its own temporary data folder
    const exits = () => lines.filter((l) => l.startsWith('Core process exited:'));
    await waitFor(() => exits().length > 0);
    await new Promise((r) => setTimeout(r, 300)); // a second record would arrive here
    expect(exits()).toHaveLength(1);
    expect(exits()[0]).toContain(`pid=${record.pid} `);
    expect(exits()[0]).toContain('expected=no');
    expect(exits()[0]).toMatch(/code=\d+|signal=SIG/);
  }, 20000);

  it('records the exit as expected when the launcher itself asked the Core to stop, and names a Core it did not start', async () => {
    const dataDir = makeDataDir();
    const lines: string[] = [];
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir, log: (m) => lines.push(m) });
    expect((await launcher.ensureCoreRunning()).state).toBe('connected');
    const firstPid = (JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')) as { pid: number }).pid;

    const other: string[] = [];
    const second = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir, log: (m) => other.push(m) });
    expect((await second.ensureCoreRunning()).state).toBe('connected');
    expect(other.some((l) => l.startsWith(`Core in use: pid=${firstPid} `))).toBe(true);
    expect(other.some((l) => l.startsWith('Core started:'))).toBe(false);

    const upgrade = new CoreLauncher({ corePath: newerBuild(), token: 'test-token', bundledCoreVersion: '99.0.0', dataDir });
    expect((await upgrade.ensureCoreRunning()).state).toBe('connected');
    await waitFor(() => lines.some((l) => l.startsWith('Core process exited:')));
    const exit = lines.filter((l) => l.startsWith('Core process exited:'));
    expect(exit).toHaveLength(1);
    expect(exit[0]).toContain(`pid=${firstPid} `);
    expect(exit[0]).toContain('expected=yes');
  }, 30000);

  // The intent calls are the ones the launcher and the desktop host make around their shutdown request.
  for (const [name, prepare, want] of [
    ['a shutdown the Core refused', (pid: number) => { noteCoreShutdownRequest(pid, undefined)(false); }, 'expected=no'],
    ['a shutdown request that was never answered', (pid: number) => { noteCoreShutdownRequest(pid, undefined); }, 'expected=unknown'],
    ['an accepted shutdown request that is long past', (pid: number) => { noteCoreShutdownRequest(pid, undefined, Date.now() - 10 * 60_000)(true); }, 'request expired'],
  ] as const) {
    it(`a crash after ${name} is not recorded as expected`, async () => {
      const dataDir = makeDataDir();
      const lines: string[] = [];
      const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir, log: (m) => lines.push(m) });
      expect((await launcher.ensureCoreRunning()).state).toBe('connected');
      const pid = (JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')) as { pid: number }).pid;
      prepare(pid);
      process.kill(pid); // this test's own Core
      const exits = () => lines.filter((l) => l.startsWith('Core process exited:'));
      await waitFor(() => exits().length > 0);
      expect(exits()).toHaveLength(1);
      expect(exits()[0]).toContain(want);
      expect(exits()[0]).not.toContain('expected=yes');
    }, 20000);
  }

  it('surfaces a spawn failure immediately instead of degrading into the generic startup timeout', async () => {
    const dataDir = makeDataDir();
    const bogusExecutable = path.join(dataDir, 'does-not-exist-node-binary');
    const launcher = new CoreLauncher({
      corePath,
      token: 'test-token',
      bundledCoreVersion: '0.1.0',
      dataDir,
      nodeExecutable: bogusExecutable,
    });
    const startedAt = Date.now();
    const outcome = await launcher.ensureCoreRunning();
    const elapsedMs = Date.now() - startedAt;

    expect(outcome.state).toBe('unavailable');
    if (outcome.state === 'unavailable') {
      expect(outcome.detail).toContain('failed to spawn');
      // A real spawn error (ENOENT here) must be caught and returned well
      // before the 10s STARTUP_TIMEOUT_MS the "did not become healthy"
      // fallback uses — otherwise it degrades into that generic message and
      // the real cause is lost.
      expect(elapsedMs).toBeLessThan(8000);
    }
  }, 15000);

  it('a Core that stops while starting, for a reason other than its database, is reported as a failed start without log text', async () => {
    const dataDir = makeDataDir();
    const stub = path.join(dataDir, 'exits-with-1.js');
    fs.writeFileSync(stub, "console.error('fatal startup error: EPERM rename C:\\\\Users\\\\someone\\\\core.json'); process.exit(1);\n");
    const launcher = new CoreLauncher({ corePath: stub, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('start_failed');
    if (outcome.state === 'start_failed') {
      expect(outcome.detail).toContain('exit code 1');
      expect(outcome.detail).not.toMatch(/database|someone|EPERM/i);
    }
  }, 15000);

  it('a Core that cannot open its database is still reported as a database failure, with the reason', async () => {
    const dataDir = makeDataDir();
    fs.writeFileSync(path.join(dataDir, 'core.db'), 'this is not a database, it only has the name of one '.repeat(200));
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('database_failed');
    if (outcome.state === 'database_failed') {
      expect(outcome.detail).toContain('could not open its database');
      expect(outcome.detail).not.toContain(dataDir); // nothing from the log, which names paths
    }
  }, 30000);

  // The launcher waits 10 s for a Core that has exited and 60 s for one still alive. An exit that arrives after
  // the first 10 s used to fall out of the loop unclassified and come back as "unavailable", which is retried.
  it('an exit that arrives after the first ten seconds is still classified, not reported as a timeout', async () => {
    const late = async (code: number) => {
      const dataDir = makeDataDir();
      const stub = path.join(dataDir, 'exits-late.js');
      fs.writeFileSync(stub, `setTimeout(() => process.exit(${code}), 10500);\n`);
      const startedAt = Date.now();
      const outcome = await new CoreLauncher({ corePath: stub, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir }).ensureCoreRunning();
      return { state: outcome.state, elapsedMs: Date.now() - startedAt };
    };
    const [generic, database] = await Promise.all([late(1), late(CORE_EXIT_DATABASE_FAILED)]);
    expect(generic.state).toBe('start_failed');
    expect(database.state).toBe('database_failed');
    expect(generic.elapsedMs).toBeGreaterThan(10_000);
    expect(generic.elapsedMs).toBeLessThan(20_000); // classified at the exit, not at the 60 s limit
  }, 30000);

  it('recovers from a stale discovery record pointing at a dead process', async () => {
    const dataDir = makeDataDir();
    fs.writeFileSync(
      path.join(dataDir, 'core.json'),
      JSON.stringify({ pid: 999999, port: 59999, apiVersion: 1, coreVersion: '0.1.0', instanceId: 'dead', startedAtIso: new Date().toISOString() }),
    );
    const launcher = new CoreLauncher({ corePath, token: 'test-token', bundledCoreVersion: '0.1.0', dataDir });
    const outcome = await launcher.ensureCoreRunning();
    expect(outcome.state).toBe('connected');
  }, 15000);
});
