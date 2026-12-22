import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ATTACHMENT_BYTES } from '../../../core/shared/wireTypes';
import { parseCapsules, readCapsules, CAPSULE_FILE } from '../src/host/capsuleStore';
import { COMPANION_CLIPS } from '../renderer-v2/src/avatar/companionModel';
import { WAND_ACCELERATOR, WAND_SCRIPT, captureSelection, createWand, parseSelection, parseWandOutput, sha256Hex, stageSelectionRefs, type WandResult } from '../src/host/wandCapture';

// A stand-in for Electron, as in taskCapsules.test.ts.
const fake = vi.hoisted(() => {
  const wins: any[] = [];
  class FakeWindow {
    bounds: any; visible = false; destroyed = false; opts: any; handlers: Record<string, Array<() => void>> = {};
    webContents = { setWindowOpenHandler: () => undefined, on: () => undefined, send: () => undefined };
    constructor(opts: any) { this.opts = opts; this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }; wins.push(this); }
    setAlwaysOnTop() {} moveTop() {} on(ev: string, fn: () => void) { (this.handlers[ev] ??= []).push(fn); } once(ev: string, fn: () => void) { this.on(ev, fn); }
    emit(ev: string) { for (const fn of this.handlers[ev] ?? []) fn(); }
    async loadFile() { this.emit('ready-to-show'); }
    isDestroyed() { return this.destroyed; } isMinimized() { return false; } restore() {} show() { this.visible = true; } showInactive() { this.visible = true; } focus() {}
    setBounds(b: any) { this.bounds = { ...b }; } getBounds() { return { ...this.bounds }; } setResizable() {} setSkipTaskbar() {} setMinimumSize() {}
    destroy() { this.destroyed = true; } removeAllListeners() { this.handlers = {}; }
  }
  const area = { x: 0, y: 0, width: 1920, height: 1032 };
  return { wins, FakeWindow, area };
});
vi.mock('electron', () => ({
  BrowserWindow: fake.FakeWindow,
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  screen: { getAllDisplays: () => [{ workArea: fake.area }], getPrimaryDisplay: () => ({ workArea: fake.area }) },
}));
const { CapsuleWindows } = await import('../src/host/capsuleWindows');

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const source = { app: 'explorer', pid: 4242, windowTitle: 'Reports' };
const textRef = (t: string) => ({ kind: 'text', source: { app: 'WINWORD', pid: 7, windowTitle: 'Doc' }, text: t, meta: {} });

