import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCapsules, CAPSULE_FILE } from '../src/host/capsuleStore';

// A stand-in for Electron: fake windows that record what the host did to them (same shape as taskCapsules.test.ts).
const fake = vi.hoisted(() => {
  const wins: any[] = [];
  class FakeWindow {
    bounds: any; visible = false; destroyed = false; loaded: any[] = []; handlers: Record<string, Array<() => void>> = {};
    webContents = { setWindowOpenHandler: () => undefined, on: () => undefined, send: () => undefined };
    constructor(opts: any) { this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }; wins.push(this); }
    setAlwaysOnTop() {} moveTop() {}
    on(ev: string, fn: () => void) { (this.handlers[ev] ??= []).push(fn); }
    once(ev: string, fn: () => void) { this.on(ev, fn); }
    emit(ev: string) { for (const fn of this.handlers[ev] ?? []) fn(); }
    async loadFile(file: string, o?: any) { this.loaded.push({ file, o }); this.emit('ready-to-show'); }
    isDestroyed() { return this.destroyed; } isMinimized() { return false; } restore() {}
    show() { this.visible = true; } showInactive() { this.visible = true; } focus() {}
    setBounds(b: any) { this.bounds = { ...b }; } getBounds() { return { ...this.bounds }; }
    setResizable() {} setSkipTaskbar() {} setMinimumSize() {}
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

const APP_A = 'app_abcdefghijkl';
const APP_B = 'app_mnopqrstuvwx';

describe('personal app capsules', () => {
  let dir: string; let views: any[];
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, CAPSULE_FILE), 'utf8')).capsules as any[];
  const make = () => new CapsuleWindows({ dataDir: dir, preloadPath: 'p.js', entryFile: 'capsule.html', sandbox: true, log: () => undefined, sendState: (_w, v) => views.push(v) });
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-appcaps-')); fake.wins.length = 0; views = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('capsuleOpenApp is idempotent per app: the same app is one window, a second app is a second one', async () => {
    const c = make();
    const first = await c.openApp(APP_A, 'Family badminton');
    const again = await c.openApp(APP_A, 'Another title');
    expect(again).toBe(first);
    expect(fake.wins).toHaveLength(1);
    const second = await c.openApp(APP_B);
    expect(second).not.toBe(first);
    expect(fake.wins).toHaveLength(2);
    expect(c.view(first)).toMatchObject({ appId: APP_A, conversationId: null, title: 'Family badminton', mode: 'open' });
    expect(c.view(second)).toMatchObject({ appId: APP_B, title: 'App' });
    // A chat capsule's view carries no appId.
    const chat = await c.open('conv_1');
    expect(c.view(chat)).not.toHaveProperty('appId');
    expect(fake.wins[0].loaded[0].o).toEqual({ query: { capsule: first } });
  });
  it('it is persisted and comes back after a restart, still one window per app', async () => {
    const c = make();
    const id = await c.openApp(APP_A, 'Household expenses');
    expect(stored()).toEqual([expect.objectContaining({ id, conversationId: null, appId: APP_A, title: 'Household expenses', mode: 'open' })]);
    c.destroy();
    fake.wins.length = 0;
    const restarted = make();
    expect(restarted.view(id)).toMatchObject({ appId: APP_A });
    await restarted.restoreAll();
    expect(fake.wins).toHaveLength(1);
    expect(await restarted.openApp(APP_A)).toBe(id);
    expect(fake.wins).toHaveLength(1);
    expect(stored()).toHaveLength(1);
    // Closing forgets it; opening again makes a new capsule.
    restarted.close(id);
    expect(stored()).toEqual([]);
    expect(await restarted.openApp(APP_A)).not.toBe(id);
  });
  it('only a well-formed app id opens (and a refused id writes nothing)', async () => {
    const c = make();
    for (const bad of ['', '../x', 'app_ABCDEFGHIJKL', 'app_abc', 'conv_1', 7 as any, null as any]) await expect(c.openApp(bad)).rejects.toThrow();
    expect(fake.wins).toHaveLength(0);
    expect(stored.bind(null)).toThrow(); // nothing was written for a refused id
  });
  it('the store drops a bad app entry, a duplicate app and an app that also names a conversation', () => {
    const base = { conversationId: null, title: 'T', mode: 'open' };
    const parsed = parseCapsules({ capsules: [
      { ...base, id: 'aaaaaaaaaaaa', appId: APP_A },
      { ...base, id: 'bbbbbbbbbbbb', appId: APP_A }, // the same app again
      { ...base, id: 'cccccccccccc', appId: 'app_NOPE' },
      { ...base, id: 'dddddddddddd', appId: 12 },
      { ...base, id: 'eeeeeeeeeeee', conversationId: 'conv_1', appId: APP_B }, // an app capsule has no conversation
      { ...base, id: 'ffffffffffff' }, // a plain new chat
    ] });
    expect(parsed.capsules.map((x) => [x.id, x.appId ?? null])).toEqual([['aaaaaaaaaaaa', APP_A], ['ffffffffffff', null]]);
  });
});

