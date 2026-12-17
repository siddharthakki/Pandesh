/**
 * Build 334: the confined command runner, proven with real commands on this machine. A command runs as a low-integrity process
 * in a Job Object: Windows refuses it every write and delete outside the folder that carries the Low label.
 * Skipped only where there is no Windows compiler.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  confinedFolderRefusal, confinedTempDir, defaultCscPath, ensureConfinedRunner, forgetLabelledFoldersForTests, launcherFailed,
  prepareConfinedFolder, spawnConfined, LAUNCHER_FAILURE_PREFIX,
} from '../runtime/confinedRunner';

const csc = defaultCscPath();
const canRun = process.platform === 'win32' && fs.existsSync(csc);
const suite = canRun ? describe : describe.skip;

let root: string;
let inside: string;
let outside: string;
let dataDir: string;
let launcher: string;
let lowTemp: string;
const lowTempCreated: string[] = [];

interface Ran { code: number | null; out: string; err: string; pid: number | undefined }

function run(command: string, cwd = inside, timeoutMs = 60_000): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawnConfined({ launcherPath: launcher, command, cwd, env: { ...process.env }, tempDir: lowTemp });
    let out = ''; let err = '';
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { err += String(d); });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err, pid: child.pid }); });
  });
}

suite('the confined runner', () => {
  beforeAll(async () => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-confined-')));
    inside = path.join(root, 'inside');
    outside = path.join(root, 'outside');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(inside); fs.mkdirSync(outside); fs.mkdirSync(dataDir);
    const status = await ensureConfinedRunner({ dataDir });
    expect(status, status.reason).toMatchObject({ available: true });
    launcher = status.launcherPath!;
    // The low temp folder lives under LocalLow (Low already); a unique child of it is created and removed by this test.
    lowTemp = path.join(confinedTempDir(), `test-${process.pid}-${Date.now()}`);
    fs.mkdirSync(lowTemp, { recursive: true });
    lowTempCreated.push(lowTemp);
    const prepared = await prepareConfinedFolder(inside);
    expect(prepared, prepared.reason).toMatchObject({ ok: true });
  }, 120_000);

  afterAll(() => {
    for (const d of lowTempCreated) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } }
    // Remove Pandesh\tmp and Pandesh under LocalLow only when this test left them empty.
    for (const d of [confinedTempDir(), path.dirname(confinedTempDir())]) { try { fs.rmdirSync(d); } catch { /* not empty or gone */ } }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('compiles once and reuses the launcher', async () => {
    const again = await ensureConfinedRunner({ dataDir });
    expect(again.launcherPath).toBe(launcher);
    expect(fs.existsSync(launcher)).toBe(true);
    expect(fs.readdirSync(path.join(dataDir, 'bin')).filter((f) => !f.endsWith('.exe'))).toEqual([]);
  });

  it('does not walk a folder again that already carries the Low label', async () => {
    forgetLabelledFoldersForTests();
    const again = await prepareConfinedFolder(inside);
    expect(again).toMatchObject({ ok: true, skipped: true });
  });

  it('lets a command write inside the prepared folder', async () => {
    const file = path.join(inside, 'made.txt');
    const r = await run(`echo hello> "${file}"`);
    expect(r.code, r.err).toBe(0);
    expect(fs.readFileSync(file, 'utf8').trim()).toBe('hello');
  });

  it('refuses a write outside the folder, and the file does not exist', async () => {
    const file = path.join(outside, 'escape.txt');
    const r = await run(`echo x> "${file}"`);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses to delete a file outside the folder, and to move one out of it', async () => {
    const keep = path.join(outside, 'keep.txt');
    fs.writeFileSync(keep, 'keep');
    const del = await run(`del /f /q "${keep}"`);
    expect(fs.existsSync(keep)).toBe(true);
    expect(del.out + del.err).not.toBe('');
    const mine = path.join(inside, 'mine.txt');
    fs.writeFileSync(mine, 'mine');
    const target = path.join(outside, 'moved.txt');
    const mv = await run(`move "${mine}" "${target}"`);
    expect(mv.code).not.toBe(0);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('can delete and move files inside the folder', async () => {
    const a = path.join(inside, 'a.txt');
    fs.writeFileSync(a, 'a');
    const r = await run(`move "${a}" "${path.join(inside, 'b.txt')}" && del /q "${path.join(inside, 'b.txt')}"`);
    expect(r.code, r.out + r.err).toBe(0);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(path.join(inside, 'b.txt'))).toBe(false);
  });

  it('does not follow a junction inside the folder to label or write outside it', async () => {
    const target = path.join(outside, 'junction-target');
    fs.mkdirSync(target);
    const link = path.join(inside, 'link');
    fs.symlinkSync(target, link, 'junction');
    forgetLabelledFoldersForTests();
    const again = await prepareConfinedFolder(inside, { force: true });
    expect(again.ok, again.reason).toBe(true);
    const r = await run(`echo x> "${path.join(link, 'through.txt')}"`);
    expect(r.code).not.toBe(0);
    expect(fs.existsSync(path.join(target, 'through.txt'))).toBe(false);
    fs.rmSync(link, { force: true, recursive: false });
  });

  it('passes stdout, stderr and the exit code through', async () => {
    const r = await run('echo to-out && echo to-err 1>&2 && exit /b 7');
    expect(r.code).toBe(7);
    expect(r.out).toContain('to-out');
    expect(r.err).toContain('to-err');
    expect(launcherFailed(r.code, r.err)).toBe(false);
  });

  it('runs in the folder it was given and with the low temp folder as TEMP', async () => {
    const r = await run('cd && echo %TEMP%');
    expect(r.out.toLowerCase()).toContain(inside.toLowerCase());
    expect(r.out.toLowerCase()).toContain(lowTemp.toLowerCase());
    const w = await run(`echo t> "%TEMP%\\probe.txt" && type "%TEMP%\\probe.txt"`);
    expect(w.code, w.err).toBe(0);
  });

  it('does not hand the command text to the command in its environment', async () => {
    const r = await run('set PANDESH_CONFINED_COMMAND');
    expect(r.out).not.toContain('PANDESH_CONFINED_COMMAND=');
  });

  it('kills the whole tree, grandchildren included, when the launcher is terminated', async () => {
    const child = spawnConfined({ launcherPath: launcher, command: 'cmd /c ping -n 60 127.0.0.1 > nul', cwd: inside, env: { ...process.env }, tempDir: lowTemp });
    const launcherPid = child.pid!;
    // The recorded pids of this tree: the launcher's descendants, found by parent pid (never by name).
    const descendants = async (): Promise<number[]> => {
      const ps = await new Promise<string>((resolve) => {
        cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId)" }'], { windowsHide: true }, (_e, stdout) => resolve(String(stdout)));
      });
      const pairs = ps.split(/\r?\n/).map((l) => l.trim().split(',').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
      const found = new Set<number>([launcherPid]);
      let grew = true;
      while (grew) { grew = false; for (const [pid, ppid] of pairs) if (found.has(ppid) && !found.has(pid)) { found.add(pid); grew = true; } }
      found.delete(launcherPid);
      return [...found];
    };
    let tree: number[] = [];
    for (let i = 0; i < 40 && tree.length < 2; i++) { await new Promise((r) => setTimeout(r, 250)); tree = await descendants(); }
    expect(tree.length).toBeGreaterThanOrEqual(2); // cmd and ping
    const closed = new Promise((r) => child.on('close', r));
    child.kill();
    await closed;
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 40 && tree.some(alive); i++) await new Promise((r) => setTimeout(r, 250));
    expect(tree.filter(alive)).toEqual([]);
  }, 60_000);

  it('reports its own failure with a distinct code and a prefixed line', async () => {
    const r = await new Promise<Ran>((resolve) => {
      const child = cp.spawn(launcher, [inside, lowTemp], { env: { ...process.env, PANDESH_CONFINED_COMMAND: 'echo x' }, windowsHide: true });
      let err = '';
      child.stderr?.on('data', (d) => { err += String(d); });
      // A working directory that does not exist: the process cannot be created.
      child.on('close', (code) => resolve({ code, out: '', err, pid: child.pid }));
    });
    expect(r.code).toBe(0); // sanity: a valid call works
    const bad = await new Promise<Ran>((resolve) => {
      const child = cp.spawn(launcher, [path.join(root, 'no-such-folder'), lowTemp], { env: { ...process.env, PANDESH_CONFINED_COMMAND: 'echo x' }, windowsHide: true });
      let err = '';
      child.stderr?.on('data', (d) => { err += String(d); });
      child.on('close', (code) => resolve({ code, out: '', err, pid: child.pid }));
    });
    expect(bad.code).toBe(253);
    expect(bad.err).toContain(LAUNCHER_FAILURE_PREFIX);
    expect(launcherFailed(bad.code, bad.err)).toBe(true);
  });
});