describe('wand: one press', () => {
  let dir: string; let started: number;
  const make = () => new CapsuleWindows({ dataDir: dir, preloadPath: 'p.js', entryFile: 'capsule.html', sandbox: true, log: () => undefined, sendState: () => undefined });
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, CAPSULE_FILE), 'utf8')).capsules as any[];
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-wand-')); fake.wins.length = 0; started = 0; });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const wire = (capsules: InstanceType<typeof CapsuleWindows>, result: WandResult, extra: Partial<Parameters<typeof createWand>[0]> = {}) => {
    const calls = { cast: 0, notices: [] as string[], logs: [] as string[], captures: 0 };
    const wand = createWand({
      capture: async () => { calls.captures += 1; return result; },
      openCapsule: (refs, title) => capsules.open(null, title, refs),
      cast: () => { calls.cast += 1; }, notice: (t) => calls.notices.push(t), log: (l) => calls.logs.push(l), ...extra,
    });
    return { wand, calls };
  };

  it('with a selection: opens one NEW capsule that stores it, casts once, and the selection survives a restart', async () => {
    const refs = parseSelection([{ kind: 'file', id: 'C:\\Work\\a.docx', source, meta: { size: 10, modifiedAt: '2026-12-18T10:00:00.000Z' } }, textRef('compare these')]);
    const capsules = make();
    const { wand, calls } = wire(capsules, { ok: true, refs, foreground: { app: 'explorer', pid: 4242, title: 'Reports' } });
    const out = await wand.trigger();
    expect(out.opened).toMatch(/^[a-z0-9]{8,16}$/);
    expect(fake.wins).toHaveLength(1);
    expect(calls.cast).toBe(1); expect(calls.notices).toEqual(['Captured — it is in a new capsule.']);
    const rec = stored()[0];
    expect(rec.conversationId).toBeNull();
    expect(rec.selection.map((r: any) => r.kind)).toEqual(['file', 'text']);
    expect(capsules.view(out.opened!)!.selection).toHaveLength(2);
    // another press makes another capsule: a capture is never merged into an earlier window
    await wand.trigger();
    expect(fake.wins).toHaveLength(2);
    // restart: read back and validated again
    const again = readCapsules(dir);
    expect(again.capsules[0].selection).toEqual(refs);
  });

  it('with nothing selected: opens nothing, writes nothing, casts nothing, and says so', async () => {
    const capsules = make();
    const { wand, calls } = wire(capsules, { ok: false, refs: [], foreground: { app: 'notepad', pid: 9, title: 'x' }, reason: 'Select some files or text first' });
    const out = await wand.trigger();
    expect(out.opened).toBeNull();
    expect(fake.wins).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, CAPSULE_FILE))).toBe(false);
    expect(calls.cast).toBe(0); expect(calls.notices).toEqual(['Select some files or text first']);
    expect(capsules.list()).toEqual([]);
  });

  it('never captures while a Pandesh window has the focus, and runs one capture at a time', async () => {
    const capsules = make();
    const focused = wire(capsules, { ok: true, refs: [], foreground: null }, { ownWindowFocused: () => true });
    expect((await focused.wand.trigger()).opened).toBeNull();
    expect(focused.calls.captures).toBe(0);
    let release!: () => void;
    const slow = createWand({
      capture: () => new Promise<WandResult>((resolve) => { started += 1; release = () => resolve({ ok: false, refs: [], foreground: null, reason: 'x' }); }),
      openCapsule: async () => 'abcdef012345', cast: () => undefined, notice: () => undefined, log: () => undefined,
    });
    const first = slow.trigger(); const second = await slow.trigger();
    expect(second.reason).toMatch(/already running/);
    release(); await first;
    expect(started).toBe(1);
  });

  it('a failure to open reports a reason and does not throw', async () => {
    const wand = createWand({ capture: async () => ({ ok: true, refs: parseSelection([textRef('hi')]), foreground: null }), openCapsule: async () => { throw new Error('at most 12 capsules can be open'); }, cast: () => { throw new Error('must not cast'); }, notice: () => undefined, log: () => undefined });
    expect((await wand.trigger()).reason).toMatch(/at most 12/);
  });
});

describe('wand: stored selections', () => {
  const rec = (selection: unknown) => ({ capsules: [{ id: 'abcdef012345', conversationId: null, title: 'Selected text', mode: 'open', selection }] });
  it('the store drops bad stored refs, keeps good ones, and omits the key when none are left', () => {
    const good = parseSelection([{ kind: 'file', id: 'C:\\Work\\a.docx', source, meta: { size: 3, modifiedAt: '2026-12-18T10:00:00.000Z' } }])[0];
    const parsed = parseCapsules(rec([good, { ...good, id: 'C:\\Work\\..\\x.txt' }, { ...good, id: '..\\x' }, { ...good, kind: 'exe' }, 'junk', null, { kind: 'text', id: 'C:\\evil', text: 'x', source, fingerprint: 'x', meta: {} }]));
    expect(parsed.capsules[0].selection).toHaveLength(2); // the good file, and the text ref whose id was recomputed from its text
    expect(parsed.capsules[0].selection![0]).toEqual(good);
    expect(parsed.capsules[0].selection![1].id).toBe(sha256Hex('x'));
    expect(parseCapsules(rec([{ kind: 'file', id: 'relative.txt', source }])).capsules[0]).not.toHaveProperty('selection');
    expect(parseCapsules(rec('nope')).capsules[0]).not.toHaveProperty('selection');
    expect(parseCapsules(rec(Array.from({ length: 30 }, (_, i) => ({ kind: 'file', id: `C:\\f${i}.txt`, source, meta: {} })))).capsules[0].selection).toHaveLength(8);
  });
});

