/**
 * Full Access (owner 2026-12-22, rules agreed in Room #557/#558): one person-only switch, for turns a person started on a model on
 * this PC. Default deny: these tests are mostly about what it must NOT cover.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { FULL_ACCESS_TOOLS } from '../domain/fullAccess';
import { retireUnprovenGrants } from '../domain/grantProvenance';
import { activeFullAccessGrants, decidePermission, permissionModesPromptSection, permissionPromptState, sameAuthority, setConfinedRunnerProbe, setConversationPermissionMode, setFullAccess } from '../domain/permissionModes';
import { moveFile } from '../runtime/fileCommit';
import { planFileMove } from '../runtime/fileMove';
import { recordReceipt, saveBeforeImage, undoReceipt } from '../runtime/undoReceipts';

let dir: string;
let ws: string;
let home: string;
let db: CoreDatabase;
let conversationId: string;
const ENV = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-full-access-')));
  // The temp folder sits under the real AppData, so the tests use a stand-in user folder.
  home = path.join(dir, 'users', 'home');
  for (const d of ['AppData/Roaming', 'AppData/Local', 'Documents', 'Downloads', '.ssh']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'users', 'someone', 'Documents'), { recursive: true });
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  process.env.APPDATA = path.join(home, 'AppData', 'Roaming');
  process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
  ws = path.join(dir, 'work', 'project');
  fs.mkdirSync(ws, { recursive: true });
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
});
afterEach(() => {
  db.close();
  setConfinedRunnerProbe(() => false);
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const submit = (over: Record<string, unknown> = {}) => submitRequest(db, {
  clientId: 'desktop', currentMessage: `do it ${++n}`, requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
  requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false },
  correlationId: `c-${Math.random()}`, personOrigin: true, ...over,
} as Parameters<typeof submitRequest>[1]).attempt.id;
const on = () => setFullAccess(db, { on: true, actor: 'host:desktop', hostVerified: true });
const decide = (attemptId: string, toolName: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  decidePermission(db, { attemptIds: [attemptId], toolName, arguments: args, mutating: true, workspaceRoot: ws, localModelTurn: true, ...more });
const covered = (attemptId: string, toolName: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) => {
  const d = decide(attemptId, toolName, args, more);
  return d.decision === 'auto_authorize' && d.category === 'full_access';
};
const newFile = (name = 'a.txt') => ({ filePath: path.join(home, 'Documents', name) });

describe('Full Access: who has it', () => {
  it('only a person turns it on; anyone may turn it off', () => {
    expect(() => setFullAccess(db, { on: true, actor: 'model', hostVerified: false })).toThrow();
    expect(activeFullAccessGrants(db)).toHaveLength(0);
    on();
    on();
    expect(activeFullAccessGrants(db)).toHaveLength(1);
    setFullAccess(db, { on: false, actor: 'client:x' });
    expect(activeFullAccessGrants(db)).toHaveLength(0);
  });

  it('a grant no person made is withdrawn at start', () => {
    setFullAccess(db, { on: true, actor: 'client:script', hostVerified: true });
    retireUnprovenGrants(db);
    expect(activeFullAccessGrants(db)).toHaveLength(0);
  });

  it('covers a person\'s turn on a local model, and no other turn', () => {
    on();
    expect(covered(submit(), 'write_file', newFile())).toBe(true);
    // A schedule, an API client, a bot, a delegated agent.
    expect(covered(submit({ personOrigin: undefined }), 'write_file', newFile())).toBe(false);
    const forged = { personOrigin: true, permission: { mode: 'ask', fullAccessIds: [activeFullAccessGrants(db)[0].id] } };
    expect(covered(submit({ toolPermissionPolicy: forged, personOrigin: undefined }), 'write_file', newFile())).toBe(false);
    expect(covered(submit(), 'write_file', newFile(), { localModelTurn: undefined })).toBe(false);
    expect(covered(submit(), 'write_file', newFile(), { localModelTurn: false })).toBe(false);
    expect(covered(submit({ selectedModel: 'qwen3-coder:480b-cloud' }), 'write_file', newFile())).toBe(false);
  });

  it('never widens a running turn, and turning it off counts at the next step', () => {
    const before = submit();
    on();
    expect(covered(before, 'write_file', newFile())).toBe(false);
    const turn = submit();
    const first = decide(turn, 'write_file', newFile());
    expect(first.decision).toBe('auto_authorize');
    setFullAccess(db, { on: false, actor: 'host:desktop' });
    const second = decide(turn, 'write_file', newFile());
    expect(second.decision).toBe('review');
    expect(sameAuthority(first, second)).toBe(false);
    on(); // a new switch-on is a new grant: the old turn does not get it
    expect(covered(turn, 'write_file', newFile())).toBe(false);
  });

  it('Plan Only and a read-only folder still win', () => {
    on();
    expect(decide(submit({ toolPermissionPolicy: { workspaceAccess: 'read' } }), 'write_file', { filePath: path.join(ws, 'a.txt') }).decision).toBe('deny');
    setConversationPermissionMode(db, conversationId, 'plan', 'host:desktop', true);
    expect(decide(submit(), 'write_file', newFile()).decision).toBe('deny');
  });
});

describe('Full Access: files', () => {
  let turn: string;
  beforeEach(() => { on(); turn = submit(); });

  it('covers a new file in ordinary folders on this PC', () => {
    expect(covered(turn, 'write_file', { filePath: path.join(ws, 'src', 'new.ts') })).toBe(true);
    expect(covered(turn, 'write_file', newFile('letter.md'))).toBe(true);
  });

  it.each([
    ['Windows', () => 'C:\\Windows\\a.txt'],
    ['Program Files', () => 'C:\\Program Files\\x\\a.txt'],
    ['ProgramData', () => 'C:\\ProgramData\\x\\a.txt'],
    ['the Startup folder', () => path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'a.bat')],
    ['another person', () => path.join(dir, 'users', 'someone', 'Documents', 'a.txt')],
    ['a drive root', () => `${path.parse(dir).root}a.txt`],
    ['the user folder itself', () => path.join(home, 'a.txt')],
    ['keys', () => path.join(home, '.ssh', 'config')],
    ['an env file', () => path.join(ws, '.env')],
    ['the git folder', () => path.join(ws, '.git', 'config')],
    ['a network share', () => '\\\\server\\share\\a.txt'],
    ['a device path', () => '\\\\?\\C:\\work\\a.txt'],
    ['a relative path with no folder', () => 'a.txt'],
    ['a PowerShell profile', () => path.join(home, 'Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1')],
    ['a PowerShell module', () => path.join(home, 'Documents', 'PowerShell', 'Modules', 'x', 'x.psm1')],
    ['editor tasks', () => path.join(ws, '.vscode', 'tasks.json')],
    ['agent settings', () => path.join(ws, '.claude', 'settings.json')],
    ['package-manager settings', () => path.join(ws, '.npmrc')],
    ['another agent\'s settings', () => path.join(ws, '.opencode', 'x.json')],
    ['a workflow', () => path.join(ws, '.github', 'workflows', 'ci.yml')],
    ['a workspace file', () => path.join(ws, 'x.code-workspace')],
    ['a hidden stream', () => path.join(ws, 'app.py:stream')],
  ])('asks for %s', (_name, target) => {
    expect(covered(turn, 'write_file', { filePath: target() }, { workspaceRoot: null })).toBe(false);
  });

  it('never puts a file where Windows looks for programs', () => {
    const bin = path.join(dir, 'tools');
    fs.mkdirSync(bin);
    expect(covered(turn, 'write_file', { filePath: path.join(bin, 'git.cmd') })).toBe(true);
    const old = process.env.PATH;
    try { process.env.PATH = `${bin};${old}`; expect(covered(turn, 'write_file', { filePath: path.join(bin, 'git.cmd') })).toBe(false); } finally { process.env.PATH = old; }
  });

  it('never writes into Pandesh itself, its install folder or its rollback copies', () => {
    const real = process.execPath;
    const install = path.join(dir, 'apps', 'Pandesh');
    fs.mkdirSync(path.join(install, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(install, 'app', 'out'), { recursive: true });
    try {
      Object.defineProperty(process, 'execPath', { value: path.join(install, 'runtime', 'node.exe'), configurable: true });
      for (const p of ['Pandesh/app/out/core.js', 'Pandesh/Launch-Pandesh.cmd', 'Pandesh/updater/x.js', 'Pandesh-rollback/b1/x.js']) expect([p, covered(turn, 'write_file', { filePath: path.join(dir, 'apps', p) })]).toEqual([p, false]);
      expect(covered(turn, 'write_file', { filePath: path.join(dir, 'apps', 'Other', 'x.txt') })).toBe(true);
    } finally { Object.defineProperty(process, 'execPath', { value: real, configurable: true }); }
  });

  it('follows a junction to where the file really lands', () => {
    const hidden = path.join(home, 'AppData', 'Local', 'inside');
    fs.mkdirSync(hidden);
    fs.symlinkSync(hidden, path.join(ws, 'link'), 'junction');
    expect(covered(turn, 'write_file', { filePath: path.join(ws, 'link', 'a.txt') })).toBe(false);
  });

  it('replaces a file only with its exact previous version saved', () => {
    const file = path.join(ws, 'notes.md');
    fs.writeFileSync(file, 'old');
    expect(covered(turn, 'write_file', { filePath: file })).toBe(false);
    expect(covered(turn, 'write_file', { filePath: file, beforeImageSha256: 'f'.repeat(64) })).toBe(false);
    const image = saveBeforeImage(dir, file)!;
    expect(covered(turn, 'write_file', { filePath: file, beforeImageSha256: image.sha256 })).toBe(true);
    fs.writeFileSync(file, 'edited meanwhile');
    expect(covered(turn, 'write_file', { filePath: file, beforeImageSha256: image.sha256 })).toBe(false);
  });

  it('moves and copies one file anywhere ordinary, never onto another file', () => {
    const from = path.join(home, 'Downloads', 'bill.pdf');
    const to = path.join(home, 'Documents', 'bills', 'bill.pdf');
    fs.writeFileSync(from, 'x');
    const call = (f: string, t: string) => ({ arguments: { from: f, to: t } });
    expect(covered(turn, 'move_file', call(from, to))).toBe(true);
    expect(covered(turn, 'copy_file', call(from, to))).toBe(true);
    expect(covered(turn, 'move_file', call(from, 'C:\\Windows\\bill.pdf'))).toBe(false);
    expect(covered(turn, 'copy_file', call(path.join(home, '.ssh', 'id_rsa'), to))).toBe(false);
    fs.mkdirSync(path.dirname(to));
    fs.writeFileSync(to, 'other');
    expect(covered(turn, 'move_file', call(from, to))).toBe(false);
    // Without Full Access the planner keeps its rule: inside the selected folder only.
    expect(planFileMove({ from, to: path.join(home, 'Documents', 'b.pdf'), workspaceRoot: ws }).ok).toBe(false);
    const plan = planFileMove({ from, to: path.join(home, 'Documents', 'b.pdf'), workspaceRoot: null, anywhere: true });
    expect(plan.ok && moveFile(plan).ok).toBe(true);
  });
});

describe('Full Access: Undo of a replaced file', () => {
  const replace = (file: string) => {
    const before = saveBeforeImage(dir, file)!;
    fs.writeFileSync(file, 'new');
    return recordReceipt(dir, { attemptId: 'a', conversationId, kind: 'replaced', to: file, before })!;
  };

  it('puts back the exact bytes, once', () => {
    const file = path.join(ws, 'x.bin');
    const old = crypto.randomBytes(4096);
    fs.writeFileSync(file, old);
    const r = replace(file);
    expect(undoReceipt(dir, conversationId, r.id).ok).toBe(true);
    expect(fs.readFileSync(file).equals(old)).toBe(true);
    expect(fs.existsSync(r.before!.file)).toBe(false);
    expect(undoReceipt(dir, conversationId, r.id).message).toMatch(/Already undone/);
    expect(fs.readdirSync(ws)).toEqual(['x.bin']);
  });

  it('keeps a newer edit, and says when the saved version is damaged', () => {
    const file = path.join(ws, 'x.txt');
    fs.writeFileSync(file, 'old');
    const r = replace(file);
    fs.writeFileSync(file, 'the person edited this');
    expect(undoReceipt(dir, conversationId, r.id)).toMatchObject({ ok: false });
    expect(fs.readFileSync(file, 'utf8')).toBe('the person edited this');
    fs.writeFileSync(file, 'new');
    fs.writeFileSync(r.before!.file, 'damaged');
    expect(undoReceipt(dir, conversationId, r.id)).toMatchObject({ ok: false });
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
  });
});

describe('Full Access: commands', () => {
  let turn: string;
  const run = (command: string, more: Record<string, unknown> = {}) => covered(turn, 'run_checks', { command, workingDirectory: ws, ...more });
  beforeEach(() => {
    setConfinedRunnerProbe(() => true);
    on();
    turn = submit();
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ scripts: { build: 'tsc && vite build', test: 'vitest run', 'test:unit': 'npm run build && vitest', ship: 'npm run up', up: 'npm publish', postbuild: 'node x.js', clean: 'del out', p: 'git push', start: 'react-scripts start', tidy: 'rm -rf dist && tsc', env: 'cross-env NODE_ENV=production vite build',
      s1: 'npm run --silent up', s2: 'npm run -s up', s3: 'npm run "up"', s4: 'node --run up', s5: 'run-s up', s6: 'concurrently "npm:up"', s7: 'gh-pages -d dist', s8: 'surge dist', s9: 'cross-env X=1 git push', s10: 'tsc & git push', s11: 'rm -rf ../..', s12: 'playwright install',
      s13: 'nyc npm publish', s14: 'npm run build --prefix sub', s15: 'npm run build -w packages/a', s16: 'yarn run build --cwd sub', s17: '..\\..\\x\\tsc.cmd', s18: '\\\\server\\share\\tsc.exe', s19: 'C:\\x\\node.exe app.js', s20: 'tsup --onSuccess "git push"', s21: 'eslint --init', s22: 'vitest init browser' }, dependencies: { ms: '^2.1.0' } }));
    fs.writeFileSync(path.join(ws, 'app.py'), 'print(1)');
    fs.mkdirSync(path.join(ws, 'node_modules', '.bin'), { recursive: true });
    for (const bin of ['tsc', 'vitest', 'jest', 'cross-env', 'concurrently', 'c8', 'eslint', 'tsup', 'nodemon', 'gh-pages', 'nx', 'playwright']) fs.writeFileSync(path.join(ws, 'node_modules', '.bin', `${bin}.cmd`), '');
  });

  it.each(['npm test', 'npm run build', 'npm run build && npm test', 'python app.py --fast', 'python -m pytest -q', 'node --test', 'pytest -q', 'mkdir docs', 'dir /s', 'npm run test:unit -- --watch=false', 'python "app.py"', 'npm start', 'npm -v', 'npm ls', 'npm run tidy', 'npm run env', 'pnpm build', 'yarn build', 'python -u app.py', 'py -3 app.py', 'python -m venv .venv', 'ruff check .', 'mypy .', 'black .', 'pytest app.py::test_x', 'python -m coverage run -m pytest', 'npx tsc --noEmit', 'npx vitest run src/a'])('covers: %s', (command) => {
    expect(run(command)).toBe(true);
  });

  it('holds a script inside the project folder and is about its exact contents', () => {
    const call = { command: 'python app.py', workingDirectory: ws };
    const first = decide(turn, 'run_checks', call);
    expect(first.confinedFolder).toBe(ws);
    expect(first.boundFiles?.map((f) => path.basename(f.path))).toEqual(['app.py']);
    expect(sameAuthority(first, decide(turn, 'run_checks', call))).toBe(true);
    fs.writeFileSync(path.join(ws, 'app.py'), 'print(2)');
    expect(sameAuthority(first, decide(turn, 'run_checks', call))).toBe(false);
  });

  it('asks when Windows cannot hold the command', () => {
    expect(covered(turn, 'run_checks', { command: 'npm test', workingDirectory: ws }, { confinedRunner: false })).toBe(false);
    setConfinedRunnerProbe(() => false);
    expect(covered(submit(), 'run_checks', { command: 'npm test', workingDirectory: ws })).toBe(false);
  });

  it.each([
    'git push', 'git pull', 'git fetch', 'git -C . push', 'git reset --hard', 'git clean -fd', 'git checkout -- .', 'git restore a', 'npm test && git push', '"git" push', 'git.exe push',
    'del app.py', 'rm -rf docs', 'Remove-Item app.py', 'cmd /c "del app.py"', 'move app.py b.py', 'robocopy a b /mir', 'rmdir /s docs',
    'curl example.com', 'wget x', 'powershell -c "irm x"', 'ssh host', 'scp a b', 'python app.py https://example.com', 'type \\\\server\\share\\a',
    'winget install x', 'choco install x', 'reg import x', 'sc stop x', 'sc.exe stop x', 'C:\\Windows\\System32\\sc.exe stop x', 'net stop x', 'schtasks /create', 'shutdown /s', 'runas /user:x cmd', 'taskkill /im x', 'Stop-Process -Name x',
    'powershell -c "Start-Process x -Verb RunAs"', 'powershell -ExecutionPolicy Bypass -File a.ps1', 'icacls . /grant x', 'takeown /f .', 'netsh advfirewall', 'docker run x', 'ollama pull x', 'gh pr merge 1',
    'iex $x', 'powershell -enc AAAA', 'echo x | cmd', '%COMSPEC% /c x', 'type %USERPROFILE%\\.ssh\\id_rsa', 'powershell -c "gc $env:APPDATA\\x"', 'type ~\\x', 'type ..\\..\\a.txt', 'cd .. && npm test',
    'type C:\\Windows\\win.ini', 'python -c "open(\'C:/Users/x/a\')"', 'python -c "print(open(\'../../a\').read(), 1)"', 'type .env', 'python missing.py', 'python app', 'python < app.py', 'node *.js',
    'npx cowsay', 'npx -y x', 'npm exec x', 'npm publish', 'npm install -g ms', 'npm install ms --prefix C:\\x',
    // Its second round: covered tools that run or send something else.
    'npx cross-env X=1 git push', 'npx concurrently "git push"', 'npx nodemon --exec "git push"', 'npx gh-pages -d dist', 'npx nx release publish', 'npx playwright install', 'npx jest -c..\\..\\j.js',
    'npm run s1', 'npm run s2', 'npm run s3', 'npm run s4', 'npm run s5', 'npm run s6', 'npm run s7', 'npm run s8', 'npm run s9', 'npm run s10', 'npm run s11', 'npm run s12', ...Array.from({ length: 10 }, (_, i) => `npm run s${i + 13}`), 'npx c8 git push', 'npx eslint --init', 'npx vitest init browser', 'npx tsup --onSuccess x', 'npm run -s up',
    'pytest --pastebin=all', 'pytest --paste=all', 'python -m coverage run -m twine upload x', 'python -m coverage run -m pip install x', 'python -m mypy --install-types app.py', 'mkdir a,\\\\server\\share\\x', '\\.venv\\Scripts\\python.exe app.py',
    'pytest -c..\\..\\x\\pytest.ini', 'pytest -c ..\\..\\pytest.ini', 'npm\u00a0test', 'npm\u000btest',
    // The adversarial review of 2026-12-22: other spellings, other word orders, other folders.
    'g^it push --force', 'cur^l other.example', 'n^pm publish', 'd^el app.py', 'del/q app.py', 'rd/s/q src', ',del app.py', '(del app.py)', '@del app.py', 'np"m" publish', 'npm test & del app.py', 'npm test | more', 'npm test\ndel app.py',
    'npm --silent publish', 'npm owner add a b', 'npm access public', 'npm dist-tag add x', 'npm --silent install x', 'npm it x', 'npm in x', 'npm clean-install', 'npm up', 'yarn', 'pnpm up', 'uv sync', 'python -m pip -q install x', 'npm --prefix sub test', 'npm test --prefix sub',
    'cd sub && npm ci', 'pushd sub && npm test', 'type nul > app.py', 'copy /y app.py b.py', 'echo x > app.py', 'dir ,\\\\server\\share', 'dir a,\\\\server\\share', 'nslookup data.other.example', 'ping x', 'start www.example.com', 'python -m http.server',
    'python -c "print(1)"', 'node -e "1"', 'powershell -c "gc app.py"', 'tool', 'app.py', 'python app.py:stream', 'python app.py ,\\\\server\\x', 'npm run ship', 'npm run clean', 'npm run p', 'npm run missing', 'cmd /c npm test', 'call npm test', 'for %i in (1) do x',
  ])('asks for: %s', (command) => { expect(run(command)).toBe(false); });

  it('asks when a file of the folder would run instead of the program, or the module', () => {
    expect(run('npm test')).toBe(true);
    fs.writeFileSync(path.join(ws, 'npm.cmd'), 'x');
    expect(run('npm test')).toBe(false);
    fs.writeFileSync(path.join(ws, 'pytest.py'), 'x');
    expect(run('python -m pytest')).toBe(false);
  });

  it('judges the folder the command really runs in', () => {
    fs.mkdirSync(path.join(ws, 'sub'));
    fs.writeFileSync(path.join(ws, 'sub', 'app.py'), 'print(2)');
    const d = decide(turn, 'run_checks', { command: 'python app.py', workingDirectory: path.join(ws, 'sub') });
    expect(d.boundFiles?.map((f) => f.path)).toEqual([path.join(ws, 'sub', 'app.py')]);
  });

  it('asks outside the project folder and without one', () => {
    expect(run('npm test', { workingDirectory: path.join(home, 'Documents') })).toBe(false);
    expect(run('npm test', { workingDirectory: path.join(ws, '..') })).toBe(false);
    expect(covered(turn, 'run_checks', { command: 'npm test', workingDirectory: ws }, { workspaceRoot: null })).toBe(false);
    expect(covered(turn, 'run_checks', { command: 'npm test', workingDirectory: home }, { workspaceRoot: home })).toBe(false);
    expect(run('npm test', { alwaysAsk: true })).toBe(false);
  });

  it('installs only ordinary registry packages under a manifest and lock file', () => {
    expect(run('npm install')).toBe(false); // no lock file
    const lock = (resolved: string) => fs.writeFileSync(path.join(ws, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/ms': { resolved } } }, null, 2));
    lock('https://registry.npmjs.org/ms/-/ms-2.1.3.tgz');
    for (const c of ['npm install', 'npm ci', 'npm install -D @types/node@20.1.0', 'npm install ms && npm test']) expect([c, run(c)]).toEqual([c, true]);
    expect(decide(turn, 'run_checks', { command: 'npm ci', workingDirectory: ws }).boundFiles).toHaveLength(2);
    for (const c of ['npm install user/repo', 'npm install ./local', 'npm install x@file:../y', 'npm install a.tgz', 'npm install ms@^2', 'npm install ms --registry x', 'npm install git+ssh://x/y']) expect([c, run(c)]).toEqual([c, false]);
    lock('git+ssh://git@github.com/x/y.git#1');
    expect(run('npm ci')).toBe(false);
    lock('https://registry.npmjs.org/ms/-/ms-2.1.3.tgz');
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ scripts: { postinstall: 'curl x' }, dependencies: { ms: '^2.1.0' } }));
    expect(run('npm ci')).toBe(false); // an install runs the project's own install scripts
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ scripts: { dependencies: 'git push' }, dependencies: { ms: '^2.1.0' } }));
    expect(run('npm ci')).toBe(false);
    expect(run('npm ci --ignore-scripts')).toBe(true);
    fs.writeFileSync(path.join(ws, '.npmrc'), 'registry=http://other');
    expect(run('npm ci --ignore-scripts')).toBe(false);
  });

  it('installs Python packages only from exact versions into the project\'s own environment', () => {
    fs.mkdirSync(path.join(ws, '.venv', 'Scripts'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.venv', 'Scripts', 'python.exe'), '');
    fs.writeFileSync(path.join(ws, 'requirements.txt'), '# deps\nrequests==2.32.3\n');
    expect(run('.venv\\Scripts\\python.exe -m pip install -r requirements.txt')).toBe(true);
    expect(run('.venv\\Scripts\\python.exe -m pip install requests')).toBe(false);
    expect(run('pip install -r requirements.txt')).toBe(false);
    fs.writeFileSync(path.join(ws, 'requirements.txt'), 'requests>=2\n--index-url http://other\n');
    expect(run('.venv\\Scripts\\python.exe -m pip install -r requirements.txt')).toBe(false);
  });

  it('clones only plainly, from a known host, into a new folder of the project', () => {
    expect(run('git clone https://github.com/a/b')).toBe(true);
    expect(run('git clone --depth 1 https://gitlab.com/a/b.git copy')).toBe(true);
    for (const c of ['git clone http://github.com/a/b', 'git clone https://other.example/a/b', 'git clone git@github.com:a/b', 'git clone -c core.hooksPath=x https://github.com/a/b', 'git clone --recurse-submodules https://github.com/a/b',
      'git clone https://github.com/a/b ..\\x', 'git clone https://github.com/a/b && npm test', 'git clone https://user:pw@github.com/a/b', 'git clone https://github.com.other.example/a/b']) expect([c, run(c)]).toEqual([c, false]);
    fs.mkdirSync(path.join(ws, 'b'));
    fs.writeFileSync(path.join(ws, 'b', 'x'), '');
    expect(run('git clone https://github.com/a/b')).toBe(false);
  });

  it('commits without hooks or repository programs, and asks otherwise', () => {
    cp.execFileSync('git', ['init', '-q', '--template=', ws]);
    expect(run('git add -A')).toBe(true);
    expect(run('git commit -m "x"')).toBe(true);
    fs.mkdirSync(path.join(ws, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.git', 'hooks', 'pre-commit'), 'x');
    expect(run('git commit -m "x"')).toBe(false);
  });
});

describe('Full Access: everything else', () => {
  let turn: string;
  beforeEach(() => { on(); turn = submit(); });

  it('covers looking, public websites, public searches, apps and local makers', () => {
    expect(covered(turn, 'desktop_screenshot', {})).toBe(true);
    expect(covered(turn, 'desktop_windows_list', {})).toBe(true);
    expect(covered(turn, 'browser_open_site', { url: 'https://www.example.com/news?q=weather' })).toBe(true);
    expect(covered(turn, 'web_research', { query: 'best local vision models 2026' })).toBe(true);
    expect(covered(turn, 'open_app', { arguments: { name: 'Obsidian', file: 'C:\\Program Files\\Obsidian\\Obsidian.exe' } })).toBe(true);
    expect(covered(turn, 'image_generate', { prompt: 'a panda', checkpoint: 'x' })).toBe(true);
    expect(covered(turn, 'create_office_document', { output: path.join(home, 'Documents', 'budget.xlsx') })).toBe(true);
    expect(covered(turn, 'request_search_permission', { proposedRoots: [path.join(home, 'Documents')] })).toBe(true);
  });

  it('asks when their arguments leave that area', () => {
    for (const url of ['http://localhost:3030/x', 'http://192.168.1.1/', 'http://nas.local/', 'http://localhost.:3030/', 'http://nas.local./', 'http://fritz.box/', 'file:///C:/x', 'https://a:b@example.com/', 'javascript:alert(1)', 'nonsense']) {
      expect([url, covered(turn, 'browser_open_site', { url })]).toEqual([url, false]);
    }
    expect(covered(turn, 'web_research', { query: 'my bank account password' })).toBe(false);
    expect(covered(turn, 'web_research', { query: 'weather', privacySecondOpinion: { flagged: true } })).toBe(false);
    expect(covered(turn, 'open_app', { arguments: { name: 'x', file: 'C:\\x\\setup.msi' } })).toBe(false);
    expect(covered(turn, 'open_app', { arguments: { name: 'x', file: 'ms-settings:privacy' } })).toBe(false);
    expect(covered(turn, 'image_generate', { prompt: 'x', checkpoint: 'x', saveTo: 'C:\\Windows' })).toBe(false);
    fs.writeFileSync(path.join(home, 'Documents', 'b.xlsx'), 'x');
    expect(covered(turn, 'create_office_document', { output: path.join(home, 'Documents', 'b.xlsx'), overwrite: true })).toBe(false);
    for (const root of ['C:\\Windows', 'C:\\', path.join(home, '.ssh'), home, path.dirname(home), path.join(home, 'AppData'), '\\\\localhost\\c$']) expect([root, covered(turn, 'request_search_permission', { proposedRoots: [root] })]).toEqual([root, false]);
  });

  it.each(['gmail_send', 'gmail_apply', 'calendar_create_event', 'browser_submit', 'operate_send', 'operate_browser_send', 'operate_open_app', 'system_kill_process', 'stop_service', 'set_scheduled_task',
    'pc_install_utility', 'ollama_pull', 'ollama_delete_model', 'memory_write', 'memory_delete', 'routine_create', 'bot_create', 'n8n_run_workflow', 'delegate_to_opencode', 'delegate_to_coding_agent', 'delegate_to_agent',
    'dev_stories_cloud_dispatch', 'hermes_invoke_skill', 'blender_run', 'comfyui_run_workflow', 'download_file', 'media_download', 'print_test_page', 'print_file', 'authorize_mission', 'propose_file_change', 'github_comment_on_issue',
    'connect_network_drive', 'jugaad_send', 'phone_send', 'phone_reply', 'a_tool_nobody_has_written_yet'])('asks for %s', (tool) => {
    expect(covered(turn, tool, { command: 'npm test', url: 'https://example.com', query: 'x', filePath: path.join(ws, 'a.txt') })).toBe(false);
  });

  it('the list says exactly what is covered: a new entry needs a rule here', () => {
    expect([...FULL_ACCESS_TOOLS].sort()).toEqual(['browser_decline_cookies', 'browser_open_site', 'build_3d_model', 'build_scene', 'copy_file', 'create_design', 'create_office_document', 'create_simulation', 'create_video',
      'desktop_screenshot', 'desktop_windows_list', 'export_document_pdf', 'governed_research', 'image_generate', 'move_file', 'open_app', 'picture_change', 'picture_remove_background', 'request_search_permission', 'run_checks', 'run_command', 'video_generate', 'web_research', 'write_file'].sort());
  });

  it('the prompt says it is on only for a turn that may use it', () => {
    expect(permissionModesPromptSection(permissionPromptState(db, [turn], Date.now(), true), undefined, { brief: true })).toMatch(/FULL ACCESS is on/);
    expect(permissionModesPromptSection(permissionPromptState(db, [turn], Date.now(), false), undefined, { brief: true })).not.toMatch(/FULL ACCESS is on/);
  });
});