describe('the confined runner refuses what it must', () => {
  it('refuses a drive root, the user home, its parents, Windows and program folders', async () => {
    expect(confinedFolderRefusal(path.parse(os.tmpdir()).root)).toMatch(/drive/);
    expect(confinedFolderRefusal(os.homedir())).toMatch(/user folder/);
    expect(confinedFolderRefusal(path.dirname(os.homedir()))).toMatch(/contains the user folder/);
    expect(confinedFolderRefusal(process.env.SystemRoot || 'C:\\Windows')).toMatch(/Windows and program/);
    expect(confinedFolderRefusal(process.env.ProgramFiles || 'C:\\Program Files')).toMatch(/Windows and program/);
    expect(confinedFolderRefusal('relative\\folder')).toMatch(/absolute/);
    expect(confinedFolderRefusal('D:\\somewhere\\data\\sub', { protectedPaths: ['D:\\somewhere\\data'] })).toMatch(/own folders/);
    // prepareConfinedFolder returns the refusal without touching anything.
    const drive = await prepareConfinedFolder(path.parse(os.tmpdir()).root);
    expect(drive).toMatchObject({ ok: false });
    const home = await prepareConfinedFolder(os.homedir());
    expect(home).toMatchObject({ ok: false });
    expect((await prepareConfinedFolder(path.join(os.tmpdir(), 'pandesh-no-such-folder-xyz'))).ok).toBe(false);
  });

  it('reports "unavailable" cleanly when the compiler is missing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-confined-nocsc-'));
    try {
      const status = await ensureConfinedRunner({ dataDir: dir, cscPath: path.join(dir, 'no-such-csc.exe') });
      expect(status.available).toBe(false);
      expect(status.reason).toMatch(/compiler was not found/);
      expect(status.launcherPath).toBeUndefined();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
