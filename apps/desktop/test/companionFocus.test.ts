import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCompanionSettings, readCompanionSettings, writeCompanionSettings } from '../src/host/companionStore';
import { IDLE_FOCUS_STATE, createFocusMonitor, focusReason, type FocusProbeResult, type FocusState } from '../src/host/companionFocus';

/** A focus sample the tests can build without spelling every field. */
const state = (over: Partial<FocusState> = {}): FocusState => ({ ...IDLE_FOCUS_STATE, ...over });

describe('focus/DND: the pure decision (R12)', () => {
  it('DND off never suppresses, whatever the owner is doing', () => {
    expect(focusReason({ focusDnd: false }, state({ idle: true, fullscreen: true }))).toBeNull();
    expect(focusReason({}, state({ idle: true }))).toBeNull();
  });

  it('idle only counts with a positive threshold', () => {
    expect(focusReason({ focusDnd: true }, state({ idle: true }))).toBeNull(); // minutes unset
    expect(focusReason({ focusDnd: true, focusIdleMinutes: 0 }, state({ idle: true }))).toBeNull();
    expect(focusReason({ focusDnd: true, focusIdleMinutes: 5 }, state({ idle: true }))).toBe('idle');
  });

  it('fullscreen only counts when enabled', () => {
    expect(focusReason({ focusDnd: true }, state({ fullscreen: true }))).toBeNull();
    expect(focusReason({ focusDnd: true, focusFullscreen: true }, state({ fullscreen: true }))).toBe('fullscreen');
  });

  it('idle wins when both apply — being away is the stronger signal', () => {
    expect(focusReason({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: true }, state({ idle: true, fullscreen: true }))).toBe('idle');
  });
});

describe('focus/DND: the monitor (R12)', () => {
  const probeResult = (over: Partial<FocusProbeResult> = {}): FocusProbeResult => ({ foregroundApp: 'Code', fullscreen: true, ...over });

  it('reports the reason on every change and nothing when nothing changes', async () => {
    const seen: string[] = [];
    let idleSeconds = 0;
    let dnd = false;
    const monitor = createFocusMonitor({
      settings: () => ({ focusDnd: dnd, focusIdleMinutes: 5, focusFullscreen: true }),
      idleSeconds: () => idleSeconds,
      probe: async () => probeResult(),
      onState: (_s, reason) => { seen.push(reason ?? 'none'); },
    });
    await monitor.tick(); // DND off, nothing suppressed: the first sample matches the default state, so no report
    expect(seen).toEqual([]);
    dnd = true;
    await monitor.tick(); // still not idle, but the foreground app is fullscreen
    expect(seen).toEqual(['fullscreen']);
    idleSeconds = 5 * 60; // past the threshold
    await monitor.tick();
    expect(seen).toEqual(['fullscreen', 'idle']);
    await monitor.tick(); // same state: no duplicate report
    expect(seen).toEqual(['fullscreen', 'idle']);
    expect(monitor.reason()).toBe('idle');
    expect(monitor.state().idle).toBe(true);
  });

  it('never runs the fullscreen probe while it cannot matter (DND off, or fullscreen detection off)', async () => {
    let probes = 0;
    const base = { idleSeconds: () => 0, probe: async () => { probes += 1; return probeResult(); }, onState: () => {} };
    await createFocusMonitor({ ...base, settings: () => ({ focusDnd: false, focusFullscreen: true }) }).tick();
    await createFocusMonitor({ ...base, settings: () => ({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: false }) }).tick();
    expect(probes).toBe(0);
    await createFocusMonitor({ ...base, settings: () => ({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: true }) }).tick();
    expect(probes).toBe(1);
  });

  it('a failing probe fails open: the owner is never silently silenced by a broken detector', async () => {
    const seen: (string | null)[] = [];
    let broken = false;
    const monitor = createFocusMonitor({
      settings: () => ({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: true }),
      idleSeconds: () => 0,
      probe: async () => (broken ? null : probeResult()), // PowerShell dies, times out, or returns garbage
      onState: (_s, reason) => { seen.push(reason); },
    });
    await monitor.tick(); // working probe: the owner heads-down in a fullscreen app
    expect(seen).toEqual(['fullscreen']);
    broken = true;
    await monitor.tick(); // detector dies: fail open — suppression lifts, the panda is never silenced by a broken probe
    expect(seen).toEqual(['fullscreen', null]);
    expect(monitor.reason()).toBeNull();
  });

  it('start/stop drive ticks on the interval and stop silently', async () => {
    let probes = 0;
    const monitor = createFocusMonitor({
      settings: () => ({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: true }),
      idleSeconds: () => 0,
      probe: async () => { probes += 1; return probeResult({ fullscreen: false }); },
      intervalMs: 5,
      onState: () => {},
    });
    monitor.start();
    await new Promise((r) => setTimeout(r, 30));
    monitor.stop();
    const after = probes;
    expect(after).toBeGreaterThanOrEqual(1); // start() samples immediately, then on the interval
    await new Promise((r) => setTimeout(r, 30));
    expect(probes).toBe(after); // stopped: no more sampling
  });
});

describe('focus/DND: persistence through companion.json (R12)', () => {
  let dir: string;
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ''; });

  const tmpDir = (): string => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-focus-')); return dir; };

  it('keeps the focus fields and clamps the idle threshold', () => {
    const parsed = parseCompanionSettings({
      focusDnd: true, focusIdleMinutes: 15.6, focusFullscreen: true, tapVoice: false,
    });
    expect(parsed.focusDnd).toBe(true);
    expect(parsed.focusIdleMinutes).toBe(16); // rounded
    expect(parsed.tapVoice).toBe(false);
    expect(parsed.focusFullscreen).toBe(true);
  });

  it('ignores malformed focus values field by field', () => {
    const parsed = parseCompanionSettings({ focusDnd: 'yes', focusIdleMinutes: 'soon', focusFullscreen: 1 });
    expect(parsed.focusDnd).toBeUndefined();
    expect(parsed.focusIdleMinutes).toBeUndefined();
    expect(parsed.focusFullscreen).toBeUndefined();
  });

  it('clamps nonsense thresholds into 0..240', () => {
    expect(parseCompanionSettings({ focusIdleMinutes: -5 }).focusIdleMinutes).toBe(0);
    expect(parseCompanionSettings({ focusIdleMinutes: 99999 }).focusIdleMinutes).toBe(240);
  });

  it('round-trips through a real directory', () => {
    const d = tmpDir();
    expect(readCompanionSettings(d)).toEqual({}); // missing file: the defaults, i.e. nothing set
    writeCompanionSettings(d, { focusDnd: true, focusIdleMinutes: 5 });
    writeCompanionSettings(d, { focusFullscreen: true });
    expect(readCompanionSettings(d)).toEqual({ focusDnd: true, focusIdleMinutes: 5, focusFullscreen: true });
  });
});