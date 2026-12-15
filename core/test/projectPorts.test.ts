import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  allocateSequentialPort,
  createProjectPortsController,
  previewLaunchConfigEdit,
  readProjectPortsConfig,
  resolveExecutable,
  writeProjectPortsConfig,
} from '../runtime/projectPorts';
import type { ListeningPort } from '../runtime/software/inventory';

function tmpDir(): string { return fs.mkdtempSync(path.join(os.tmpdir(), 'pp-')); }

function listener(port: number, pid: number, processName: string | null = 'node.exe'): ListeningPort {
  return { port, address: '127.0.0.1', pid, processName, executablePath: null, pandeshService: null, windowsService: null };
}

/** A disposable dev-server fixture: a .env file with PORT=. */
function devFixture(): { folder: string } {
  const folder = tmpDir();
  fs.writeFileSync(path.join(folder, '.env'), 'NODE_ENV=development\nPORT=3000\n');
  return { folder };
}

/** A disposable Compose fixture: a two-service docker-compose.yml. */
function composeFixture(): { folder: string } {
  const folder = tmpDir();
  fs.writeFileSync(path.join(folder, 'docker-compose.yml'), [
    'services:',
    '  db:',
    '    image: postgres:16',
    '    ports:',
    '      - "5432:5432"',
    '  web:',
    '    build: .',
    '    ports:',
    '      - "8080:80"',
    '',
  ].join('\n'));
  return { folder };
}

/** A disposable inference-server fixture: a JSON launch config with a nested port field. */
function inferenceFixture(): { folder: string } {
  const folder = tmpDir();
  fs.writeFileSync(path.join(folder, 'inference.json'), `${JSON.stringify({ server: { host: '127.0.0.1', port: 11500 } }, null, 2)}\n`);
  return { folder };
}

describe('allocateSequentialPort', () => {
  it('skips saved claims and active listeners, then returns the next free port', () => {
    const range = { start: 5000, end: 5003 };
    const claimed = new Set([5000, 5001]);
    const active = new Set([5002]);
    expect(allocateSequentialPort(range, claimed, active)).toBe(5003);
  });

  it('returns null when the whole range is taken', () => {
    const range = { start: 5000, end: 5001 };
    expect(allocateSequentialPort(range, new Set([5000]), new Set([5001]))).toBeNull();
  });

  it('always skips an excluded port, even when it is otherwise free — Change Port never "changes" onto the current port', () => {
    const range = { start: 5000, end: 5001 };
    expect(allocateSequentialPort(range, new Set(), new Set(), 5000)).toBe(5001);
  });
});

describe('previewLaunchConfigEdit', () => {
  it('env_file: rewrites an existing PORT= line and leaves the rest untouched', () => {
    const content = 'NODE_ENV=development\nPORT=3000\nOTHER=1\n';
    const preview = previewLaunchConfigEdit({ kind: 'env_file', file: '.env', variable: 'PORT' }, content, 4321);
    expect(preview.after).toBe('NODE_ENV=development\nPORT=4321\nOTHER=1\n');
    expect(preview.changed).toBe(true);
    expect(preview.summary).toContain('3000');
    expect(preview.summary).toContain('4321');
  });

  it('env_file: appends the variable when it is not set yet', () => {
    const preview = previewLaunchConfigEdit({ kind: 'env_file', file: '.env', variable: 'PORT' }, 'NODE_ENV=development', 4321);
    expect(preview.after).toBe('NODE_ENV=development\nPORT=4321\n');
  });

  it('compose_file: rewrites only the matching service\'s host port, byte for byte elsewhere', () => {
    const { folder } = composeFixture();
    const content = fs.readFileSync(path.join(folder, 'docker-compose.yml'), 'utf8');
    const preview = previewLaunchConfigEdit({ kind: 'compose_file', file: 'docker-compose.yml', service: 'db', containerPort: 5432 }, content, 5433);
    expect(preview.after).toContain('      - "5433:5432"');
    expect(preview.after).toContain('      - "8080:80"'); // the other service's mapping is untouched
    expect(preview.after.split('\n').length).toBe(content.split('\n').length); // same shape, one line changed
    expect(preview.summary).toBe('db.ports: 5432:5432 -> 5433:5432');
  });

  it('compose_file: reports when the service or the container port is not found, without changing anything', () => {
    const { folder } = composeFixture();
    const content = fs.readFileSync(path.join(folder, 'docker-compose.yml'), 'utf8');
    const missingService = previewLaunchConfigEdit({ kind: 'compose_file', file: 'docker-compose.yml', service: 'cache', containerPort: 6379 }, content, 6380);
    expect(missingService.changed).toBe(false);
    expect(missingService.summary).toContain('not found');
    const missingPort = previewLaunchConfigEdit({ kind: 'compose_file', file: 'docker-compose.yml', service: 'db', containerPort: 9999 }, content, 1234);
    expect(missingPort.changed).toBe(false);
    expect(missingPort.summary).toContain('no port mapping');
  });

  it('json_field: sets a nested field and leaves the rest of the document shaped the same', () => {
    const content = `${JSON.stringify({ server: { host: '127.0.0.1', port: 11500 } }, null, 2)}\n`;
    const preview = previewLaunchConfigEdit({ kind: 'json_field', file: 'inference.json', field: 'server.port' }, content, 11600);
    expect(JSON.parse(preview.after)).toEqual({ server: { host: '127.0.0.1', port: 11600 } });
    expect(preview.summary).toBe('server.port: 11500 -> 11600');
  });
});

