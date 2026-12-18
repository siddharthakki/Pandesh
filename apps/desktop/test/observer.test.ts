import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AWAY_AFTER_S, MAX_SESSIONS, appTotals, emptyObserverState, isQuiet, keptTitle, observe, parseObserverState, type ObserverSample } from '../src/host/observerModel';
import { DesktopObserver } from '../src/host/observer';

const s = (at: number, app: string, title = 't', extra: Partial<ObserverSample> = {}): ObserverSample => ({ at, pid: 1, app, title, fullscreen: false, notifyState: 5, idleSeconds: 0, ...extra });

describe('Pandesh Sees: what the observer keeps', () => {
  it('turns samples into app sessions, dropping alt-tab blips', () => {
    let st = emptyObserverState();
    st = observe(st, s(0, 'code', 'a.ts'));
    st = observe(st, s(60_000, 'code', 'a.ts'));
    st = observe(st, s(61_000, 'explorer', 'Downloads')); // 1 s pass-through
    st = observe(st, s(62_000, 'chrome', 'Docs'));
    st = observe(st, s(122_000, 'chrome', 'Docs'));
    expect(st.sessions.map((x) => [x.app, x.end - x.start])).toEqual([['code', 61_000]]);
    expect(st.current).toMatchObject({ app: 'chrome', start: 62_000 });
    expect(appTotals(st, 0, 122_000)).toEqual([{ app: 'chrome', ms: 60_000 }, { app: 'code', ms: 61_000 }].sort((a, b) => b.ms - a.ms));
  });

  it('keeps no title for private browsing or password managers', () => {
    expect(keptTitle('msedge', 'Bank — InPrivate')).toBe('(private)');
    expect(keptTitle('chrome', 'Shopping - Incognito')).toBe('(private)');
    expect(keptTitle('KeePassXC', 'vault.kdbx')).toBe('(private)');
    expect(keptTitle('notepad', '  notes.txt  -  Notepad ')).toBe('notes.txt - Notepad');
  });

  it('notices error windows, quiet (fullscreen or do not disturb) and being away', () => {
    let st = emptyObserverState();
    st = observe(st, s(0, 'setup', 'Installation failed'));
    st = observe(st, s(10_000, 'vlc', 'movie', { fullscreen: true }));
    st = observe(st, s(20_000, 'vlc', 'movie', { fullscreen: false }));
    st = observe(st, s(30_000, 'teams', 'call', { notifyState: 4 }));
    st = observe(st, s(400_000, 'teams', 'call', { notifyState: 4, idleSeconds: AWAY_AFTER_S + 10 }));
    expect(st.events.map((e) => e.kind)).toEqual(['error_seen', 'quiet_started', 'quiet_ended', 'quiet_started', 'away']);
    expect(st.current).toBeNull(); // away closes the session at the moment input stopped
    expect(isQuiet({ fullscreen: false, notifyState: 6 })).toBe(true);
    expect(isQuiet({ fullscreen: false, notifyState: 5 })).toBe(false);
  });

  it('paused sees nothing; a long day stays within its caps; a malformed file starts empty', () => {
    const paused = { ...emptyObserverState(), paused: true };
    expect(observe(paused, s(0, 'code'))).toBe(paused);
    let st = emptyObserverState();
    for (let i = 0; i < MAX_SESSIONS + 50; i += 1) st = observe(st, s(i * 10_000, i % 2 ? 'a' : 'b'));
    expect(st.sessions.length).toBe(MAX_SESSIONS);
    expect(parseObserverState({ sessions: [{ app: 1 }], events: 'x', paused: 'yes' })).toEqual(emptyObserverState());
  });
});

describe('Pandesh Sees: the host observer', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-observer-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  function fakeLoop() {
    const p = new EventEmitter() as EventEmitter & { stdout: EventEmitter & { setEncoding: () => void }; kill: () => boolean; killed: boolean };
    p.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
    p.killed = false; p.kill = () => { p.killed = true; return true; };
    return p;
  }

  it('records the loop\'s samples (never Pandesh itself), pauses (loop stopped), wipes and proves it, and survives a restart', () => {
    let t = 1_000_000; let spawned = 0; let loop = fakeLoop();
    const make = () => new DesktopObserver({ dataDir: dir, log: () => undefined, idleSeconds: () => 0, ownApps: ['Pandesh'], now: () => t, spawnLoop: () => { spawned += 1; loop = fakeLoop(); return loop as never; } });
    const o = make();
    o.start();
    const line = (app: string, title: string) => loop.stdout.emit('data', `${JSON.stringify({ pid: 7, app, title, fullscreen: false, notifyState: 5 })}\n`);
    line('code', 'main.ts'); t += 60_000; line('code', 'main.ts'); t += 1000; line('Pandesh', 'Chat'); t += 30_000; line('chrome', 'News');
    t += 5000; line('chrome', 'News');
    const v = o.view();
    expect(v.on).toBe(true);
    expect(v.now).toMatchObject({ app: 'chrome', title: 'News' });
    expect(v.today.map((x) => x.app)).toEqual(['code', 'chrome']);
    expect(JSON.stringify(v)).not.toContain('Pandesh');

    const paused = o.call('pause', { paused: true }) as { paused: boolean; on: boolean };
    expect(paused).toMatchObject({ paused: true, on: false });
    expect(loop.killed).toBe(true);
    o.dispose();
    const again = make(); again.start();
    expect(spawned).toBe(1); // still paused after a restart: no loop
    expect(again.view().kept.sessions).toBeGreaterThan(0);
    again.call('pause', { paused: false });
    expect(spawned).toBe(2);
    const w = again.call('wipe', {}) as { wiped: boolean; kept: { sessions: number; events: number } };
    expect(w.wiped).toBe(true);
    expect(w.kept).toMatchObject({ sessions: 0, events: 0 });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'observations.json'), 'utf8'))).toMatchObject({ sessions: [], events: [] });
    again.dispose();
    expect(fs.readdirSync(dir)).toEqual(['observations.json']);
  });
});
