/**
 * The four release-critical findings on Full Access (Room #564, PR #341):
 *  1. "on this PC" comes from where the model calls really go, not from the model's name;
 *  2. a Full Access write is atomic or nothing, with its undo record on disk before the change;
 *  3. an automatic approval that has not run yet is judged again before it runs;
 *  4. the check after a write never imports the packages a file names.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { listApprovalsForAttempt } from '../domain/approvals';
import { setConfinedRunnerProbe, setFullAccess } from '../domain/permissionModes';
import { configureConfinedRunner, confinedRunnerAvailable, defaultCscPath, resetConfinedRunnerForTests } from '../runtime/confinedRunner';
import { GovernedCapabilityRegistry, type GovernedCapabilityAdapter } from '../runtime/governedCapability';
import { checkRoute, settleTurnRoute, turnRouteIsLocal, type InferenceRoute } from '../runtime/inference/routeLocality';
import { beforeImagesDir, listReceipts, placeExclusive, receiptsDir, recoverPendingWrites, saveBeforeImage, strictIo, undoReceipt, writeFileWithUndo, type StrictIo } from '../runtime/undoReceipts';
import { thirdPartyImportProblems } from '../runtime/taskCompletion';

const tmp = (tag: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `pandesh-hard-${tag}-`)));

// ------------------------------------------------------------------ 1. locality

describe('locality comes from the route, not the name', () => {
  const servers: http.Server[] = [];
  const serve = async (answer: (url: string) => unknown): Promise<string> => {
    const server = http.createServer((req, res) => {
      const body = answer(req.url ?? '');
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterAll(async () => { for (const s of servers) await new Promise((r) => s.close(r)); });
  const never = (() => { throw new Error('nothing may be asked'); }) as unknown as typeof fetch;
  const stored = { details: { format: 'gguf' } };
  const llama = { default_generation_settings: { n_ctx: 4096 } };

  it('an ordinary model name on another machine is not local, and it is not even asked', async () => {
    for (const baseUrl of ['http://192.168.1.50:11434', 'https://models.example.com/v1', 'http://127.0.0.1@evil.example:11434', 'http://0.0.0.0:11434']) {
      for (const kind of ['ollama', 'llama-swap', 'openai'] as const) {
        expect(await checkRoute({ kind, baseUrl, model: 'qwen3:8b' }, never)).toBe('remote');
      }
    }
    expect(await checkRoute({ kind: 'cloud' }, never)).toBe('remote');
  });

  it('Ollama on this PC: a stored model is local; one it forwards is not, whatever it is called; no answer is unknown', async () => {
    const local = await serve((u) => (u === '/api/show' ? stored : undefined));
    const forwarded = await serve(() => ({ ...stored, remote_host: 'https://ollama.com:443', remote_model: 'big' }));
    const stranger = await serve(() => undefined);
    expect(await checkRoute({ kind: 'ollama', baseUrl: `${local}/v1`, model: 'qwen3:8b' })).toBe('local');
    expect(await checkRoute({ kind: 'ollama', baseUrl: forwarded, model: 'qwen3:8b' })).toBe('remote');
    expect(await checkRoute({ kind: 'ollama', baseUrl: stranger, model: 'qwen3:8b' })).toBe('unknown');
    expect(await checkRoute({ kind: 'ollama', baseUrl: local, model: 'gpt-oss:120b-cloud' })).toBe('remote');
  });

  it('llama-swap counts only when what it forwards to is a model server on this PC', async () => {
    const strata = await serve((u) => (u === '/props' ? llama : undefined));
    const ollama = await serve((u) => (u === '/api/tags' ? { models: [] } : undefined));
    const gateway = await serve((u) => (u === '/running' ? { running: [
      { model: 'strata-qwen4', state: 'ready', proxy: strata },
      { model: 'to-ollama', state: 'ready', proxy: ollama },
      { model: 'far', state: 'ready', proxy: 'http://10.0.0.9:8080' },
      { model: 'starting', state: 'starting', proxy: strata },
      { model: 'silent', state: 'ready' },
    ] } : undefined));
    const ask = (model: string) => checkRoute({ kind: 'llama-swap', baseUrl: gateway, model });
    expect(await ask('strata-qwen4')).toBe('local');
    expect(await ask('far')).toBe('remote');
    for (const model of ['to-ollama', 'starting', 'silent', 'not-loaded']) expect(await ask(model), model).toBe('unknown');
    expect(await checkRoute({ kind: 'openai', baseUrl: strata, model: 'm' })).toBe('local');
    expect(await checkRoute({ kind: 'openai', baseUrl: ollama, model: 'm' })).toBe('unknown');
  });

  it('the fact is frozen per attempt: unknown may be asked again, a verdict may not change', async () => {
    let answer: unknown;
    const url = await serve(() => answer);
    const route: InferenceRoute = { kind: 'ollama', baseUrl: url, model: 'm' };
    expect(turnRouteIsLocal('att_frozen')).toBe(false);
    expect(await settleTurnRoute('att_frozen', route)).toBe('unknown');
    expect(turnRouteIsLocal('att_frozen')).toBe(false);
    answer = stored;
    expect(await settleTurnRoute('att_frozen', route)).toBe('local');
    answer = { ...stored, remote_host: 'https://elsewhere' };
    expect(await settleTurnRoute('att_frozen', route)).toBe('local');
    expect(await settleTurnRoute('att_other', route)).toBe('remote');
    expect([turnRouteIsLocal('att_frozen'), turnRouteIsLocal('att_other')]).toEqual([true, false]);
  });
});

// ------------------------------------------------------------------ 2. strict writes

describe('a Full Access write is atomic or nothing, and always recoverable', () => {
  let dir: string;
  let data: string;
  let file: string;
  beforeEach(() => {
    dir = tmp('write');
    data = path.join(dir, 'data');
    fs.mkdirSync(path.join(dir, 'docs'));
    file = path.join(dir, 'docs', 'note.md');
    fs.writeFileSync(file, 'old text\n');
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const replace = (io: StrictIo = strictIo, text = 'new text\n') => writeFileWithUndo(data, { attemptId: 'a', conversationId: 'c', to: file, text, before: saveBeforeImage(data, file)! }, io);
  const create = (to: string, io: StrictIo = strictIo) => writeFileWithUndo(data, { attemptId: 'a', conversationId: 'c', to, text: 'made\n' }, io);
  const boom = () => { throw Object.assign(new Error('boom'), { code: 'EIO' }); };
  const siblings = () => fs.readdirSync(path.join(dir, 'docs')).sort();
  const records = () => (fs.existsSync(receiptsDir(data)) ? fs.readdirSync(receiptsDir(data)).map((n) => JSON.parse(fs.readFileSync(path.join(receiptsDir(data), n), 'utf8'))) : []);

  it('the record naming the target and the saved version is on disk before anything changes', () => {
    let seen: { status: string; to: string; before: { sha256: string } } | undefined;
    const result = replace({ ...strictIo, writeNew: (f, b) => { seen = records()[0]; expect(fs.readFileSync(file, 'utf8')).toBe('old text\n'); strictIo.writeNew(f, b); } });
    expect(seen).toMatchObject({ status: 'pending', to: file });
    expect(fs.readFileSync(records()[0].before.file, 'utf8')).toBe('old text\n');
    expect(result).toMatchObject({ ok: true, finalized: true });
    expect(records().map((r) => r.status)).toEqual(['active']);
    expect(siblings()).toEqual(['note.md']);
  });

  it('a normal Undo restores byte for byte and removes a new file', () => {
    const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x00, 0xff]);
    fs.writeFileSync(file, bytes);
    replace();
    create(path.join(dir, 'docs', 'fresh.md'));
    expect(undoReceipt(data, 'c').ok).toBe(true);
    expect(undoReceipt(data, 'c').ok).toBe(true);
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(siblings()).toEqual(['note.md']);
  });

  it('no record, no write', () => {
    expect(replace({ ...strictIo, saveReceipt: boom })).toMatchObject({ ok: false, changed: false });
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
  });

  it('a failed staging file, rename or placement leaves the file as it was: never written in place', () => {
    for (const io of [{ ...strictIo, writeNew: boom }, { ...strictIo, rename: boom }, { ...strictIo, link: (from: string, to: string) => (from.endsWith('.tmp') ? boom() : strictIo.link(from, to)) }]) {
      expect(replace(io as StrictIo)).toMatchObject({ ok: false, changed: false, keepBefore: false });
      expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
      expect(siblings()).toEqual(['note.md']);
      expect(records()).toEqual([]);
    }
  });

  it('on a drive without hard links the file is still replaced and undone, and never put over another one', () => {
    const noLinks: StrictIo = { ...strictIo, link: (from, to) => placeExclusive(from, to, () => { throw Object.assign(new Error('not supported'), { code: 'EISDIR' }); }) };
    expect(replace(noLinks)).toMatchObject({ ok: true, finalized: true });
    expect(fs.readFileSync(file, 'utf8')).toBe('new text\n');
    expect(undoReceipt(data, 'c', null, noLinks).ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
    expect(siblings()).toEqual(['note.md']);
    expect(create(file, noLinks)).toMatchObject({ ok: false, changed: false });
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
  });

  it('a read-only file is not replaced', () => {
    fs.chmodSync(file, 0o444);
    try {
      expect(replace()).toMatchObject({ ok: false, changed: false });
      expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
    } finally { fs.chmodSync(file, 0o666); }
  });

  it('an edit that lands just before the replacement is kept and reported', () => {
    const result = replace({ ...strictIo, rename: (from, to) => { fs.writeFileSync(from, 'somebody else\n'); strictIo.rename(from, to); } });
    expect(result).toMatchObject({ ok: false, changed: false });
    expect((result as { message: string }).message).toMatch(/changed just now/);
    expect(fs.readFileSync(file, 'utf8')).toBe('somebody else\n');
    expect(siblings()).toEqual(['note.md']);
  });

  it('a file that appears where a new one was to go is kept', () => {
    const fresh = path.join(dir, 'docs', 'fresh.md');
    const result = create(fresh, { ...strictIo, link: (from, to) => { fs.writeFileSync(to, 'theirs\n'); strictIo.link(from, to); } });
    expect(result).toMatchObject({ ok: false, changed: false });
    expect(fs.readFileSync(fresh, 'utf8')).toBe('theirs\n');
    expect(siblings()).toEqual(['fresh.md', 'note.md']);
  });

  /** The process dies at one step: that step and every later one do nothing. */
  const dyingAt = (step: 'writeNew' | 'rename' | 'link' | 'unlink'): StrictIo => {
    let dead = false;
    const at = <A extends unknown[]>(name: string, run: (...a: A) => void) => (...a: A) => { if (dead || name === step) { dead = true; boom(); } run(...a); };
    return { writeNew: at('writeNew', strictIo.writeNew), rename: at('rename', strictIo.rename), link: at('link', strictIo.link), unlink: at('unlink', strictIo.unlink),
      saveReceipt: (d, r) => { if (dead) boom(); strictIo.saveReceipt(d, r); } };
  };

  it('interrupted while the name was empty: recovery puts the old file back and forgets the write', () => {
    expect(replace(dyingAt('link'))).toMatchObject({ ok: false, changed: true, keepBefore: true });
    expect(fs.existsSync(file)).toBe(false);
    expect(records().map((r) => r.status)).toEqual(['pending']);
    expect(recoverPendingWrites(data)).toBe(1);
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
    expect(siblings()).toEqual(['note.md']);
    expect(records()).toEqual([]);
  });

  it('interrupted after the new text was in place: recovery makes it undoable, byte for byte', () => {
    replace(dyingAt('unlink'));
    expect(fs.readFileSync(file, 'utf8')).toBe('new text\n');
    expect(listReceipts(data, 'c').map((r) => r.status)).toEqual(['active']);
    expect(siblings()).toEqual(['note.md']);
    expect(undoReceipt(data, 'c').ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
  });

  it('a record that cannot be finished is said so, and Undo still works later', () => {
    let saves = 0;
    const result = replace({ ...strictIo, saveReceipt: (d, r) => { if (++saves > 1) boom(); strictIo.saveReceipt(d, r); } });
    expect(result).toMatchObject({ ok: true, finalized: false });
    expect(records().map((r) => r.status)).toEqual(['pending']);
    expect(undoReceipt(data, 'c').ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe('old text\n');
  });

  it('an interrupted write whose file now holds something else is left alone, with the old version kept', () => {
    replace(dyingAt('link'));
    fs.writeFileSync(file, 'a third thing\n');
    const result = undoReceipt(data, 'c', records()[0].id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain(beforeImagesDir(data));
    expect(fs.readFileSync(file, 'utf8')).toBe('a third thing\n');
  });

  it('Undo keeps an edit that lands just before it puts the old version back', () => {
    replace();
    const result = undoReceipt(data, 'c', records()[0].id, { ...strictIo, rename: (from, to) => { fs.writeFileSync(from, 'later edit\n'); strictIo.rename(from, to); } });
    expect(result.ok).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('later edit\n');
    expect(siblings()).toEqual(['note.md']);
  });

  it('with nothing unfinished, recovery writes nothing however often it runs', () => {
    replace();
    const stamp = () => fs.readdirSync(receiptsDir(data)).map((n) => `${n}:${fs.statSync(path.join(receiptsDir(data), n)).mtimeMs}`).join();
    const first = stamp();
    let writes = 0;
    const counting: StrictIo = { writeNew: () => { writes += 1; }, rename: () => { writes += 1; }, link: () => { writes += 1; }, unlink: () => { writes += 1; }, saveReceipt: () => { writes += 1; } };
    for (let i = 0; i < 300; i++) expect(recoverPendingWrites(data, counting)).toBe(0);
    expect([writes, stamp()]).toEqual([0, first]);
  });
});

// ------------------------------------------------------------------ 3. resumed approvals

const onWindows = process.platform === 'win32' && fs.existsSync(defaultCscPath());

describe.runIf(onWindows)('an automatic approval that has not run yet is judged again', () => {
  const ENV = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'] as const;
  let saved: Record<string, string | undefined>;
  let runnerDir: string;
  let dir: string;
  let ws: string;
  let db: CoreDatabase;
  let attemptId: string;
  let conversationId: string;
  let ran: Array<string | undefined>;
  let registry: GovernedCapabilityRegistry;

  beforeAll(async () => {
    runnerDir = tmp('runner');
    resetConfinedRunnerForTests();
  });
  afterAll(() => { resetConfinedRunnerForTests(); fs.rmSync(runnerDir, { recursive: true, force: true }); });

  beforeEach(async () => {
    dir = tmp('resume');
    const home = path.join(dir, 'users', 'home');
    for (const d of ['AppData/Roaming', 'AppData/Local']) fs.mkdirSync(path.join(home, d), { recursive: true });
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') });
    ws = path.join(dir, 'work', 'project');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'make.js'), 'console.log(1)\n');
    expect(await configureConfinedRunner({ dataDir: runnerDir })).toMatchObject({ available: true });
    setConfinedRunnerProbe(confinedRunnerAvailable);
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    setFullAccess(db, { on: true, actor: 'host:desktop', hostVerified: true });
    attemptId = submitRequest(db, {
      clientId: 'desktop', currentMessage: 'run make.js', requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
      requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: true, gitCapable: false },
      correlationId: 'resume', personOrigin: true,
    } as Parameters<typeof submitRequest>[1]).attempt.id;
    ran = [];
    const adapter: GovernedCapabilityAdapter = {
      id: 'fake_checks',
      definitions: () => [{ name: 'run_checks', description: 'run', parameters: { type: 'object', properties: {} } }],
      classify: () => 'consequential',
      health: () => ({ state: 'available' }),
      run: async (_call: unknown, ctx: { confinedFolder?: string }) => { ran.push(ctx.confinedFolder); return { status: 'succeeded', output: 'ok' }; },
    } as unknown as GovernedCapabilityAdapter;
    registry = new GovernedCapabilityRegistry().register(adapter);
  }, 120_000);

  afterEach(() => {
    setConfinedRunnerProbe(() => false);
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const dispatch = (localModelTurn = true) => dispatchCapability(db, registry, {
    correlationId: conversationId, scopeIdentity: attemptId, toolName: 'run_checks', arguments: { command: 'node make.js', workingDirectory: ws },
    cwd: ws, actor: 'core', clientId: 'desktop', localModelTurn,
  });
  /** Core approved the command by itself and stopped before running it (what a restart can leave behind). */
  async function approvedButNotRun() {
    const first = await dispatch();
    expect(first.outcome).toBe('executed');
    // The run is detached from its approval, as if Core had stopped before starting it.
    db.run("UPDATE tool_invocations SET approvalId = NULL, startedAt = '2000-01-01T00:00:00.000Z' WHERE attemptId = ?", [first.attemptId]);
    ran.length = 0;
    return first.attemptId;
  }
  const cards = (anchor: string) => listApprovalsForAttempt(db, anchor).filter((a) => a.status === 'pending').length;

  it('with nothing changed it runs, held in the same folder; a finished result is replayed, not run again', async () => {
    await approvedButNotRun();
    expect((await dispatch()).outcome).toBe('executed');
    expect(ran).toEqual([ws]);
    expect((await dispatch()).outcome).toBe('executed');
    expect(ran).toEqual([ws]);
  }, 120_000);

  it.each([
    ['the grant was turned off', () => { setFullAccess(db, { on: false, actor: 'host:desktop' }); }, true],
    ['the script it runs changed', () => { fs.writeFileSync(path.join(ws, 'make.js'), 'console.log(2)\n'); }, true],
    ['the runner is not available', () => { resetConfinedRunnerForTests(); }, true],
    ['after a restart nothing says the model is on this PC', () => {}, false],
  ])('asks the person, and runs nothing, when %s', async (_name, change, local) => {
    const anchor = await approvedButNotRun();
    change();
    const again = await dispatch(local);
    expect(again.outcome).toBe('approval_required');
    expect(ran).toEqual([]);
    expect(cards(anchor)).toBe(1);
    // Asking again does not slip past the card.
    expect((await dispatch(local)).outcome).toBe('approval_required');
    expect(ran).toEqual([]);
  }, 120_000);

  it('a record that does not say how the command was to be held is not restored', async () => {
    const anchor = await approvedButNotRun();
    db.run("UPDATE approvals SET summary = json_remove(summary, '$.confinedFolder') WHERE attemptId = ?", [anchor]);
    expect((await dispatch()).outcome).toBe('approval_required');
    expect(ran).toEqual([]);
  }, 120_000);

  it('a call interrupted after it started is not run again on its own', async () => {
    const first = await dispatch();
    db.run("UPDATE tool_invocations SET status = 'pending' WHERE attemptId = ?", [first.attemptId]);
    ran.length = 0;
    const again = await dispatch();
    expect(again).toMatchObject({ outcome: 'denied' });
    expect((again as { reason: string }).reason).toMatch(/outcome is unknown/);
    expect(ran).toEqual([]);
  }, 120_000);
});

