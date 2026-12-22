import { BUBBLE_ROOM } from '../src/host/companionLayout';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAP_CONTEXT_LINES, TAP_LINES, NOTICE_TAP_WINDOW_MS, reduceVoice, tapLine, type VoiceReports } from '../renderer-v2/src/avatar/companionModel';
import { parseCompanionSettings } from '../src/host/companionStore';

// A stand-in for Electron: one fake window that records what the host did to it.
const fake = vi.hoisted(() => {
  const wins: any[] = [];
  class FakeWindow {
    bounds: any; visible = false; focusable: boolean; focused = false; destroyed = false; topmost = false; ignore = false;
    handlers: Record<string, Array<() => void>> = {};
    webContents = { setWindowOpenHandler: () => undefined, on: () => undefined, send: () => undefined };
    constructor(opts: any) { this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }; this.focusable = opts.focusable !== false; wins.push(this); }
    setAlwaysOnTop(on: boolean) { this.topmost = on; } moveTop() {}
    setIgnoreMouseEvents(v: boolean) { this.ignore = v; }
    on(ev: string, fn: () => void) { (this.handlers[ev] ??= []).push(fn); }
    once(ev: string, fn: () => void) { this.on(ev, fn); }
    async loadFile() { for (const fn of this.handlers['ready-to-show'] ?? []) fn(); }
    isDestroyed() { return this.destroyed; } isVisible() { return this.visible; }
    showInactive() { this.visible = true; } hide() { this.visible = false; }
    setFocusable(v: boolean) { this.focusable = v; } focus() { this.focused = true; } blur() { this.focused = false; }
    setBounds(b: any) { this.bounds = { ...b }; } setPosition(x: number, y: number) { this.bounds = { ...this.bounds, x, y }; }
    destroy() { this.destroyed = true; } removeAllListeners() {}
  }
  const area = { x: 0, y: 0, width: 1920, height: 1032 };
  return { wins, FakeWindow, area };
});
vi.mock('electron', () => ({
  BrowserWindow: fake.FakeWindow,
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  screen: { getAllDisplays: () => [{ workArea: fake.area }], getPrimaryDisplay: () => ({ workArea: fake.area }) },
}));

const { DesktopCompanion } = await import('../src/host/companionWindow');

describe('desktop panda: window lifecycle (Room #388)', () => {
  let dir: string;
  let views: any[];
  let gone: number;
  const make = () => new DesktopCompanion({ dataDir: dir, preloadPath: 'p.js', entryFile: 'c.html', sandbox: true, log: () => undefined, hasModel: async () => true, openMain: () => undefined, send: (v) => views.push(v), onPageGone: () => { gone += 1; } });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-lifecycle-'));
    fs.writeFileSync(path.join(dir, 'companion.json'), JSON.stringify({ roam: true, life: false }));
    fake.wins.length = 0; views = []; gone = 0;
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0); // roaming waits exactly 20 s; the walk goes the minimum way
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('busy stops a walk under way where it is, and no new walk starts until it is idle again', async () => {
    const c = make(); await c.start();
    vi.advanceTimersByTime(20_300); // a roaming walk has started (it lasts over a second)
    expect(c.view().walking).toBe(true);
    c.setBusy(true);
    expect(c.view().walking).toBe(false);
    const x = fake.wins[0].bounds.x;
    vi.advanceTimersByTime(120_000);
    expect(c.view().walking).toBe(false);
    expect(fake.wins[0].bounds.x).toBe(x); // did not move while busy
    c.setBusy(false);
    vi.advanceTimersByTime(20_100); // the walk home is short (about 30 px), so look early
    expect(c.view().walking).toBe(true); // roaming resumes (walking home first)
  });

  it('hide closes the panel, gives focus back, shrinks the window and tells the page; show re-arms roaming', async () => {
    const c = make(); await c.start();
    const w = fake.wins[0];
    c.setPanel(true);
    expect(w.focusable).toBe(true); expect(w.focused).toBe(true); expect(w.bounds.width).toBeGreaterThan(180);
    c.hide(true);
    expect(c.view().open).toBe(false);
    expect(w.focusable).toBe(false); expect(w.focused).toBe(false); expect(w.visible).toBe(false);
    expect(w.bounds).toMatchObject({ width: 180, height: 240 + BUBBLE_ROOM });
    expect(views.at(-1)).toMatchObject({ open: false, shown: false });
    vi.advanceTimersByTime(120_000);
    expect(c.view().walking).toBe(false); // no roaming while hidden
    await c.show(true);
    expect(w.visible).toBe(true); expect(w.topmost).toBe(true);
    vi.advanceTimersByTime(20_300);
    expect(c.view().walking).toBe(true); // roaming re-armed
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8')).shown).toBe(true);
  });

  it('life on the whole desktop: goes somewhere, does an activity, keeps going; busy, a drag and the panel stop it', async () => {
    fs.writeFileSync(path.join(dir, 'companion.json'), JSON.stringify({}));
    vi.mocked(Math.random).mockRestore();
    let seed = 5; vi.spyOn(Math, 'random').mockImplementation(() => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; });
    const c = make(); await c.start();
    expect(c.view().life).toBe(true); // unset: on
    const acts = new Set<string>(); const spots = new Set<string>();
    for (let t = 0; t < 30 * 60_000; t += 500) {
      vi.advanceTimersByTime(500);
      c.setBusy(false); // the page repeats "not busy" whenever his state changes; that must not reset his plan
      const v = c.view();
      if (v.act) acts.add(v.act.clip);
      const b = fake.wins[0].bounds; spots.add(`${Math.round(b.x / 200)},${Math.round(b.y / 200)}`);
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y + BUBBLE_ROOM).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(1920); expect(b.y + b.height).toBeLessThanOrEqual(1032);
    }
    expect(acts.size).toBeGreaterThan(40); // half an hour: dozens of different activities
    expect(spots.size).toBeGreaterThan(20); // all over the screen, not a strip by the taskbar
    c.setBusy(true);
    expect(c.view().walking).toBe(false); expect(c.view().act).toBeUndefined();
    const at = { ...fake.wins[0].bounds };
    vi.advanceTimersByTime(120_000);
    expect(fake.wins[0].bounds).toEqual(at); // still while busy
    c.setBusy(false);
    vi.advanceTimersByTime(9_000);
    expect(c.view().walking || Boolean(c.view().act)).toBe(true); // life resumes
    c.dragBy(5, 5);
    expect(c.view().walking).toBe(false); expect(c.view().act).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    expect(c.view().walking).toBe(false); // nothing starts while he is held
    c.drop();
    c.setPanel(true);
    vi.advanceTimersByTime(60_000);
    expect(c.view().walking).toBe(false); expect(c.view().act).toBeUndefined();
    c.setLife(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8')).life).toBe(false);
  });

  it('mute is remembered and reaches the page', async () => {
    const c = make(); await c.start();
    c.setMuted(true);
    expect(views.at(-1).muted).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8')).muted).toBe(true);
    expect(parseCompanionSettings({ muted: 'yes' })).toEqual({});
  });
});

