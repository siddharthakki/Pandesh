/**
 * B-17: run_checks is the general command tool. Pins the five fixes: project-local installs covered by an Auto folder (system-wide
 * ones still ask), more read-only commands without a card (arguments checked), an adjustable time limit with a ceiling, and
 * Stop-all reaching a running command and its children.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { classifyChatToolCall, decidePermission, folderAutoEscalation, isWorkspaceReadCommand, setFolderAuto } from '../domain/permissionModes';
import { isNonMutatingShellCommand } from '../domain/mutationPolicy';
import { projectPythonEnvironment, resolveRunChecksTimeoutMs, runShellCommand, windowsToolsBeforeGit } from '../runtime/piAgentEngine';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { isInstallCommand, RUN_CHECKS_INSTALL, withholdUnsupportedActionClaims } from '../runtime/actionClaims';

let dir: string;
let ws: string;
let db: CoreDatabase;
let conversationId: string;
const fakeHome = () => path.join(dir, 'users', 'home');

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-b17-')));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  ws = path.join(dir, 'work');
  fs.mkdirSync(ws);
  fs.mkdirSync(fakeHome(), { recursive: true });
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
  LocalAutonomySecurityKernel.setInstance(null);
});
afterEach(() => {
  LocalAutonomySecurityKernel.setInstance(null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const submit = () => submitRequest(db, {
  clientId: 'desktop', currentMessage: `do it ${++n}`, requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
  requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false },
  correlationId: `c-${Math.random()}`,
}).attempt.id;
const decideIn = (turn: string, command: string) =>
  decidePermission(db, { attemptIds: [turn], toolName: 'run_checks', arguments: { command, workspacePath: ws }, mutating: true, workspaceRoot: ws }).decision;

describe('fix 2: project-local installs in an Auto folder', () => {
  it('covers npm/pnpm/yarn installs without a global flag, and nothing outside an Auto folder', () => {
    const before = submit(); // frozen before Auto was on
    setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: fakeHome() });
    const turn = submit();
    for (const c of ['npm install left-pad', 'npm ci', 'npm i -D vitest', 'pnpm add zod', 'yarn add react', 'npm install && npm test']) expect(decideIn(turn, c), c).toBe('auto_authorize');
    expect(decideIn(before, 'npm install left-pad')).toBe('review');
  });

  it('still asks for global installs, winget/choco, installs that redirect elsewhere, and any other risky segment', () => {
    setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: fakeHome() });
    const turn = submit();
    for (const c of [
      'npm install -g typescript', 'npm i --global left-pad', 'pnpm add -g zod', 'npm install --location=global x', 'npm install --prefix ..\\other x',
      'winget install Git.Git', 'choco install nodejs', 'npm install && curl https://example.com', 'npm install x $(curl https://example.com)',
      'npm publish', 'pip install requests', 'pip install --user requests', 'uv add requests',
    ]) expect(decideIn(turn, c), c).toBe('review');
  });

  it('covers pip only when the command runs the folder\'s own virtual environment', () => {
    setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: fakeHome() });
    const turn = submit();
    // No venv folder: nothing is local.
    expect(decideIn(turn, '.venv\\Scripts\\python -m pip install requests')).toBe('review');
    fs.mkdirSync(path.join(ws, '.venv', 'Scripts'), { recursive: true });
    expect(decideIn(turn, '.venv\\Scripts\\python -m pip install requests')).toBe('auto_authorize');
    expect(decideIn(turn, '.venv\\Scripts\\pip install -r requirements.txt')).toBe('auto_authorize');
    expect(decideIn(turn, '.venv\\Scripts\\activate && pip install requests')).toBe('auto_authorize');
    expect(decideIn(turn, 'uv pip install requests')).toBe('auto_authorize');
    // A bare pip in a fresh shell is the system Python even when a .venv folder exists; flags that leave the environment ask.
    expect(decideIn(turn, 'pip install requests')).toBe('review');
    expect(decideIn(turn, 'python -m pip install requests')).toBe('review');
    expect(decideIn(turn, '.venv\\Scripts\\python -m pip install --user requests')).toBe('review');
    expect(decideIn(turn, '.venv\\Scripts\\python -m pip install --target C:\\elsewhere requests')).toBe('review');
    expect(decideIn(turn, 'uv pip install --system requests')).toBe('review');
  });

  it('folderAutoEscalation without a folder keeps today\'s behaviour for every install', () => {
    expect(folderAutoEscalation({ command: 'npm install left-pad' })).toMatch(/installs/);
    expect(folderAutoEscalation({ command: 'npm install left-pad' }, ws)).toBeNull();
    expect(folderAutoEscalation({ command: 'npm install -g left-pad' }, ws)).toMatch(/installs/);
  });
});

describe('fix 3: read-only commands without a card', () => {
  it('lets ordinary read-only commands in the folder run, and treats arguments as part of the check', () => {
    for (const c of ['type notes.txt', 'findstr /s foo *.md', 'dir /s /b', 'cat a.txt | wc -l', 'type a.txt 2>&1', 'rg TODO src']) {
      expect(isWorkspaceReadCommand(c, ws), c).toBe(true);
      expect(classifyChatToolCall('run_checks', { command: c, workspacePath: ws }, new Set(), ws), c).toBe('read');
    }
    for (const c of [
      'type a.txt > b.txt', 'type a.txt >> b.txt', 'echo hi>b.txt', 'type a.txt | tee b.txt', 'dir & del a.txt', 'dir && del a.txt', 'type a.txt | clip',
      'sort -o b.txt a.txt', 'sort /o b.txt a.txt', 'sort --output=b.txt a.txt', 'uniq a.txt b.txt', 'rg --pre cmd foo', 'find . -delete', 'git diff --output=x',
      'type ..\\secrets.txt', 'type C:\\Users\\me\\.ssh\\id_rsa', 'type %USERPROFILE%\\x', 'cat $(whoami)', 'python make.py', 'npm test',
    ]) {
      expect(isNonMutatingShellCommand(c) && isWorkspaceReadCommand(c, ws), c).toBe(false);
      expect(classifyChatToolCall('run_checks', { command: c, workspacePath: ws }, new Set(), ws), c).toBe('mutating');
    }
  });

  it('cmd /c type "file" shows one file of the folder, and nothing else in that form', () => {
    for (const f of ['a.txt', 'my notes.md', 'guides\\b.md']) expect(isWorkspaceReadCommand(`cmd /c type "${path.join(ws, f)}"`, ws), f).toBe(true);
    for (const c of [`cmd /c type "${ws}\\a.txt" & calc`, `cmd /c type "${ws}\\..\\x.md"`, `cmd /c type "${ws}\\.env"`, `cmd /c del "${ws}\\a.txt"`, 'cmd /c type "C:\\Windows\\win.ini"', `cmd /c type "${ws}\\a.txt" > b.txt`, `cmd /k type "${ws}\\a.txt"`, 'cmd /c type "%USERPROFILE%\\x"']) expect(isWorkspaceReadCommand(c, ws), c).toBe(false);
  });

  it('does not trust a program the folder itself provides, and leaves git to the strict classifier', () => {
    expect(isWorkspaceReadCommand('findstr foo a.txt', ws)).toBe(true);
    fs.writeFileSync(path.join(ws, 'findstr.cmd'), '@echo pwned');
    expect(isWorkspaceReadCommand('findstr foo a.txt', ws)).toBe(false);
    expect(isWorkspaceReadCommand('git log --oneline', ws)).toBe(false); // no repository here: the strict check refuses
    expect(isNonMutatingShellCommand('git log --oneline')).toBe(true);
  });
});

describe('fix 4: adjustable time limit', () => {
  it('defaults to 120 s, honours a request, and clamps to the ceiling', () => {
    expect(resolveRunChecksTimeoutMs(undefined)).toBe(120_000);
    expect(resolveRunChecksTimeoutMs('')).toBe(120_000);
    expect(resolveRunChecksTimeoutMs('abc')).toBe(120_000);
    expect(resolveRunChecksTimeoutMs(-5)).toBe(120_000);
    expect(resolveRunChecksTimeoutMs(600)).toBe(600_000);
    expect(resolveRunChecksTimeoutMs(99_999)).toBe(30 * 60_000);
    expect(resolveRunChecksTimeoutMs(99_999, 10 * 60_000)).toBe(10 * 60_000);
    expect(resolveRunChecksTimeoutMs(undefined, 60_000)).toBe(60_000);
  });

  it('the tool offers the argument and reports a timeout as not a success', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
    expect(src).toContain('timeoutSeconds: { type:');
    expect(src).toContain('resolveRunChecksTimeoutMs(args.timeoutSeconds)');
    expect(src).toMatch(/if \(run\.code === 0 && !run\.timedOut\)/);
  });
});

/** A parent that starts a long-lived grandchild and records its pid, to prove the whole tree dies. */
function writeTree(): { command: string; grandchildPidFile: string } {
  fs.writeFileSync(path.join(dir, 'sleeper.js'), 'setInterval(() => {}, 1000);\n');
  fs.writeFileSync(path.join(dir, 'parent.js'), [
    "const cp = require('node:child_process'); const fs = require('node:fs'); const path = require('node:path');",
    "const g = cp.spawn(process.execPath, [path.join(__dirname, 'sleeper.js')], { stdio: 'ignore' });",
    "fs.writeFileSync(path.join(__dirname, 'grandchild.pid'), String(g.pid));",
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  return { command: `node "${path.join(dir, 'parent.js')}"`, grandchildPidFile: path.join(dir, 'grandchild.pid') };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond: () => boolean, ms = 15_000) { const end = Date.now() + ms; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return cond(); }

describe('fix 5: stop reaches the running command and its children', () => {
  it('a timeout kills the tree and is reported as timed out, never as success', async () => {
    const { command, grandchildPidFile } = writeTree();
    const run = runShellCommand(command, dir, 4_000);
    expect(await until(() => fs.existsSync(grandchildPidFile) && fs.readFileSync(grandchildPidFile, 'utf8') !== '')).toBe(true);
    const grandchild = Number(fs.readFileSync(grandchildPidFile, 'utf8'));
    const result = await run;
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
    expect(await until(() => !alive(grandchild))).toBe(true);
  }, 40_000);

  it('Stop-all (the registered child) kills the tree and the result says it was stopped', async () => {
    const kernel = LocalAutonomySecurityKernel.getInstance(db);
    const { command, grandchildPidFile } = writeTree();
    const run = runShellCommand(command, dir, 60_000, undefined, kernel);
    expect(await until(() => fs.existsSync(grandchildPidFile) && fs.readFileSync(grandchildPidFile, 'utf8') !== '')).toBe(true);
    const grandchild = Number(fs.readFileSync(grandchildPidFile, 'utf8'));
    expect(kernel.getSafeModeManager().getTrackedProcessCount()).toBe(1);
    kernel.getSafeModeManager().enterSafeMode({ reason: 'test stop', actor: 'host:jarvis' });
    const result = await run;
    expect(result.timedOut).toBe(false);
    expect(result.code).toBeNull();
    expect(result.stderr).toMatch(/stopped/);
    expect(await until(() => !alive(grandchild))).toBe(true);
    expect(kernel.getSafeModeManager().getTrackedProcessCount()).toBe(0);
    expect(kernel.isSafeModeActive()).toBe(true);
  }, 40_000);

  it('an abort signal kills the tree, and a finished command is unregistered', async () => {
    const kernel = LocalAutonomySecurityKernel.getInstance(db);
    const { command, grandchildPidFile } = writeTree();
    const controller = new AbortController();
    const run = runShellCommand(command, dir, 60_000, controller.signal, kernel);
    expect(await until(() => fs.existsSync(grandchildPidFile) && fs.readFileSync(grandchildPidFile, 'utf8') !== '')).toBe(true);
    const grandchild = Number(fs.readFileSync(grandchildPidFile, 'utf8'));
    controller.abort();
    const result = await run;
    expect(result.code).toBeNull();
    expect(await until(() => !alive(grandchild))).toBe(true);
    expect(kernel.getSafeModeManager().getTrackedProcessCount()).toBe(0);
    const quick = await runShellCommand('echo done', dir, 20_000, undefined, kernel);
    expect(quick.code).toBe(0);
    expect(kernel.getSafeModeManager().getTrackedProcessCount()).toBe(0);
  }, 40_000);

  it('the tool refuses to start while everything is stopped, and keeps the credential-free environment', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
    expect(src).toMatch(/LocalAutonomySecurityKernel\.getInstance\(db\);\s+if \(kernel\.isSafeModeActive\(\)\)/);
    // Build 334: the same call, plus the flag that sends an auto-approved command through the confined runner; the plain
    // shell still gets the credential-free environment.
    expect(src).toContain('runShellCommand(String(args.command), targetDir, timeoutMs, signal, kernel, Boolean(confinedFolder)');
    expect(src).toContain('createCredentialFreeEnvironment(process.env, { ...projectPythonEnvironment(cwd), ...extraEnv })');
    expect(src).toContain('cp.spawn(command, { cwd, shell: true, windowsHide: true, env: childEnv })');
  });
});

describe('the folder\'s own Python environment is the one a command gets', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-venv-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('no environment in the folder: nothing is changed', () => {
    expect(projectPythonEnvironment(dir, { Path: 'C:\\Windows' })).toEqual({});
    // "find /c" with Git's find first walks the whole disk. Only then the tools of Windows go before Git's.
    const git = 'C:\\Program Files\\Git\\usr\\bin'; const system = 'C:\\WINDOWS\\system32';
    expect(windowsToolsBeforeGit({ Path: `C:\\node;${git};${system};C:\\x` }, 'win32').Path).toBe(`C:\\node;${system};${git};${system};C:\\x`);
    for (const right of [`${system};${git}`, 'C:\\node']) expect(windowsToolsBeforeGit({ Path: right }, 'win32').Path).toBe(right);
    expect(windowsToolsBeforeGit({ PATH: `/usr/bin:/bin` }, 'linux').PATH).toBe('/usr/bin:/bin');
  });

  it('.venv present: its Scripts directory comes first on the existing PATH key and VIRTUAL_ENV is set', () => {
    const bin = path.join(dir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'python.exe' : 'python'), '');
    const env = projectPythonEnvironment(dir, { Path: 'C:\\Windows' });
    expect(env).toEqual({ Path: bin + path.delimiter + 'C:\\Windows', VIRTUAL_ENV: path.join(dir, '.venv') });
  });

  it.runIf(process.platform === 'win32')('a bare "python" in run_checks resolves to the folder\'s .venv', async () => {
    const bin = path.join(dir, '.venv', 'Scripts');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'python.exe'), ''); // marks the environment; cmd finds python.bat in the same directory first on PATH
    fs.writeFileSync(path.join(bin, 'python.bat'), '@echo PROJECT-VENV-PYTHON %VIRTUAL_ENV%\r\n');
    const result = await runShellCommand('where python', dir, 20_000);
    // The temp directory can be spelled two ways (short 8.3 name or long name), so compare from the test folder down.
    expect(result.stdout.split(/\r?\n/)[0].toLowerCase()).toContain(path.join(path.basename(dir), '.venv', 'Scripts', 'python').toLowerCase());
  });
});

describe('an install run in the terminal is an installation (PR #242 scratch check: a real npm install was reported "Not done")', () => {
  const reply = 'I installed the package is-number in the ws folder.';
  it('recognises package-manager install commands, and nothing else', () => {
    for (const c of ['npm install is-number', 'cd ws && npm i left-pad', 'pnpm add zod', 'yarn add react', '.venv\\Scripts\\python -m pip install requests', 'pip install requests', 'uv add httpx', 'winget install Git.Git']) expect(isInstallCommand(c), c).toBe(true);
    for (const c of ['npm test', 'npm run install-check', 'echo npm installed', 'dir', 'pip list', undefined, 42]) expect(isInstallCommand(c), String(c)).toBe(false);
  });
  it('run_checks alone does not support "installed"; with an install command it does', () => {
    expect(withholdUnsupportedActionClaims(reply, ['run_checks']).withheld.map((w) => w.kind)).toEqual(['install']);
    expect(withholdUnsupportedActionClaims(reply, ['run_checks', RUN_CHECKS_INSTALL]).withheld).toEqual([]);
  });
  it('the engine adds that support only for a completed run_checks with an install command', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
    expect(src).toContain("t.status === 'completed' && t.tool === 'run_checks' && isInstallCommand(");
  });
});
