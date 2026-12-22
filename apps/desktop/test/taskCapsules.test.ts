import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCapsules, readCapsules, CAPSULE_FILE } from '../src/host/capsuleStore';
import { readSelectedBy } from '../src/host/workspaceRouting';
import { followsSelection } from '../renderer-v2/src/chatWorkspace';
import { capsuleState, capsuleTitle } from '../renderer-v2/src/capsule/capsuleModel';
import { DesktopSession } from '../src/host/desktopSession';

// A stand-in for Electron: fake windows that record what the host did to them.
const fake = vi.hoisted(() => {
  const wins: any[] = [];
  class FakeWindow {
    bounds: any; visible = false; focused = false; destroyed = false; topmost = false; resizable: boolean; skipTaskbar: boolean; minSize: any; level: any = null; opts: any;
    shown = 0; loaded: any[] = []; handlers: Record<string, Array<() => void>> = {};
    webContents = { setWindowOpenHandler: () => undefined, on: () => undefined, send: () => undefined };
    constructor(opts: any) { this.opts = opts; this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }; this.resizable = opts.resizable !== false; this.skipTaskbar = Boolean(opts.skipTaskbar); this.minSize = { width: opts.minWidth, height: opts.minHeight }; wins.push(this); }
    setAlwaysOnTop(on: boolean, level?: string) { this.topmost = on; this.level = on ? level ?? 'floating' : null; } moveTop() {}
    on(ev: string, fn: () => void) { (this.handlers[ev] ??= []).push(fn); }
    once(ev: string, fn: () => void) { this.on(ev, fn); }
    emit(ev: string) { for (const fn of this.handlers[ev] ?? []) fn(); }
    async loadFile(file: string, o?: any) { this.loaded.push({ file, o }); this.emit('ready-to-show'); }
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; } isMinimized() { return false; } restore() {}
    show() { this.visible = true; this.shown += 1; } showInactive() { this.visible = true; } focus() { this.focused = true; }
    setBounds(b: any) { this.bounds = { ...b }; } getBounds() { return { ...this.bounds }; }
    setResizable(v: boolean) { this.resizable = v; } setSkipTaskbar(v: boolean) { this.skipTaskbar = v; } setMinimumSize(width: number, height: number) { this.minSize = { width, height }; }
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

const { CapsuleWindows, PILL_SIZE, CAPSULE_MIN_SIZE } = await import('../src/host/capsuleWindows');

describe('task capsules: the store', () => {
  it('drops bad entries, keeps good ones, and caps the list', () => {
    const good = { id: 'abcdef012345', conversationId: 'conv_1', title: 'A task', mode: 'pill', bounds: { x: 1, y: 2, width: 500, height: 600 }, pillAt: { x: 10, y: 20 } };
    const parsed = parseCapsules({ capsules: [
      good,
      { ...good, id: 'ABC' }, // bad id
      { ...good, id: 'abcdef012346', conversationId: '../x y' }, // bad conversation
      { ...good, id: 'abcdef012347', conversationId: 7 },
      { ...good, id: 'abcdef012345' }, // duplicate id
      { ...good, id: 'abcdef012348' }, // same conversation as the first: a duplicate window
      { id: 'abcdef012349', conversationId: null, title: 'x'.repeat(200), mode: 'weird', bounds: { x: 1, y: 2, width: -5, height: 3 } },
      'junk', null,
    ] });
    expect(parsed.capsules.map((c) => c.id)).toEqual(['abcdef012345', 'abcdef012349']);
    expect(parsed.capsules[0]).toEqual(good);
    expect(parsed.capsules[1]).toEqual({ id: 'abcdef012349', conversationId: null, title: 'x'.repeat(60), mode: 'open' });
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `cap${String(i).padStart(8, '0')}`, conversationId: `c${i}`, title: '', mode: 'open' }));
    expect(parseCapsules({ capsules: many }).capsules).toHaveLength(12);
    expect(parseCapsules('nope')).toEqual({ capsules: [] });
  });
  it('a missing or corrupt file reads as empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-caps-'));
    try {
      expect(readCapsules(dir)).toEqual({ capsules: [] });
      fs.writeFileSync(path.join(dir, CAPSULE_FILE), '{not json');
      expect(readCapsules(dir)).toEqual({ capsules: [] });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('task capsules: windows', () => {
  let dir: string; let views: any[];
  const file = () => path.join(dir, CAPSULE_FILE);
  const stored = () => JSON.parse(fs.readFileSync(file(), 'utf8')).capsules as any[];
  const make = () => new CapsuleWindows({ dataDir: dir, preloadPath: 'p.js', entryFile: 'capsule.html', sandbox: true, log: () => undefined, sendState: (_w, v) => views.push(v) });
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-caps-')); fake.wins.length = 0; views = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('opens one dark, sandboxed, frameless window per conversation and loads its own entry with its id', async () => {
    const c = make();
    const id = await c.open('conv_1', 'First');
    expect(id).toMatch(/^[a-z0-9]{8,16}$/);
    const w = fake.wins[0];
    expect(w.opts).toMatchObject({ frame: false, backgroundColor: '#0b0f14', resizable: true, width: 560, height: 680, minWidth: 420, minHeight: 360 });
    expect(w.opts.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, preload: 'p.js' });
    expect(w.loaded).toEqual([{ file: 'capsule.html', o: { query: { capsule: id } } }]);
    expect(w.visible).toBe(true); expect(w.topmost).toBe(false);
    expect(stored()).toEqual([{ id, conversationId: 'conv_1', title: 'First', mode: 'open' }]);
    expect(c.idForSender(w.webContents)).toBe(id);
  });

  it('is idempotent: the same conversation opens no second window, and the existing one is shown and focused', async () => {
    const c = make();
    const id = await c.open('conv_1', 'First');
    const w = fake.wins[0]; w.focused = false; w.visible = false;
    expect(await c.open('conv_1')).toBe(id);
    expect(fake.wins).toHaveLength(1);
    expect(w.visible).toBe(true); expect(w.focused).toBe(true);
    expect(stored()).toHaveLength(1);
    // a pill is expanded again by opening its conversation
    c.minimize(id);
    expect(await c.open('conv_1')).toBe(id);
    expect(c.view(id)!.mode).toBe('open'); expect(fake.wins).toHaveLength(1);
    // a new chat (null) always gets a window of its own
    const a = await c.open(null); const b = await c.open(null);
    expect(new Set([id, a, b]).size).toBe(3); expect(fake.wins).toHaveLength(3);
    await expect(c.open('../bad id')).rejects.toThrow();
  });

  it('minimize makes a small always-on-top pill (pop-up-menu level); expand restores the saved bounds', async () => {
    const c = make();
    const id = await c.open('conv_1', 'First');
    const w = fake.wins[0];
    w.setBounds({ x: 200, y: 100, width: 700, height: 500 });
    c.minimize(id);
    expect(w.bounds).toMatchObject({ width: PILL_SIZE.width, height: PILL_SIZE.height });
    expect(w.topmost).toBe(true); expect(w.level).toBe('pop-up-menu'); expect(w.resizable).toBe(false); expect(w.skipTaskbar).toBe(true);
    expect(views.at(-1)).toMatchObject({ id, mode: 'pill' });
    expect(stored()[0]).toMatchObject({ mode: 'pill', bounds: { x: 200, y: 100, width: 700, height: 500 } });
    c.expand(id);
    expect(w.bounds).toEqual({ x: 200, y: 100, width: 700, height: 500 });
    expect(w.topmost).toBe(false); expect(w.resizable).toBe(true); expect(w.skipTaskbar).toBe(false); expect(w.minSize).toEqual({ width: CAPSULE_MIN_SIZE.width, height: CAPSULE_MIN_SIZE.height });
    expect(stored()[0].mode).toBe('open');
    expect(views.at(-1)).toMatchObject({ mode: 'open' });
  });

  it('remembers a moved pill and a resized window once they settle, and writes nothing when nothing changed', async () => {
    const c = make();
    const id = await c.open('conv_1', 'First');
    const w = fake.wins[0];
    w.setBounds({ x: 50, y: 60, width: 640, height: 480 }); w.emit('resize');
    vi.advanceTimersByTime(500);
    expect(stored()[0].bounds).toEqual({ x: 50, y: 60, width: 640, height: 480 });
    fs.rmSync(file()); // nothing changed from here: nothing may be written back
    w.emit('move'); vi.advanceTimersByTime(500);
    c.setConversation(id, 'conv_1', 'First');
    expect(fs.existsSync(file())).toBe(false);
    c.minimize(id);
    w.setBounds({ x: 900, y: 40, width: PILL_SIZE.width, height: PILL_SIZE.height }); w.emit('move');
    vi.advanceTimersByTime(500);
    expect(stored()[0].pillAt).toEqual({ x: 900, y: 40 });
  });

  it('close destroys that window and forgets it, and touches nothing else', async () => {
    const c = make();
    const a = await c.open('conv_1', 'One'); const b = await c.open('conv_2', 'Two');
    c.close(a);
    expect(fake.wins[0].destroyed).toBe(true); expect(fake.wins[1].destroyed).toBe(false);
    expect(stored().map((r) => r.id)).toEqual([b]);
    expect(c.view(a)).toBeNull(); expect(c.windows()).toHaveLength(1);
    // closing by another route (Alt+F4) is the same; quitting the app is not
    fake.wins[1].emit('closed');
    expect(stored()).toEqual([]);
    const d = await c.open('conv_3'); c.markQuitting(); fake.wins[2].emit('closed');
    expect(stored().map((r) => r.id)).toEqual([d]);
  });

  it('setConversation persists, and refuses a conversation another capsule already shows', async () => {
    const c = make();
    const id = await c.open(null);
    expect(stored()[0]).toMatchObject({ conversationId: null, title: '' });
    c.setConversation(id, 'conv_9', '  Plan   the trip  ');
    expect(stored()[0]).toMatchObject({ conversationId: 'conv_9', title: 'Plan the trip' });
    expect(views.at(-1)).toMatchObject({ id, conversationId: 'conv_9' });
    const other = await c.open(null);
    expect(c.setConversation(other, 'conv_9', 'dup')!.conversationId).toBeNull();
    expect(await c.open('conv_9')).toBe(id); // and opening it finds the first one
  });

  it('restoreAll reopens the stored capsules in their mode after a restart, and destroy keeps them for next time', async () => {
    const c = make();
    const a = await c.open('conv_1', 'One'); const b = await c.open('conv_2', 'Two');
    fake.wins[0].emit('will-resize'); // by hand
    fake.wins[0].setBounds({ x: 120, y: 80, width: 600, height: 500 });
    c.minimize(b); c.minimize(a); c.expand(a);
    c.destroy(); // shutdown: windows go, records stay
    expect(fake.wins.every((w) => w.destroyed)).toBe(true);
    fake.wins.length = 0;
    const again = make();
    expect(again.windows()).toHaveLength(0);
    await again.restoreAll();
    expect(fake.wins).toHaveLength(2);
    expect(again.view(a)).toMatchObject({ conversationId: 'conv_1', mode: 'open' });
    expect(again.view(b)).toMatchObject({ conversationId: 'conv_2', mode: 'pill' });
    const wa = fake.wins[0]; const wb = fake.wins[1];
    expect(wa.bounds).toMatchObject({ width: 600, height: 500 }); expect(wa.topmost).toBe(false);
    expect(wb.bounds).toMatchObject({ width: PILL_SIZE.width, height: PILL_SIZE.height }); expect(wb.level).toBe('pop-up-menu');
    expect(await again.open('conv_1')).toBe(a); expect(fake.wins).toHaveLength(2); // still never a duplicate
  });

  const apart = (list: any[]) => list.every((a, i) => list.every((b, j) => i === j || a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));

  it('several windows opened after one another never cover each other (Multiverse and three chats)', async () => {
    const c = make();
    await c.open(null); await c.open(null); await c.openPanel('multiverse'); await c.open(null);
    expect(apart(fake.wins.map((w) => w.bounds))).toBe(true);
    await c.open(null); await c.open(null);
    expect(apart(fake.wins.map((w) => w.bounds))).toBe(true);
  });

  it('when the screen is full the oldest become pills; nothing overlaps and nothing is lost', async () => {
    const c = make();
    for (let i = 0; i < 12; i += 1) await c.open(null);
    const open = c.list().filter((r) => r.mode === 'open');
    expect(open.length).toBeGreaterThanOrEqual(4);
    expect(open.length).toBeLessThan(12);
    expect(apart(open.map((r) => c.window(r.id)!.getBounds()))).toBe(true);
    expect(open.at(-1)!.id).toBe(c.list().at(-1)!.id); // the newest is always open
    expect(c.windows()).toHaveLength(12);
  });

  it('never moves a window the person placed, and arranges the others around it', async () => {
    const c = make();
    await c.open(null);
    const mine = fake.wins[0];
    mine.emit('will-move');
    mine.setBounds({ x: 500, y: 100, width: 560, height: 680 });
    c.minimize(c.list()[0]!.id); c.expand(c.list()[0]!.id); // its place is on record
    for (let i = 0; i < 4; i += 1) await c.open(null);
    expect(mine.bounds).toEqual({ x: 500, y: 100, width: 560, height: 680 });
    expect(apart(c.list().filter((r) => r.mode === 'open').map((r) => c.window(r.id)!.getBounds()))).toBe(true);
    expect(stored()[0]).toMatchObject({ byHand: true });
    expect(stored().slice(1).every((r: any) => r.byHand === undefined)).toBe(true);
  });

  it('after a restart at most four windows come back open, apart from each other; the rest are pills', async () => {
    fs.writeFileSync(file(), JSON.stringify({ capsules: Array.from({ length: 11 }, (_, i) => ({ id: `abcdef0123${10 + i}`, conversationId: `conv_${i}`, title: 'T', mode: 'open', bounds: { x: 600 + i * 20, y: 200, width: 560, height: 680 } })) }));
    const c = make();
    await c.restoreAll();
    const open = c.list().filter((r) => r.mode === 'open');
    expect(open.map((r) => r.conversationId)).toEqual(['conv_7', 'conv_8', 'conv_9', 'conv_10']);
    expect(apart(open.map((r) => c.window(r.id)!.getBounds()))).toBe(true);
    expect(c.windows()).toHaveLength(11); // nothing is lost
  });

  it('a window off every display is moved back onto one', async () => {
    fs.writeFileSync(file(), JSON.stringify({ capsules: [{ id: 'abcdef012345', conversationId: 'conv_1', title: '', mode: 'open', byHand: true, bounds: { x: 9000, y: 9000, width: 560, height: 680 } }] }));
    const c = make(); await c.restoreAll();
    const b = fake.wins[0].bounds;
    expect(b.x + b.width).toBeLessThanOrEqual(fake.area.width); expect(b.y + b.height).toBeLessThanOrEqual(fake.area.height);
  });
});

