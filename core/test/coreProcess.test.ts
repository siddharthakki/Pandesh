import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { ensureCoreBundle } from './support/coreBundle';
import { CORE_EXIT_DATABASE_FAILED } from '../shared/wireTypes';
import { MIGRATIONS } from '../db/migrations';

const lastMigrationSql = (): string => MIGRATIONS[MIGRATIONS.length - 1].sql;
// Real Core processes start slower when the whole suite runs in parallel; the assertions are unchanged.
vi.setConfig({ testTimeout: 60_000 });
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const repoRoot = path.resolve(__dirname, '..', '..');
const bundlePath = path.join(repoRoot, 'out-core', 'core.js');

/**
 * End-to-end tests of the real esbuild-bundled Core entry point
 * (core/index.ts -> out-core/core.js), spawned as an actual child process
 * and driven over real HTTP — the same artifact the packaged VSIX ships,
 * just launched via plain `node` here for CI portability. The
 * ELECTRON_RUN_AS_NODE launch strategy itself was verified manually against
 * this machine's installed VS Code (see M31 docs); this suite guards the
 * Core's own startup/shutdown/database_failed behavior regardless of host.
 */
beforeAll(() => {
  ensureCoreBundle(repoRoot); // one shared, locked build per run (parallel rebuilds raced)
});

const children: ChildProcess[] = [];
const tempDirs: string[] = [];

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karkedikha-coreproc-'));
  tempDirs.push(dir);
  return dir;
}