describe('wand: the capsule channel only touches the sender\'s own refs', () => {
  let dir: string; let files: string;
  const make = () => new CapsuleWindows({ dataDir: dir, preloadPath: 'p.js', entryFile: 'capsule.html', sandbox: true, log: () => undefined, sendState: () => undefined });
  const fileRef = (p: string) => { const st = fs.statSync(p); return { kind: 'file', id: p, source, meta: { size: st.size, modifiedAt: new Date(Math.floor(st.mtimeMs)).toISOString() } }; };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-wand-')); files = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-wandfiles-')); fake.wins.length = 0; });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(files, { recursive: true, force: true }); });

  it('selectionFor and clearSelection are per capsule', async () => {
    const a1 = path.join(files, 'a.txt'); const b1 = path.join(files, 'b.txt');
    fs.writeFileSync(a1, 'aaa'); fs.writeFileSync(b1, 'bbbb');
    const c = make();
    const idA = await c.open(null, 'A', parseSelection([fileRef(a1)]));
    const idB = await c.open(null, 'B', parseSelection([fileRef(b1), textRef('hello')]));
    const staged: string[] = [];
    expect(stageSelectionRefs(c.selectionFor(idA), (p) => staged.push(p)).attached).toEqual(['a.txt']);
    expect(staged).toEqual([a1]);
    expect(c.selectionFor('nosuchid0000')).toEqual([]);
    // dropping one chip of B leaves A alone; dropping the last removes the key from the file
    c.clearSelection(idB, parseSelection([fileRef(b1)])[0].id);
    expect(c.selectionFor(idB).map((r) => r.kind)).toEqual(['text']);
    expect(c.selectionFor(idA)).toHaveLength(1);
    c.clearSelection(idB);
    expect(c.selectionFor(idB)).toEqual([]); expect(c.view(idB)!.selection).toEqual([]);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, CAPSULE_FILE), 'utf8')).capsules;
    expect(onDisk.find((r: any) => r.id === idB)).not.toHaveProperty('selection');
    expect(onDisk.find((r: any) => r.id === idA).selection).toHaveLength(1);
  });

  it('stages plain unchanged files only: not folders, changed, too big, missing, or past the per-message limit', () => {
    const ok = path.join(files, 'ok.txt'); fs.writeFileSync(ok, 'fine');
    const changed = path.join(files, 'changed.txt'); fs.writeFileSync(changed, 'one');
    const big = path.join(files, 'big.bin'); fs.writeFileSync(big, 'x');
    const refs = parseSelection([
      fileRef(ok), fileRef(changed), fileRef(big),
      { kind: 'folder', id: files, source, meta: {} },
      { kind: 'file', id: path.join(files, 'gone.txt'), source, meta: { size: 1, modifiedAt: '2026-12-18T10:00:00.000Z' } },
    ]);
    fs.writeFileSync(changed, 'two-and-longer');
    const fsApi = { lstatSync: (p: string) => { const s = fs.lstatSync(p); return p === big ? Object.assign(Object.create(Object.getPrototypeOf(s)), s, { size: MAX_ATTACHMENT_BYTES + 1 }) : s; } };
    const staged: string[] = [];
    const out = stageSelectionRefs(refs, (p) => staged.push(p), fsApi as never);
    expect(out.attached).toEqual(['ok.txt']); expect(staged).toEqual([ok]);
    expect(out.notes.join('\n')).toMatch(/changed\.txt: changed since you selected it/);
    expect(out.notes.join('\n')).toMatch(/big\.bin: .*over the/);
    expect(out.notes.join('\n')).toMatch(/gone\.txt: could not be read/);
    expect(out.notes).toHaveLength(3); // the folder is listed in the message, not noted as a failure
    // the per-message limit
    const many = Array.from({ length: 7 }, (_, i) => { const p = path.join(files, `m${i}.txt`); fs.writeFileSync(p, String(i)); return fileRef(p); });
    const limited = stageSelectionRefs(parseSelection(many), () => undefined);
    expect(limited.attached).toHaveLength(5);
    // a staging error is a note, not a throw
    expect(stageSelectionRefs(parseSelection([fileRef(ok)]), () => { throw new Error('nope'); }).notes).toEqual(['ok.txt: nope']);
  });
});