describe('desktop panda: voice reports and tap reactions', () => {
  it('a voice that goes idle or whose window goes away leaves nothing behind', () => {
    let r: VoiceReports = {};
    r = reduceVoice(r, { kind: 'renderer_voice', window: 'main', source: 'a1', state: 'listening' });
    r = reduceVoice(r, { kind: 'renderer_voice', window: 'companion', source: 'b2', state: 'speaking' });
    expect(Object.values(r).sort()).toEqual(['listening', 'speaking']);
    r = reduceVoice(r, { kind: 'renderer_voice', window: 'main', source: 'a1', state: 'idle' });
    expect(r).toEqual({ 'companion:b2': 'speaking' });
    r = reduceVoice(r, { kind: 'renderer_voice', window: 'main', source: 'c3', state: 'listening' });
    r = reduceVoice(r, { kind: 'renderer_voice_gone', window: 'main' });
    expect(r).toEqual({ 'companion:b2': 'speaking' }); // the main page reloaded: its stale "listening" is gone
    const same = reduceVoice(r, { kind: 'renderer_voice', window: 'companion', source: 'b2', state: 'speaking' });
    expect(same).toBe(r); // nothing changed, no new object (no re-render storm)
    expect(reduceVoice(r, { kind: 'other' })).toBe(r);
  });

  it('tap lines vary, never repeat back to back, fit what Pandesh is doing, and stay quiet over a mic or a reply', () => {
    let last: string | null = null;
    for (let i = 0; i < 200; i += 1) {
      const line = tapLine('idle', last);
      expect(line).not.toBe(last);
      expect(TAP_LINES.idle).toContain(line);
      last = line;
    }
    expect(TAP_LINES.busy).toContain(tapLine('working', null));
    expect(TAP_LINES.busy).toContain(tapLine('thinking', null));
    expect(TAP_LINES.waiting).toContain(tapLine('waiting', null));
    expect(tapLine('listening', null)).toBeNull();
    expect(tapLine('speaking', null)).toBeNull();
  });

  it('tapLine reacts to a fresh host notice (R11), then falls back to the mode lines', () => {
    const fresh = { notice: 'Select some files or text first', noticeAt: 1_000, now: 2_000 };
    const line = tapLine('idle', null, () => 0, fresh);
    expect(TAP_CONTEXT_LINES).toContain(line);
    // no repeat back to back even inside the context window
    const again = tapLine('idle', line, () => 0.5, { ...fresh, now: 3_000 });
    expect(TAP_CONTEXT_LINES).toContain(again);
    expect(again).not.toBe(line);
    // outside the window the tap is an ordinary mode line again
    const stale = tapLine('idle', null, () => 0, { notice: 'x', noticeAt: 0, now: NOTICE_TAP_WINDOW_MS });
    expect(TAP_LINES.idle).toContain(stale);
    // no context at all: unchanged behaviour
    expect(TAP_LINES.idle).toContain(tapLine('idle', null, () => 0));
    // within the window the most recent host event shapes the tap, even while waiting
    expect(TAP_CONTEXT_LINES).toContain(tapLine('waiting', null, () => 0, fresh));
    // never over a mic or mid-reply, context or not
    expect(tapLine('listening', null, () => 0, fresh)).toBeNull();
    expect(tapLine('speaking', null, () => 0, fresh)).toBeNull();
  });
});