// ------------------------------------------------------------------ 4. static check after a write

describe('the check after a write never runs package code', () => {
  it('looks an installed package up without importing it or running its start-up lines', () => {
    const dir = tmp('pkg');
    try {
      const env = { ...process.env, PYTHONUSERBASE: path.join(dir, 'userbase') };
      const site = String(cp.spawnSync('python', ['-c', 'import site; print(site.getusersitepackages())'], { env, encoding: 'utf8' }).stdout).trim();
      if (!site) return; // no Python on this machine: the check is skipped there too
      expect(site.startsWith(dir)).toBe(true);
      const marker = path.join(dir, 'ran.txt');
      const mark = `open(${JSON.stringify(marker)}, 'a').write('x')`;
      fs.mkdirSync(path.join(site, 'pandesh_probe_pkg'), { recursive: true });
      fs.writeFileSync(path.join(site, 'pandesh_probe_pkg', '__init__.py'), `${mark}\n`);
      fs.writeFileSync(path.join(site, 'zz_probe.pth'), `import builtins; ${mark.replace(/^open/, 'builtins.open')}\n`);
      const run = (command: string, args: string[]) => {
        const r = cp.spawnSync(command, args, { env, cwd: site, encoding: 'utf8', timeout: 30_000 });
        return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), error: r.error };
      };
      const file = path.join(dir, 'app.py');
      const problems = thirdPartyImportProblems(file, 'import os\nimport pandesh_probe_pkg\nimport pandesh_surely_not_installed_pkg\n', run);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^pandesh_surely_not_installed_pkg: ModuleNotFoundError/);
      expect(fs.existsSync(marker)).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