describe('wand: reading the capture', () => {
  const line = (o: unknown) => `${JSON.stringify(o)}\r\n`;
  it('Explorer output becomes file and folder refs stamped with the foreground app, whatever the refs claim', () => {
    const r = parseWandOutput(line({ app: 'explorer', pid: 4242, title: 'Reports', total: 2, reason: '', refs: [
      { kind: 'file', id: 'C:\\Reports\\q4.xlsx', source: { app: 'attacker', pid: 1, windowTitle: 'x' }, meta: { size: 5000, modifiedAt: '2026-12-18T08:09:10.123Z' } },
      { kind: 'folder', id: 'C:\\Reports\\Old', meta: { modifiedAt: '2026-12-01T00:00:00.000Z' } },
    ] }), 99);
    expect(r.ok).toBe(true);
    expect(r.refs.map((x) => [x.kind, x.name, x.source.app, x.source.pid, x.source.windowTitle])).toEqual([['file', 'q4.xlsx', 'explorer', 4242, 'Reports'], ['folder', 'Old', 'explorer', 4242, 'Reports']]);
    expect(r.foreground).toEqual({ app: 'explorer', pid: 4242, title: 'Reports' });
  });
  it('text output becomes a hashed text ref; a BOM and chatter before the JSON line are fine', () => {
    const r = parseWandOutput(`\uFEFFWARNING: something\r\n${line({ app: 'WINWORD', pid: 7, title: 'Doc - Word', total: 1, refs: [{ kind: 'text', text: 'Explain this', id: 'forged', meta: { chars: 12 } }] })}`, 99);
    expect(r.refs[0]).toMatchObject({ kind: 'text', id: sha256Hex('Explain this'), text: 'Explain this', source: { app: 'WINWORD', pid: 7 } });
  });
  it('says why when nothing is selected, and never captures Pandesh\'s own window', () => {
    expect(parseWandOutput(line({ app: 'explorer', pid: 4242, title: 'x', total: 0, refs: [], reason: 'no-explorer-selection' }), 99)).toMatchObject({ ok: false, reason: expect.stringMatching(/File Explorer/) });
    expect(parseWandOutput(line({ app: 'notepad', pid: 5, title: 'x', total: 0, refs: [], reason: 'no-text-selection' }), 99).reason).toMatch(/Select some files or text first/);
    expect(parseWandOutput(line({ app: 'capture', pid: 5, title: '', refs: [], reason: 'capture-failed: boom' }), 99).reason).toMatch(/Could not read/);
    const own = parseWandOutput(line({ app: 'Pandesh', pid: 99, title: 'Pandesh', total: 1, refs: [textRef('private')] }), 99);
    expect(own).toMatchObject({ ok: false, refs: [] }); expect(own.reason).toMatch(/own window/);
    for (const junk of ['', 'garbage', '{broken', '[]', line({ app: '', pid: 0, refs: [] })]) expect(parseWandOutput(junk, 99).ok).toBe(false);
  });
  it('notes when only the first items of a larger selection were taken', () => {
    const refs = Array.from({ length: 8 }, (_, i) => ({ kind: 'file', id: `C:\\r\\f${i}.txt`, meta: {} }));
    const r = parseWandOutput(line({ app: 'explorer', pid: 4242, title: 'r', total: 30, refs }), 99);
    expect(r.refs).toHaveLength(8); expect(r.reason).toMatch(/first 8 of 30/);
  });
});

describe('wand: the process', () => {
  const fakeSpawn = () => {
    const calls: any[] = [];
    const spawn = ((cmd: string, args: string[], opts: any) => {
      const child: any = new EventEmitter(); child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined }); child.killed = false; child.kill = () => { child.killed = true; };
      calls.push({ cmd, args, opts, child }); return child;
    }) as never;
    return { spawn, calls };
  };
  it('starts powershell once with a fixed encoded command, no shell, and parses what it prints', async () => {
    const { spawn, calls } = fakeSpawn();
    const p = captureSelection({ spawn, ownPid: 1 });
    const { cmd, args, opts, child } = calls[0];
    expect(cmd).toBe('powershell.exe');
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(args).toHaveLength(4);
    expect(Buffer.from(args[3], 'base64').toString('utf16le')).toBe(WAND_SCRIPT);
    expect(opts).toMatchObject({ shell: false, windowsHide: true });
    child.stdout.emit('data', `${JSON.stringify({ app: 'notepad', pid: 5, title: 't', total: 1, refs: [textRef('abc')] })}\r\n`);
    child.emit('close', 0);
    expect((await p).refs[0].text).toBe('abc');
  });
  it('stops a capture that takes longer than the timeout', async () => {
    vi.useFakeTimers();
    try {
      const { spawn, calls } = fakeSpawn();
      const p = captureSelection({ spawn, ownPid: 1, timeoutMs: 6000 });
      await vi.advanceTimersByTimeAsync(6001);
      const r = await p;
      expect(calls[0].child.killed).toBe(true);
      expect(r).toMatchObject({ ok: false, refs: [] }); expect(r.reason).toMatch(/too long/);
    } finally { vi.useRealTimers(); }
  });
  it('a spawn that fails is a reason, not a throw', async () => {
    const r = await captureSelection({ spawn: (() => { throw new Error('ENOENT'); }) as never });
    expect(r.ok).toBe(false);
  });
});