function spawnCore(dataDir: string, token: string, extraEnv: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, [bundlePath], {
    env: { ...process.env, KARKEDIKHA_CORE_TOKEN: token, KARKEDIKHA_DATA_DIR: dataDir, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return child;
}

async function waitForDiscoveryRecord(dataDir: string, timeoutMs = 20_000): Promise<{ port: number; pid: number; instanceId: string }> {
  const discoveryPath = path.join(dataDir, 'core.json');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(discoveryPath)) {
      try {
        return JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
      } catch {
        // partial write race; retry
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`discovery record did not appear within ${timeoutMs}ms`);
}

afterEach(async () => {
  while (children.length) {
    const child = children.pop()!;
    if (!child.killed) child.kill();
  }
  await new Promise((r) => setTimeout(r, 100));
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Core process (real spawn, real HTTP)', () => {
  it('refuses to start without KARKEDIKHA_CORE_TOKEN', async () => {
    const dataDir = makeDataDir();
    const child = spawn(process.execPath, [bundlePath], {
      env: { ...process.env, KARKEDIKHA_CORE_TOKEN: '', KARKEDIKHA_DATA_DIR: dataDir },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(child);
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(exitCode).toBe(1);
  });

  it('starts, writes a discovery record, and answers authenticated health/info requests', async () => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    spawnCore(dataDir, token);
    const record = await waitForDiscoveryRecord(dataDir);
    expect(record.port).toBeGreaterThan(0);

    const healthRes = await fetch(`http://127.0.0.1:${record.port}/v1/health`);
    expect(healthRes.status).toBe(200);

    const infoRes = await fetch(`http://127.0.0.1:${record.port}/v1/core/info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const info = await infoRes.json();
    expect(info.instanceId).toBe(record.instanceId);
    expect(info.apiVersion).toBe(1);
  });

  it('exits with the database exit code, and only then, when its database cannot be opened', async () => {
    const dataDir = makeDataDir();
    fs.writeFileSync(path.join(dataDir, 'core.db'), 'this is not a database, it only has the name of one '.repeat(200));
    const child = spawnCore(dataDir, 'integration-test-token');
    let err = '';
    child.stderr?.on('data', (d) => { err += String(d); });
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
    expect(exitCode).toBe(CORE_EXIT_DATABASE_FAILED);
    expect(CORE_EXIT_DATABASE_FAILED).not.toBe(1); // 1 is every other failed start, and Node's own uncaught-error exit
    expect(err).toContain('database_failed');
    expect(fs.existsSync(path.join(dataDir, 'core.lock'))).toBe(false);
  });

  it('settles its own port-registry record from "starting" to "healthy" once it serves', async () => {
    const dataDir = makeDataDir();
    spawnCore(dataDir, 'integration-test-token');
    const record = await waitForDiscoveryRecord(dataDir);
    const own = () => {
      try {
        const rows = JSON.parse(fs.readFileSync(path.join(dataDir, 'port-manager-registry.json'), 'utf8')) as Array<{ name: string; pid: number; status: string; lastHeartbeat: string | null }>;
        return rows.filter((r) => r.name === 'karkeDikha-core');
      } catch { return []; }
    };
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && own()[0]?.status !== 'healthy') await new Promise((r) => setTimeout(r, 100));
    expect(own()).toHaveLength(1);
    expect(own()[0]).toMatchObject({ pid: record.pid, status: 'healthy' });
    expect(own()[0].lastHeartbeat).not.toBeNull();
  });

  it('a second process pointed at the same data dir does not bind its own port (loses the singleton race)', async () => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    spawnCore(dataDir, token);
    const first = await waitForDiscoveryRecord(dataDir);

    const second = spawnCore(dataDir, token);
    const secondExit = await new Promise<number | null>((resolve) => second.once('exit', resolve));
    expect(secondExit).toBe(0);

    // The original owner's discovery record must be untouched.
    const stillRecord = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8'));
    expect(stillRecord.instanceId).toBe(first.instanceId);
  });

  it('a second Core that loses the singleton changes nothing the running Core owns (Build 236, F2/F6)', async () => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    spawnCore(dataDir, token);
    await waitForDiscoveryRecord(dataDir);
    // Work the running Core owns: an open conversation anchor, a running mission, a running routine run.
    const { openCoreDatabase } = await import('../db/openCore');
    const { ensureCapabilityAttempt } = await import('../domain/capabilityDispatch');
    const { createConversation } = await import('../domain/conversations');
    const { submitRequest } = await import('../domain/submission');
    const { createMission } = await import('../domain/missions');
    const { db } = openCoreDatabase(path.join(dataDir, 'core.db'));
    let anchor = '';
    let missionId = '';
    try {
      anchor = ensureCapabilityAttempt(db, { correlationId: 'conv_second_core', actor: 'test', clientId: 'test-client' });
      const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
      const lead = submitRequest(db, {
        clientId: 'test-client', currentMessage: 'Check the disks and report back', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dataDir,
        capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'corr-second-core', toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'gemma4:12b',
      });
      missionId = createMission(db, { conversationId: conv.id, parentAttemptId: lead.attempt!.id, clientId: 'test-client', objective: 'Check the disks and report what is slow', workspaceRoot: dataDir,
        steps: [{ agentId: 'operations', title: 'Disks', brief: 'Check the disk usage of this PC and report it.' }] }).id;
      db.run("UPDATE missions SET status = 'running' WHERE id = ?", [missionId]);
      // A routine run in progress, with whatever columns this schema requires.
      const cols = db.all<{ name: string; notnull: number; dflt_value: unknown; pk: number }>('PRAGMA table_info(routine_runs)');
      const values: Record<string, unknown> = { id: 'rrun_second_core', status: 'running', startedAt: new Date().toISOString() };
      for (const c of cols) if (!(c.name in values) && c.notnull && c.dflt_value == null) values[c.name] = c.name.endsWith('At') ? new Date().toISOString() : 'x';
      db.run('PRAGMA foreign_keys = OFF'); // the run's own routine is not needed for this check
      db.run(`INSERT INTO routine_runs (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map(() => '?').join(', ')})`, Object.values(values) as never[]);
    } finally { db.close(); }

    const second = spawnCore(dataDir, token);
    expect(await new Promise<number | null>((resolve) => second.once('exit', resolve))).toBe(0);

    const { db: check } = openCoreDatabase(path.join(dataDir, 'core.db'));
    try {
      expect(check.get<{ status: string }>('SELECT status FROM attempts WHERE id = ?', [anchor])?.status).not.toBe('completed');
      expect(check.get<{ status: string }>('SELECT status FROM missions WHERE id = ?', [missionId])?.status).toBe('running');
      expect(check.get<{ status: string }>("SELECT status FROM routine_runs WHERE id = 'rrun_second_core'")?.status).toBe('running');
    } finally { check.close(); }
  });

  it('a second Core against a held lock opens nothing: schema version, backups and the database file are untouched (Build 236 review B)', async () => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    spawnCore(dataDir, token);
    await waitForDiscoveryRecord(dataDir);
    // Make the running Core's database look one schema older, as a newer build would see it: that build would back it
    // up, prune old backups and migrate. The second Core must do none of it while the first holds the lock.
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(path.join(dataDir, 'core.db'));
    const latest = Number((raw.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v);
    raw.prepare('DELETE FROM schema_migrations WHERE version = ?').run(latest);
    // One schema behind also means the columns the last migration adds are not there yet (migration 61 adds columns only).
    for (const [, table, column] of lastMigrationSql().matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/gi)) raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    raw.close();
    const backupDir = path.join(dataDir, 'migration-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    for (let i = 0; i < 4; i += 1) fs.writeFileSync(path.join(backupDir, `core-schema1-old${i}.db`), 'x');
    const before = { backups: fs.readdirSync(backupDir).sort(), mtime: fs.statSync(path.join(dataDir, 'core.db')).mtimeMs };

    const second = spawnCore(dataDir, token);
    let out = '';
    second.stdout?.on('data', (d) => { out += String(d); });
    expect(await new Promise<number | null>((resolve) => second.once('exit', resolve))).toBe(0);
    expect(out).toMatch(/exiting before opening it/);

    const check = new DatabaseSync(path.join(dataDir, 'core.db'), { readOnly: true });
    try { expect(Number((check.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v)).toBe(latest - 1); } finally { check.close(); }
    expect(fs.readdirSync(backupDir).sort()).toEqual(before.backups);
  });

  // Build 236 review (final P0): the lock file is acquired atomically BEFORE the database is opened. Two Cores started
  // at the same instant on a database one schema behind (both would migrate it): exactly one proceeds and migrates
  // (one pre-migration backup), the other opens nothing. With and without a dead owner's lock left behind.
  for (const withStaleLock of [false, true]) {
    it(`two Cores starting at the same instant: exactly one opens and migrates the database${withStaleLock ? ' (a dead owner\'s lock is taken over by exactly one)' : ''}`, async () => {
      const dataDir = makeDataDir();
      const token = 'integration-test-token';
      // A database one schema behind, made by a Core that then stopped.
      const { openCoreDatabase } = await import('../db/openCore');
      openCoreDatabase(path.join(dataDir, 'core.db')).db.close();
      const { DatabaseSync } = await import('node:sqlite');
      const raw = new DatabaseSync(path.join(dataDir, 'core.db'));
      const latest = Number((raw.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v);
      raw.prepare('DELETE FROM schema_migrations WHERE version = ?').run(latest);
      // One schema behind also means the columns the last migration adds are not there yet (migration 61 adds columns only).
      for (const [, table, column] of lastMigrationSql().matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/gi)) raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      raw.close();
      if (withStaleLock) {
        fs.writeFileSync(path.join(dataDir, 'core.lock'), JSON.stringify({ instanceId: 'dead-owner', pid: 2_147_000_000, processStartedAtIso: null, port: 1, apiVersion: 1, coreVersion: 'old', heartbeatAt: new Date().toISOString(), dataDir }));
      }
      const outputs = ['', ''];
      const starters = [spawnCore(dataDir, token), spawnCore(dataDir, token)];
      starters.forEach((c, i) => { c.stdout?.on('data', (d) => { outputs[i] += String(d); }); c.stderr?.on('data', (d) => { outputs[i] += String(d); }); });
      const exits = starters.map((c) => new Promise<number | null>((resolve) => c.once('exit', resolve)));
      const record = await waitForDiscoveryRecord(dataDir);
      const loserIndex = await Promise.race(exits.map((p, i) => p.then(() => i)));
      expect(await exits[loserIndex]).toBe(0);
      expect(outputs[loserIndex]).toMatch(/exiting before opening it/);
      expect(outputs[loserIndex]).not.toMatch(/database upgraded/);
      const winner = 1 - loserIndex;
      expect(record.pid).toBe(starters[winner].pid);
      expect(outputs[winner]).toMatch(/database upgraded/);
      const backups = fs.readdirSync(path.join(dataDir, 'migration-backups'));
      expect(backups).toHaveLength(1);
      const lockNow = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.lock'), 'utf8'));
      expect(lockNow.pid).toBe(starters[winner].pid);
      expect(lockNow.port).toBe(record.port);
    }, 60_000);
  }

  it('authenticated POST /v1/core/shutdown gracefully removes the discovery record and lock file', async () => {
    // Windows has no POSIX signals: child.kill('SIGTERM') force-terminates without running any JS
    // signal handler, so the only reliable graceful-shutdown path (and the one the real "Restart
    // KarkeDikha Core" command uses) is the authenticated HTTP endpoint, not OS signals.
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    const child = spawnCore(dataDir, token);
    const record = await waitForDiscoveryRecord(dataDir);

    const exitPromise = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const shutdownRes = await fetch(`http://127.0.0.1:${record.port}/v1/core/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'shutdown-1', 'X-Client-Id': 'test' },
      body: JSON.stringify({}),
    });
    expect(shutdownRes.status).toBe(202);
    await exitPromise;
    await new Promise((r) => setTimeout(r, 100));

    expect(fs.existsSync(path.join(dataDir, 'core.json'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'core.lock'))).toBe(false);
  });

  // The shutdown itself is the same for every intent; the Core records which one started it.
  it.each([
    ['quit, addressed to this Core', (r: { instanceId: string }, dataDir: string) => ({ expectedInstanceId: r.instanceId, expectedDataDir: dataDir, intent: 'quit' }), 'quit'],
    ['quit without an address', () => ({ intent: 'quit' }), 'unknown'],
    ['upgrade', () => ({ intent: 'upgrade' }), 'upgrade'],
    ['no intent (older callers)', () => ({}), 'unknown'],
  ] as const)('records the intent of a shutdown request: %s', async (_name, body, expected) => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    const child = spawnCore(dataDir, token);
    let out = '';
    child.stdout?.on('data', (d) => { out += String(d); });
    const record = await waitForDiscoveryRecord(dataDir);
    const exitPromise = new Promise<number | null>((resolve) => child.once('exit', resolve));
    const post = (payload: unknown, key: string) => fetch(`http://127.0.0.1:${record.port}/v1/core/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key, 'X-Client-Id': 'test' },
      body: JSON.stringify(payload),
    });
    expect((await post(body(record, dataDir), 'first')).status).toBe(202);
    // A second request while the first shutdown runs cannot turn it into a quit.
    await post({ expectedInstanceId: record.instanceId, expectedDataDir: dataDir, intent: 'quit' }, 'second').catch(() => undefined);
    expect(await exitPromise).toBe(0);
    const started = out.split(/\r?\n/).filter((l) => l.includes('shutdown: started, intent'));
    expect(started).toHaveLength(1);
    expect(started[0]).toContain(`shutdown: started, intent ${expected}`);
    expect(fs.existsSync(path.join(dataDir, 'core.json'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'core.lock'))).toBe(false);
  });

  it('restart persists prior state (project survives process restart)', async () => {
    const dataDir = makeDataDir();
    const token = 'integration-test-token';
    const first = spawnCore(dataDir, token);
    const record1 = await waitForDiscoveryRecord(dataDir);

    const createRes = await fetch(`http://127.0.0.1:${record1.port}/v1/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'k1', 'X-Client-Id': 'test' },
      body: JSON.stringify({ name: 'JUGAAD' }),
    });
    expect(createRes.status).toBe(201);

    const exitPromise = new Promise<void>((resolve) => first.once('exit', () => resolve()));
    await fetch(`http://127.0.0.1:${record1.port}/v1/core/shutdown`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'shutdown-2', 'X-Client-Id': 'test' },
      body: JSON.stringify({}),
    });
    await exitPromise;
    await new Promise((r) => setTimeout(r, 150));

    const second = spawnCore(dataDir, token);
    const record2 = await waitForDiscoveryRecord(dataDir);
    expect(record2.instanceId).not.toBe(record1.instanceId);

    const listRes = await fetch(`http://127.0.0.1:${record2.port}/v1/projects`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Client-Id': 'test' },
    });
    const list = await listRes.json();
    expect(list.projects.some((p: { name: string }) => p.name === 'JUGAAD')).toBe(true);
  });
  // The failure is raised inside the real Core process by a preloaded script (no test hook in the product code).
  for (const kind of ['uncaughtException', 'unhandledRejection'] as const) {
    it(`leaves one dated last-words line and exits non-zero on an ${kind}, without the token`, async () => {
      const dataDir = makeDataDir();
      const token = 'last-words-secret-token';
      const preload = path.join(dataDir, 'fail-later.cjs');
      fs.writeFileSync(preload, kind === 'uncaughtException'
        ? "setTimeout(() => { const t = process.env.KARKEDIKHA_CORE_TOKEN; throw new Error('boom ' + t + ' ' + 'x'.repeat(1952) + t); }, 4000);"
        : "setTimeout(() => { Promise.reject(new Error('boom ' + process.env.KARKEDIKHA_CORE_TOKEN)); }, 4000);");
      const child = spawnCore(dataDir, token, { NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` });
      let out = '';
      child.stdout?.on('data', (d) => { out += String(d); });
      child.stderr?.on('data', () => undefined);
      const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve));
      expect(exitCode).not.toBe(0);
      const lines = out.split(/\r?\n/).filter((l) => l.includes(`fatal ${kind}, the Core is exiting`));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\[karkedikha-core \d{4}-\d{2}-\d{2}T/);
      expect(lines[0]).toContain('boom [token]');
      expect(out).not.toContain(token);
      // "Error: boom " (12) + token (23) + space + 1952 x: the second token starts at 1988, so cutting the raw text at
      // 2000 before removing the token would leave its first 12 characters. No part of it may remain.
      expect(out).not.toContain(token.slice(0, 8));
    });
  }
});