describe('task capsules: workspace ids and the sender guard', () => {
  it('readSelectedBy accepts capsule:<id> and rejects junk', () => {
    const at = (by: unknown) => readSelectedBy('d', () => JSON.stringify({ by }));
    expect(at('capsule:abcdef012345')).toBe('capsule:abcdef012345');
    expect(at('companion')).toBe('companion');
    expect(at('capsule:')).toBe('main'); expect(at('capsule:ABC')).toBe('main'); expect(at('capsule:../../x')).toBe('main'); expect(at('capsule:abc')).toBe('main');
    expect(at('other')).toBe('main'); expect(at(7)).toBe('main');
    expect(readSelectedBy('d', () => { throw new Error('missing'); })).toBe('main');
  });
  it('a capsule follows only its own selection', () => {
    expect(followsSelection('capsule:abcdef012345', 'capsule:abcdef012345', false)).toBe(true);
    expect(followsSelection('capsule:abcdef012345', 'capsule:abcdef012346', true)).toBe(false);
    expect(followsSelection('capsule:abcdef012345', 'main', true)).toBe(false);
    expect(followsSelection(undefined, 'capsule:abcdef012345', false)).toBe(false);
  });
  it('main.ts guards a capsule sender with its own entry document, and routes capsule-only calls by sender', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    const body = main.slice(main.indexOf('function registerIpc(): void {'));
    expect(body).toContain('if (capsules?.idForSender(event.sender)) {');
    expect(body).toContain('trustedIpcSender(event.senderFrame, [capsuleEntry()])');
    expect(body).toContain("const entry = window && !window.isDestroyed() && event.sender === window.webContents ? rendererEntry() : null;"); // the main-window line is unchanged
    expect(main).toContain("path.join(__dirname, '..', 'renderer', 'v2', 'capsule.html')");
    expect(main).toContain('entryFile: capsuleEntry()');
    expect(main).toContain('for (const w of capsules?.windows() ?? []) w.webContents.send(channel, payload);');
    expect(main).toContain("return capsuleId ? `capsule:${capsuleId}` : 'main';");
    expect(body).toMatch(/const capsuleOnly = [\s\S]*if \(!id \|\| !capsules\) return null;/);
    for (const ch of ['capsuleGetState', 'capsuleMinimize', 'capsuleExpand', 'capsuleClose', 'capsuleSetConversation']) expect(body).toMatch(new RegExp(`DESKTOP_CHANNELS\\.${ch}, capsuleOnly\\(`));
    expect(body).toContain('DESKTOP_CHANNELS.capsuleOpen, async');
    const win = fs.readFileSync(path.join(__dirname, '..', 'src', 'host', 'capsuleWindows.ts'), 'utf8');
    expect(win.match(/loadFile\(|loadURL\(/g)).toHaveLength(1);
    expect(win).toContain("win.webContents.on('will-navigate', (event) => event.preventDefault());");
    expect(win).toContain("setAlwaysOnTop(true, 'pop-up-menu')");
  });
  it('the page is bundled and shipped like the panda page: same CSP, own script, git-ignored build output', () => {
    const root = path.join(__dirname, '..');
    const csp = (f: string) => /Content-Security-Policy" content="([^"]+)"/.exec(fs.readFileSync(path.join(root, 'renderer', 'v2', f), 'utf8'))![1];
    expect(csp('capsule.html')).toBe(csp('companion.html'));
    expect(fs.readFileSync(path.join(root, 'renderer', 'v2', 'capsule.html'), 'utf8')).toContain('<script src="capsule.js"></script>');
    expect(fs.readFileSync(path.join(root, 'esbuild.mjs'), 'utf8')).toContain("path.join(desktopRoot, 'renderer', 'v2', 'capsule.js')");
    expect(fs.readFileSync(path.join(root, '..', '..', '.gitignore'), 'utf8')).toContain('apps/desktop/renderer/v2/capsule.js');
  });
});

describe('task capsules: the state word', () => {
  const snap = (o: any = {}) => ({ running: false, awaitingApproval: false, activeConversationId: null, lastTurnOutcome: null, pendingApproval: null, ...o });
  it('is computed per conversation from the shared snapshot', () => {
    expect(capsuleState(snap(), 'c1')).toBe('idle');
    expect(capsuleState(snap({ running: true, activeConversationId: 'c1' }), 'c1')).toBe('working');
    expect(capsuleState(snap({ running: true, activeConversationId: 'c2' }), 'c1')).toBe('idle'); // another chat's task
    expect(capsuleState(snap({ awaitingApproval: true, pendingApproval: { conversationId: 'c1' }, activeConversationId: 'c2' }), 'c1')).toBe('needs');
    expect(capsuleState(snap({ awaitingApproval: true, pendingApproval: { conversationId: 'c2' }, activeConversationId: 'c1' }), 'c1')).toBe('idle');
    expect(capsuleState(snap({ awaitingApproval: true, activeConversationId: 'c1' }), 'c1')).toBe('needs');
    expect(capsuleState(snap({ activeConversationId: 'c1', lastTurnOutcome: 'completed' }), 'c1')).toBe('done');
    expect(capsuleState(snap({ activeConversationId: 'c1', lastTurnOutcome: 'failed' }), 'c1')).toBe('failed');
    expect(capsuleState(snap({ activeConversationId: 'c2', lastTurnOutcome: 'failed' }), 'c1')).toBe('idle');
    expect(capsuleState(snap({ running: true, activeConversationId: 'c1' }), null)).toBe('idle');
    expect(capsuleState(null, 'c1')).toBe('idle');
  });
  it('the title is the first message, at most 60 characters', () => {
    expect(capsuleTitle('  hello \n  world ')).toBe('hello world');
    expect(capsuleTitle('x'.repeat(100))).toHaveLength(60);
    expect(capsuleTitle(null)).toBe('');
  });
});

describe('task capsules: a read-only approval state, no select-on-focus', () => {
  const action = (o: any = {}) => ({ approvalId: 'appr-1', attemptId: 'att-1', kind: 'mutation', status: 'pending', actionable: true, toolName: 'write_file', arguments: { path: 'a.ts' }, requestedAt: new Date().toISOString(), resolvedAt: null, resolution: null, expectedAttemptRevision: 1, expectedAttemptStatus: 'waiting_for_approval', requestedActionDigest: 'd', frozenContextHash: 'h', revision: 1, presentation: null, outcome: 'pending', invocation: null, ...o });

  it('pendingApprovalFor reports a waiting approval and never changes selection, pending or the active attempt', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-capsule-approval-'));
    try {
      const session = new DesktopSession({ productRoot: process.cwd(), dataDir });
      const internal = session as unknown as { coreState: string; selectedConversationId: string | null; client: unknown; pending: unknown; active: unknown };
      internal.coreState = 'connected';
      internal.selectedConversationId = 'conv_other';
      const asked: string[] = [];
      let actions: any[] = [action()];
      internal.client = { listCapabilityActions: vi.fn(async (id: string) => { asked.push(id); return { attemptId: 'att-1', actions }; }) };
      const before = { selected: internal.selectedConversationId, pending: internal.pending, active: internal.active, snap: JSON.stringify(session.snapshot()) };

      const hit = await session.pendingApprovalFor('conv_mine');
      expect(hit).toMatchObject({ pending: true, approvalId: 'appr-1', toolName: 'write_file' });
      expect(typeof hit.summary).toBe('string');
      expect(asked).toEqual(['conv_mine']);
      // the host's own state is exactly as it was
      expect(internal.selectedConversationId).toBe(before.selected);
      expect(internal.pending).toBe(before.pending); expect(internal.pending).toBeUndefined();
      expect(internal.active).toBe(before.active);
      expect(JSON.stringify(session.snapshot())).toBe(before.snap);
      expect(session.snapshot().awaitingApproval).toBe(false);

      // not actionable, resolved or empty: not pending
      actions = [action({ actionable: false })]; expect(await session.pendingApprovalFor('conv_mine')).toEqual({ pending: false });
      actions = [action({ status: 'approved' })]; expect(await session.pendingApprovalFor('conv_mine')).toEqual({ pending: false });
      actions = []; expect(await session.pendingApprovalFor('conv_mine')).toEqual({ pending: false });
      // no conversation: no call at all; a failing client reads as not pending
      asked.length = 0;
      expect(await session.pendingApprovalFor(null)).toEqual({ pending: false }); expect(asked).toEqual([]);
      internal.client = { listCapabilityActions: async () => { throw new Error('core down'); } };
      expect(await session.pendingApprovalFor('conv_mine')).toEqual({ pending: false });
      expect(internal.pending).toBeUndefined(); expect(internal.selectedConversationId).toBe('conv_other');
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('the capsule channel is capsule-only and answers for the sender\'s own conversation, never one from the page', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    const line = main.split('\n').find((l) => l.includes('DESKTOP_CHANNELS.capsulePendingApproval,'))!;
    expect(line).toContain('capsuleOnly((id) =>'); // no argument from the page is taken
    expect(line).toContain('capsules!.view(id)?.conversationId'); // the id the host stored for the sending window
    expect(line).toContain('session?.pendingApprovalFor(');
    expect(line).not.toMatch(/\.\.\.args|_event|conversationId: unknown/);
    expect(main).toMatch(/DESKTOP_CHANNELS\.capsuleOpenMain, capsuleOnly\(\(\) => showJarvisWindow\(\)\)/);
    // and the preload exposes it without a parameter
    const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.ts'), 'utf8');
    expect(preload).toContain('capsulePendingApproval: (): Promise<unknown> =>');
  });

  it('CapsuleApp never selects a conversation on focus; only the Open approval click does', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', 'capsule', 'CapsuleApp.tsx'), 'utf8');
    expect(src).not.toMatch(/addEventListener\(\s*['"]focus['"]/);
    expect(src).not.toMatch(/onFocus/);
    const calls = src.match(/openConversation\(/g) ?? [];
    expect(calls).toHaveLength(1);
    const at = src.indexOf('openConversation(');
    const fnStart = src.lastIndexOf('const openApproval = () =>', at);
    expect(fnStart).toBeGreaterThan(-1);
    expect(at - fnStart).toBeLessThan(250); // inside openApproval
    expect(src).toMatch(/onClick=\{openApproval\}/);
    expect(src).toContain('{needsYou && <button');
    expect(src).toContain('api.capsulePendingApproval');
    expect(src).toMatch(/setTimeout\(check, 500\)/); expect(src).toMatch(/setInterval\(check, 15_000\)/);
    expect(src).not.toMatch(/capsule(Minimize|Expand)[^;]*openConversation/);
  });
});

describe('P1 scratch run fixes', () => {
  it('a capsule chat never selects its conversation on mount or expand; an existing chat opens with its title', () => {
    const chat = fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', 'Chat.tsx'), 'utf8');
    expect(chat).toContain("if (openConversationId && !workspace.startsWith('capsule:')) void api.openConversation(openConversationId, true)");
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toContain('try { return await capsules.open(conversationId, title); }');
  });
});

describe('a capsule without a conversation starts a new chat', () => {
  it('never falls back to the chat another window selected', () => {
    const chat = fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', 'Chat.tsx'), 'utf8');
    expect(chat).toContain("const convId = openConversationId ?? windowConversation(own, workspace, snapshot?.selectedConversationId ?? null, snapshot?.selectedBy);");
  });
});

describe('Spells capsule (Spell Forge)', () => {
  it('keeps at most one capsule per panel, only known panels, never with a conversation or an app', () => {
    const parsed = parseCapsules({ capsules: [
      { id: 'aaaaaaaaaaaa', conversationId: null, title: 'Spells', mode: 'open', panel: 'spells' },
      { id: 'dddddddddddd', conversationId: null, title: 'Proofs', mode: 'open', panel: 'proofs' },
      { id: 'eeeeeeeeeeee', conversationId: null, title: 'x', mode: 'open', panel: 'shell' },
      { id: 'bbbbbbbbbbbb', conversationId: null, title: 'Spells again', mode: 'open', panel: 'spells' },
      { id: 'cccccccccccc', conversationId: 'conv_1', title: 'x', mode: 'open', panel: 'spells' },
    ] });
    expect(parsed.capsules.map((c) => [c.id, c.panel])).toEqual([['aaaaaaaaaaaa', 'spells'], ['dddddddddddd', 'proofs']]);
  });
  it('the spell IPC is for the Spells capsule only and takes only folders the host picker returned', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toContain("if (!session || !spellsCapsule(event)) throw new Error('only the Spells window can do this');");
    expect(main).toContain("if (typeof a[k] !== 'string' || !pickedSpellFolders.has(path.resolve(a[k] as string).toLowerCase())) throw new Error('pick the folder with the folder button');");
  });
});

describe('Living Desktop roles and progress (owner vision 2026-12-18)', () => {
  it('picks the role panda from the tools the run used, then the kind and title', async () => {
    const { capsuleRole, planProgress } = await import('../renderer-v2/src/capsule/capsuleModel');
    expect(capsuleRole({ tools: ['web_research', 'web_research', 'write_file'] })).toEqual({ panda: '26', role: 'Research' });
    expect(capsuleRole({ tools: ['write_file', 'run_command', 'web_research'] })).toEqual({ panda: '22', role: 'Engineer' });
    expect(capsuleRole({ tools: ['calendar_create_event'] }).panda).toBe('30');
    expect(capsuleRole({ title: 'Plan our Bali trip' })).toEqual({ panda: '24', role: 'Travel' });
    expect(capsuleRole({ panel: 'spells' }).panda).toBe('25');
    expect(capsuleRole({ title: 'Hello' })).toEqual({ panda: '21', role: 'Pandesh' });
    expect(planProgress([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }])).toEqual({ done: 1, total: 3 });
    expect(planProgress([])).toBeNull();
  });
  it('reads only lineup-named portraits from the avatar folder', async () => {
    const { readPortrait } = await import('../src/host/avatarLibrary');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portraits-'));
    try {
      fs.mkdirSync(path.join(dir, 'kit', 'portraits'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'kit', 'portraits', 'Pandesh-26-portrait.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      expect(await readPortrait('26', dir)).toBe('data:image/png;base64,iVBORw==');
      expect(await readPortrait('../26', dir)).toBeNull();
      expect(await readPortrait('99', dir)).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
