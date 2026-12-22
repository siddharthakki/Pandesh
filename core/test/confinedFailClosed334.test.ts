/**
 * Build 334: an automatic approval that relied on the confined runner can never reach a plain shell. Without a launcher the
 * command is not started at all; with one, it runs through the runner and Windows holds it inside its folder.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runShellCommand } from '../runtime/piAgentEngine';
import {
  configureConfinedRunner, confinedLauncherForUse, confinedRunnerAvailable, confinedTempDir, defaultCscPath, prepareConfinedFolder,
  resetConfinedRunnerForTests,
} from '../runtime/confinedRunner';

const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

describe('the spawn sites never fall back to a plain shell for a confined command', () => {
  it('run_checks (runShellCommand): no launcher means nothing starts', async () => {
    resetConfinedRunnerForTests();
    expect(confinedLauncherForUse()).toBeNull();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-failclosed-'));
    try {
      const marker = path.join(dir, 'ran.txt');
      const r = await runShellCommand(`echo x> "${marker}"`, dir, 20_000, undefined, undefined, true);
      expect(r).toMatchObject({ code: 1, confined: true, timedOut: false });
      expect(r.stderr).toMatch(/Not run/);
      expect(fs.existsSync(marker)).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('source: the plain shell is reachable only when the call was not confined (both spawn sites)', () => {
    const engine = read('runtime', 'piAgentEngine.ts');
    const guard = engine.indexOf('if (confined && !launcher) {');
    const plain = engine.indexOf('cp.spawn(command, { cwd, shell: true, windowsHide: true, env: childEnv })');
    expect(guard).toBeGreaterThan(0);
    expect(plain).toBeGreaterThan(guard);
    expect(engine.slice(guard, plain)).toContain('return;');
    // The only caller that passes a command approved by wording hands over the flag from the decision, never a literal false.
    expect(engine).toContain('runShellCommand(String(args.command), targetDir, timeoutMs, signal, kernel, Boolean(confinedFolder))');
    // A confined approval that cannot be prepared asks the person instead of running.
    expect(engine).toMatch(/prepareConfinedFolder\(approved\.confinedFolder\)[\s\S]{0,1600}withoutConfinement: true/);

    const tool = read('runtime', 'toolRunner.ts');
    const toolGuard = tool.indexOf('if (ctx.confinedFolder && !launcher) {');
    const toolPlain = tool.indexOf(': spawn(shell, shellArgs, {');
    expect(toolGuard).toBeGreaterThan(0);
    expect(toolPlain).toBeGreaterThan(toolGuard);
    expect(tool.slice(toolGuard, toolPlain)).toContain('return;');

    const dispatch = read('domain', 'capabilityDispatch.ts');
    // Both ways it can fail (the folder is not ready; the grant or its files changed meanwhile) decide again without the runner.
    expect(dispatch).toMatch(/prepareConfinedFolder\(permission\.confinedFolder\)[\s\S]{0,700}sameAuthority\([\s\S]{0,160}confinedRunner: false[\s\S]{0,200}confinedRunner: false/);
  });
});

const canRun = process.platform === 'win32' && fs.existsSync(defaultCscPath());
(canRun ? describe : describe.skip)('run_checks through the real runner', () => {
  let root: string;
  let inside: string;
  let outside: string;
  const lowRoot = path.dirname(confinedTempDir());
  const lowRootExisted = fs.existsSync(lowRoot);

  beforeAll(async () => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-failclosed-real-')));
    inside = path.join(root, 'inside');
    outside = path.join(root, 'outside');
    fs.mkdirSync(inside); fs.mkdirSync(outside);
    const status = await configureConfinedRunner({ dataDir: path.join(root, 'data') });
    expect(status, status.reason).toMatchObject({ available: true });
    const prepared = await prepareConfinedFolder(inside);
    expect(prepared, prepared.reason).toMatchObject({ ok: true });
  }, 120_000);

  afterAll(() => {
    resetConfinedRunnerForTests();
    if (!lowRootExisted) { try { fs.rmSync(lowRoot, { recursive: true, force: true }); } catch { /* best effort */ } }
    else { for (const d of ['npm-cache', 'pip-cache', '']) { try { fs.rmdirSync(path.join(confinedTempDir(), d)); } catch { /* not empty or gone */ } } }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('reports itself ready, writes inside, and Windows refuses a write and a delete outside', async () => {
    expect(confinedRunnerAvailable()).toBe(true);
    const mine = path.join(inside, 'mine.txt');
    const ok = await runShellCommand(`echo hi> "${mine}"`, inside, 30_000, undefined, undefined, true);
    expect(ok).toMatchObject({ code: 0, confined: true });
    expect(fs.existsSync(mine)).toBe(true);

    const escape = path.join(outside, 'escape.txt');
    const bad = await runShellCommand(`echo x> "${escape}"`, inside, 30_000, undefined, undefined, true);
    expect(bad.code).not.toBe(0);
    expect(fs.existsSync(escape)).toBe(false);

    const keep = path.join(outside, 'keep.txt');
    fs.writeFileSync(keep, 'keep');
    await runShellCommand(`del /f /q "${keep}"`, inside, 30_000, undefined, undefined, true);
    expect(fs.existsSync(keep)).toBe(true);

    // The same command with no confinement asked for runs as a plain shell (a command a person approved on a card).
    const plain = await runShellCommand(`echo x> "${escape}"`, inside, 30_000);
    expect(plain.confined).toBeUndefined();
    expect(fs.existsSync(escape)).toBe(true);
  });
});