describe('personal app page and host wiring (source assertions)', () => {
  const root = path.join(__dirname, '..');
  const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf8');

  it('PersonalApp draws a fixed catalog and never executes or injects anything', () => {
    for (const f of ['PersonalApp.tsx', 'appModel.ts']) {
      const src = read('renderer-v2', 'src', 'apps', f);
      expect(src, f).not.toMatch(/dangerouslySetInnerHTML/);
      expect(src, f).not.toMatch(/\beval\s*\(/);
      expect(src, f).not.toMatch(/new\s+Function\b/);
      expect(src, f).not.toMatch(/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write/);
      expect(src, f).not.toMatch(/\bFunction\s*\(|setTimeout\(\s*['"`]|setInterval\(\s*['"`]/);
      expect(src, f).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket/);
    }
    const spec = read('..', '..', 'core', 'shared', 'appSpec.ts');
    expect(spec).not.toMatch(/\beval\s*\(|new\s+Function\b|dangerouslySetInnerHTML/);
  });
  it('the capsule page shows the app instead of the chat when the view has an appId', () => {
    const src = read('renderer-v2', 'src', 'capsule', 'CapsuleApp.tsx');
    expect(src).toContain("import { PersonalApp } from '../apps/PersonalApp';");
    expect(src).toMatch(/view\.appId \? <PersonalApp appId=\{view\.appId\} \/> : \(\s*<Chat/);
  });
  it('the host handlers validate shapes, are admitted from every Pandesh page, and open the capsule idempotently', () => {
    const main = read('src', 'main.ts');
    const body = main.slice(main.indexOf('function registerIpc(): void {'));
    for (const ch of ['appsList', 'appGet', 'appUpdateRows', 'capsuleOpenApp']) expect(body).toContain(`DESKTOP_CHANNELS.${ch}, async`);
    expect(body).toContain('CAPSULE_APP_ID.test(appId)');
    expect(body).toContain('capsules.openApp(appId, app?.spec?.title)');
    // Not capsuleOnly: the main window and the panda open apps too; the sender check in front of every handler admits main, panda and capsules only.
    expect(body).not.toMatch(/DESKTOP_CHANNELS\.capsuleOpenApp, capsuleOnly/);
    const ipc = read('src', 'ipc.ts');
    for (const ch of ['capsuleOpenApp', 'appsList', 'appGet', 'appUpdateRows']) expect(ipc).toContain(`${ch}: 'desktop:${ch}'`);
    const preload = read('src', 'preload.ts');
    for (const ch of ['capsuleOpenApp', 'appsList', 'appGet', 'appUpdateRows']) expect(preload).toContain(`DESKTOP_CHANNELS.${ch}`);
  });
  it('the chat offers "Open app" for an app a completed tool call made', () => {
    const chat = read('renderer-v2', 'src', 'Chat.tsx');
    expect(chat).toContain("a.state === 'completed' && a.preview?.personalApp");
    expect(chat).toContain('api.capsuleOpenApp?.(a.appId)');
  });
});