describe('Project Ports controller', () => {
  it('reports a configured workload with no live listener as a stopped reservation', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [] });
    const workload = await controller.configure({
      label: 'API dev server', folder, kind: 'dev', preferredPort: 4100,
      launchCommand: { command: 'node', args: ['server.js'] },
      launchConfig: { kind: 'env_file', file: '.env', variable: 'PORT' },
    });
    const [view] = await controller.list();
    expect(workload.assignedPort).toBe(4100);
    expect(view.status).toBe('stopped');
    expect(view.actualListener).toBeNull();
    expect(view.supportsLifecycle).toBe(true);
    expect(view.supportsChangePort).toBe(true);
  });

  it('reports a foreign listener on the assigned port as a conflict, and refuses Start', async () => {
    const dataDir = tmpDir();
    const { folder } = composeFixture();
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [listener(5432, 9999, 'postgres.exe')] });
    await controller.configure({
      label: 'Postgres (compose)', folder, kind: 'compose', preferredPort: 5432,
      launchConfig: { kind: 'compose_file', file: 'docker-compose.yml', service: 'db', containerPort: 5432 },
    });
    const [view] = await controller.list();
    expect(view.status).toBe('conflict');
    expect(view.actualListener).toEqual({ port: 5432, pid: 9999, processName: 'postgres.exe' });
    expect(view.supportsLifecycle).toBe(false); // no launchCommand: Start/Stop is not offered

    const start = await controller.start(view.id);
    expect(start.started).toBe(false);
    expect(start.reason).toContain('no configured launch command');
  });

  it('previews and applies a successful rebind onto the next free port, skipping another workload\'s claim and a live listener', async () => {
    const dataDir = tmpDir();
    const { folder: composeFolder } = composeFixture();
    const { folder: inferenceFolder } = inferenceFixture();
    let listeners: ListeningPort[] = [listener(11500, 7777, 'other-model-server.exe'), listener(4101, 1234, 'something-else.exe')];
    const controller = createProjectPortsController({ dataDir, listListeners: async () => listeners });
    writeProjectPortsConfig(dataDir, { range: { start: 4100, end: 4110 }, workloads: [] });
    await controller.configure({ label: 'Postgres (compose)', folder: composeFolder, kind: 'compose', preferredPort: 4100 });
    const inference = await controller.configure({
      label: 'Local inference server', folder: inferenceFolder, kind: 'inference', preferredPort: 11500,
      launchCommand: { command: 'inference-server', args: ['--config', 'inference.json'] },
      launchConfig: { kind: 'json_field', file: 'inference.json', field: 'server.port' },
    });

    const [, inferenceView] = await controller.list();
    expect(inferenceView.status).toBe('conflict'); // pid 7777 is not Pandesh's

    const preview = await controller.previewChangePort(inference.id);
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error('expected a preview');
    // 4100 is claimed by the compose workload and 4101 has a live listener: the next free port is 4102.
    expect(preview.port).toBe(4102);
    expect(preview.summary).toBe('server.port: 11500 -> 4102');

    const applied = await controller.applyChangePort(inference.id, preview.port);
    expect(applied).toEqual({ ok: true, port: 4102 });

    const cfg = readProjectPortsConfig(dataDir);
    expect(cfg.workloads.find((w) => w.id === inference.id)?.assignedPort).toBe(4102);
    expect(JSON.parse(fs.readFileSync(path.join(inferenceFolder, 'inference.json'), 'utf8')).server.port).toBe(4102);

    // Rebind worked: nothing is listening on 4102, so it is no longer a conflict.
    listeners = [listener(4100, 1234, 'docker.exe')];
    const [, rebound] = await controller.list();
    expect(rebound.status).toBe('stopped');
    expect(rebound.assignedPort).toBe(4102);
  });

  it('rolls back a failed apply, leaving the launch config file and the persisted assignment untouched', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    const original = fs.readFileSync(path.join(folder, '.env'), 'utf8');
    const writes: string[] = [];
    // Simulates a filesystem that accepts the write call but never actually changes the file
    // (e.g. a permissions or sync problem): readFileFn always answers with the original content.
    const controller = createProjectPortsController({
      dataDir,
      listListeners: async () => [],
      writeFileFn: (_file, content) => { writes.push(content); },
      readFileFn: () => original,
      existsFn: () => true,
    });
    const workload = await controller.configure({
      label: 'API dev server', folder, kind: 'dev', preferredPort: 4100,
      launchConfig: { kind: 'env_file', file: '.env', variable: 'PORT' },
    });
    const result = await controller.applyChangePort(workload.id, 4101);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('did not take effect'), rolledBack: true });
    // The attempted new content, then the rollback write restoring exactly the original.
    expect(writes).toHaveLength(2);
    expect(writes[1]).toBe(original);
    const cfg = readProjectPortsConfig(dataDir);
    expect(cfg.workloads.find((w) => w.id === workload.id)?.assignedPort).toBe(4100);
  });

  it('start(): recheck on launch refuses a port already used by a process Pandesh did not start', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [listener(4100, 555, 'other.exe')] });
    const workload = await controller.configure({
      label: 'API dev server', folder, kind: 'dev', preferredPort: 4100,
      launchCommand: { command: 'node', args: ['server.js'] },
      launchConfig: { kind: 'env_file', file: '.env', variable: 'PORT' },
    });
    const result = await controller.start(workload.id);
    expect(result.started).toBe(false);
    expect(result.reason).toContain('already in use');
  });

  it('start(): verifies ownership after bind and succeeds once the port is really listening as the spawned pid', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    // Call sequence: 1) configure()'s own availability check, 2) start()'s recheck-on-launch
    // (before spawning — must still be empty), 3) start()'s verify-ownership-after-bind.
    let callCount = 0;
    const controller = createProjectPortsController({
      dataDir,
      listListeners: async () => {
        callCount += 1;
        return callCount <= 2 ? [] : [listener(4100, 4242, 'node.exe')];
      },
      spawnFn: () => ({ pid: 4242 } as unknown as import('node:child_process').ChildProcess),
    });
    const workload = await controller.configure({
      label: 'API dev server', folder, kind: 'dev', preferredPort: 4100,
      launchCommand: { command: 'node', args: ['server.js'] },
      launchConfig: { kind: 'env_file', file: '.env', variable: 'PORT' },
    });
    const result = await controller.start(workload.id);
    expect(result).toEqual({ started: true, port: 4100 });
  });

  it('start(): refuses when the port binds as a pid that is neither the one Pandesh spawned nor one it started', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    let callCount = 0;
    const controller = createProjectPortsController({
      dataDir,
      listListeners: async () => {
        callCount += 1;
        return callCount <= 2 ? [] : [listener(4100, 9999, 'raced-us.exe')];
      },
      listProcesses: async () => [{ pid: 4242, parentPid: 1, createdMs: 2000 }, { pid: 9999, parentPid: 1, createdMs: 1000 }],
      spawnFn: () => ({ pid: 4242 } as unknown as import('node:child_process').ChildProcess),
    });
    const workload = await controller.configure({
      label: 'API dev server', folder, kind: 'dev', preferredPort: 4100,
      launchCommand: { command: 'node', args: ['server.js'] },
      launchConfig: { kind: 'env_file', file: '.env', variable: 'PORT' },
    });
    const result = await controller.start(workload.id);
    expect(result.started).toBe(false);
    expect(result.reason).toContain('pid 9999');
    const [view] = await controller.list();
    expect(view.status).toBe('conflict'); // the listener is not this workload's process (its own record is kept so it can still be stopped)
  });

  it('stop(): delegates to the shared managed-service registry and reports when nothing is registered', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [] });
    const workload = await controller.configure({ label: 'API dev server', folder, kind: 'dev', preferredPort: 4100 });
    const result = await controller.stop(workload.id);
    expect(result.stopped).toBe(false);
    expect(result.reason).toContain('not registered');
  });

  it('restart(): a service that is not running is simply started (nothing to stop)', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    let spawned = 0;
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [], spawnFn: () => { spawned += 1; return { pid: 4242 } as unknown as import('node:child_process').ChildProcess; } });
    const workload = await controller.configure({ label: 'Voice Studio', folder, kind: 'inference', preferredPort: 4100, launchCommand: { command: 'node', args: ['server.js'] } });
    const result = await controller.restart(workload.id, { sleep: async () => undefined });
    expect(result.restarted).toBe(true);
    expect(spawned).toBe(1);
  });

  it('restart(): never starts over a port someone else still holds, and says who holds it', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    let spawned = 0;
    let t = 0;
    const controller = createProjectPortsController({
      dataDir,
      now: () => t,
      listListeners: async () => [listener(4100, 777, 'python.exe')],
      spawnFn: () => { spawned += 1; return { pid: 4242 } as unknown as import('node:child_process').ChildProcess; },
    });
    // configure() refuses a port that is in use, so register while it is free, then let python take it.
    const free = createProjectPortsController({ dataDir, listListeners: async () => [] });
    const workload = await free.configure({ label: 'Voice Studio', folder, kind: 'inference', preferredPort: 4100, launchCommand: { command: 'node', args: ['server.js'] } });
    const result = await controller.restart(workload.id, { waitMs: 2_000, pollMs: 500, sleep: async (ms) => { t += ms; } });
    expect(result.restarted).toBe(false);
    expect(result.reason).toContain('python.exe (pid 777)');
    expect(spawned).toBe(0);
  });

  it('resolveExecutable(): a bare launch command is recorded as the full path PATH gives it', () => {
    const dir = path.join('C:', 'Windows', 'System32', 'WindowsPowerShell', 'v1.0');
    const env = { PATH: ['C:\\nope', dir].join(path.delimiter), PATHEXT: '.COM;.EXE' };
    const found = path.join(dir, process.platform === 'win32' ? 'powershell.EXE' : 'powershell');
    expect(resolveExecutable('powershell', env, (p) => p === found)).toBe(found);
    expect(resolveExecutable('powershell.exe', env, (p) => p === path.join(dir, 'powershell.exe'))).toBe(path.join(dir, 'powershell.exe'));
    expect(resolveExecutable('D:\\tools\\x.exe', env, () => false)).toBe('D:\\tools\\x.exe');
    expect(resolveExecutable('missing-tool', env, () => false)).toBe('missing-tool');
  });

  it('restart(): a workload without a launch command is refused', async () => {
    const dataDir = tmpDir();
    const { folder } = devFixture();
    const controller = createProjectPortsController({ dataDir, listListeners: async () => [] });
    const workload = await controller.configure({ label: 'Voice Studio', folder, kind: 'inference', preferredPort: 4100 });
    expect((await controller.restart(workload.id)).reason).toContain('no configured launch command');
  });
});