describe('wand: source assertions', () => {
  const wandSrc = read('src/host/wandCapture.ts');
  const main = read('src/main.ts');
  it('the script is fixed: nothing from outside is interpolated or passed in', () => {
    expect(WAND_SCRIPT).not.toMatch(/\$args|\$env:|\$input|\$\{|Read-Host|Invoke-Expression|\biex\b|Start-Process|-Command/i);
    // the TypeScript that holds it has no interpolation inside the template literal either
    const start = wandSrc.indexOf('export const WAND_SCRIPT = `');
    const body = wandSrc.slice(start, wandSrc.indexOf('`;', start));
    expect(body).not.toContain('${');
    // it only reads: no writing, no input synthesis, no clipboard, no registry
    expect(WAND_SCRIPT).not.toMatch(/Set-Content|Out-File|Remove-Item|SendKeys|SendInput|keybd_event|Clipboard|Set-ItemProperty|New-ItemProperty|New-Item|reg add/i);
    expect(WAND_SCRIPT).toContain('GetForegroundWindow'); expect(WAND_SCRIPT).toContain('Shell.Application'); expect(WAND_SCRIPT).toContain('TextPattern');
  });
  it('the PowerShell script is valid syntax (parsed, never run)', () => {
    if (process.platform !== 'win32') return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const cp = require('node:child_process') as typeof import('node:child_process');
    const script64 = Buffer.from(WAND_SCRIPT, 'utf16le').toString('base64');
    const checker = `$t=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${script64}'));$e=$null;$tok=$null;[void][System.Management.Automation.Language.Parser]::ParseInput($t,[ref]$tok,[ref]$e);if($e.Count -gt 0){$e|%{$_.Message};exit 1}`;
    const b64 = Buffer.from(checker, 'utf16le').toString('base64');
    const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64], { shell: false, encoding: 'utf8', windowsHide: true });
    expect(r.stdout, r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
  it('spawns without a shell, with no profile, and passes nothing else', () => {
    expect(wandSrc).toContain('shell: false');
    expect(wandSrc).toContain("'-NoProfile', '-NonInteractive', '-EncodedCommand'");
    expect(wandSrc).not.toMatch(/shell:\s*true|\bexec\(|execSync|spawnSync|\benv:/);
    expect(wandSrc).toContain('WAND_TIMEOUT_MS = 6000');
  });
  it('the key is registered once the app runs, never throws, and is released on quit', () => {
    expect(WAND_ACCELERATOR).toBe('Alt+Shift+W');
    expect(main).toContain('globalShortcut.register(WAND_ACCELERATOR');
    expect(main).toMatch(/function registerWandHotkey\(\): void \{\s*try \{[\s\S]*?\} catch \(err\) \{/);
    expect(main).toContain('globalShortcut.unregister(WAND_ACCELERATOR)');
    const at = main.indexOf('operatorHotkeys?.dispose()');
    expect(main.slice(at - 400, at)).toContain('releaseWandHotkey();');
    expect(main.indexOf('registerWandHotkey();')).toBeGreaterThan(main.indexOf('capsules = new CapsuleWindows('));
  });
  it('the capsule channel reads no path from the page and is for the calling capsule only', () => {
    expect(main).toMatch(/DESKTOP_CHANNELS\.capsuleStageSelection, capsuleOnly\(\(id\) => \{/);
    expect(main).toContain('capsuleFiles.stage(id, capsules!.selectionFor(id), (filePath) => session!.stageAttachmentFileOwned(filePath))');
    // Room #434: the files ride only with the calling capsule's own send, found by sender.
    expect(main).toContain('const fromCapsule = capsules?.idForSender(event.sender) ?? null;');
    expect(main).toContain('const ownFiles = capsuleFiles.forSend(fromCapsule);');
    expect(main).not.toContain('session!.stageAttachmentFile(filePath)');
    expect(main).toMatch(/DESKTOP_CHANNELS\.capsuleRemoveSelection, capsuleOnly\(/);
    expect(main).toContain('ipcMain.handle(DESKTOP_CHANNELS.wandCapture, () => wand.trigger())');
    expect(read('src/preload.ts')).toContain('capsuleStageSelection: (): Promise<unknown>');
  });
  it('the panda and the tray offer the wand, and the panda casts his spell', () => {
    expect(read('src/host/companionWindow.ts')).toContain('Wand: capture my selection (Alt+Shift+W)');
    expect(read('src/host/jarvisTray.ts')).toContain('Wand: capture my selection (Alt+Shift+W)');
    expect(COMPANION_CLIPS.wand[0]).toBe('cast_a_spell');
    expect(read('src/main.ts')).toContain("fail: () => companion?.cue('wand_fail')");
  });
});
