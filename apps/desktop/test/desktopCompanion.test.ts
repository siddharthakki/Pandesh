import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUBBLE_ROOM, PANDA_SIZE, PANDA_SCALES, PANEL_GAP, PANEL_SIZE, clampPin, companionLayout, defaultPin, pandaSizeScale, roamTarget, workAreaFor, type Rect } from '../src/host/companionLayout';
import { parseCompanionSettings, readCompanionSettings, writeCompanionSettings } from '../src/host/companionStore';
import { listAvatars, readAvatar } from '../src/host/avatarLibrary';
import { COMPANION_CLIPS, celebrateFor, chimeOnEnter, companionFps, companionMode, isDrag, pickFrom, QUICK_ACTIONS, quickActionsVisible, dragHintVisible, sizeScale, type CompanionSignals } from '../renderer-v2/src/avatar/companionModel';

/** The clips the companion's state machine names (v5/Pandesh-21-H35-companion.glb had exactly these on 2026-12-17; since 2026-12-18 it has all 97). */
const COMPANION_GLB = ['agree', 'cast_a_spell', 'cheer', 'fold_arms', 'greet_01', 'heart_pose', 'idle', 'look_around', 'scratch', 'standing_relax', 'turn', 'wait', 'walk', 'wave_goodbye_01'];
const SCREEN: Rect = { x: 0, y: 0, width: 1920, height: 1032 }; // 1080 minus a 48 px taskbar
const RIGHT: Rect = { x: 1920, y: 0, width: 1280, height: 984 };

describe('desktop panda: layout', () => {
  it('starts bottom right, just above the taskbar', () => {
    const pin = defaultPin(SCREEN);
    expect(pin.y + PANDA_SIZE.height).toBe(SCREEN.height);
    expect(pin.x + PANDA_SIZE.width).toBeLessThanOrEqual(SCREEN.width);
  });

  it('closed: the window is the panda box at the pin', () => {
    const l = companionLayout({ x: 300, y: 500 }, SCREEN, false);
    // The window is his box plus the headroom for his speech bubble, and he stands exactly where he was pinned.
    expect(l.window).toEqual({ x: 300, y: 500 - BUBBLE_ROOM, width: PANDA_SIZE.width, height: PANDA_SIZE.height + BUBBLE_ROOM });
    expect(l.window.y + l.panda.y).toBe(500);
    expect(l.headroom).toBe(BUBBLE_ROOM);
    expect(l.panel).toBeNull();
  });

  it('near the top the bubble has only the room that is on screen, and the closed window keeps one size', () => {
    const top = companionLayout({ x: 300, y: 30 }, SCREEN, false);
    expect(top.headroom).toBe(30);
    expect(companionLayout({ x: 300, y: 0 }, SCREEN, false).headroom).toBe(0);
    // A walk only moves the window, so its size may not depend on where he is.
    expect(top.window.height).toBe(companionLayout({ x: 300, y: 500 }, SCREEN, false).window.height);
    expect(top.window.y + top.panda.y).toBe(30);
    // Open, the room above him never pushes the window off the top.
    expect(companionLayout({ x: 300, y: 30 }, SCREEN, true).window.y).toBeGreaterThanOrEqual(SCREEN.y);
  });

  it('open: the panda does not move, the panel goes where there is room and stays on screen', () => {
    for (const pin of [defaultPin(SCREEN), { x: 0, y: 0 }, { x: 800, y: 600 }, { x: 0, y: SCREEN.height - PANDA_SIZE.height }]) {
      const l = companionLayout(pin, SCREEN, true);
      // The panda stays where it was pinned.
      expect({ x: l.window.x + l.panda.x, y: l.window.y + l.panda.y }).toEqual(pin);
      const p = l.panel!;
      const abs = { x: l.window.x + p.x, y: l.window.y + p.y };
      expect(abs.x).toBeGreaterThanOrEqual(SCREEN.x);
      expect(abs.y).toBeGreaterThanOrEqual(SCREEN.y);
      expect(abs.x + p.width).toBeLessThanOrEqual(SCREEN.width);
      expect(abs.y + p.height).toBeLessThanOrEqual(SCREEN.height);
      // Beside the panda, not on top of it.
      const overlaps = abs.x < pin.x + PANDA_SIZE.width && abs.x + p.width > pin.x;
      expect(overlaps).toBe(false);
    }
  });

  it('at the right edge the panel opens to the left; at the left edge, to the right', () => {
    expect(companionLayout(defaultPin(SCREEN), SCREEN, true).side).toBe('left');
    const l = companionLayout({ x: 10, y: 600 }, SCREEN, true);
    expect(l.side).toBe('right');
    expect(l.window.x + l.panel!.x).toBe(10 + PANDA_SIZE.width + PANEL_GAP);
  });

  it('a short screen shrinks the panel to fit', () => {
    const small: Rect = { x: 0, y: 0, width: 1280, height: 400 };
    const l = companionLayout({ x: 600, y: 160 }, small, true);
    expect(l.panel!.height).toBe(400);
    expect(PANEL_SIZE.height).toBeGreaterThan(400);
  });

  it('a saved pin from a monitor that is gone, or a drop half off screen, comes back fully on a display', () => {
    expect(clampPin({ x: 5000, y: 300 }, [SCREEN, RIGHT])).toEqual({ x: RIGHT.x + RIGHT.width - PANDA_SIZE.width, y: 300 });
    expect(clampPin({ x: -90, y: 2000 }, [SCREEN])).toEqual({ x: 0, y: SCREEN.height - PANDA_SIZE.height });
    expect(workAreaFor({ x: 2100, y: 100 }, [SCREEN, RIGHT])).toBe(RIGHT);
    // A pin already on screen is kept as is.
    expect(clampPin({ x: 700, y: 400 }, [SCREEN, RIGHT])).toEqual({ x: 700, y: 400 });
  });

  it('roaming walks a short way beside the pin, then back home, never off screen', () => {
    const pin = defaultPin(SCREEN);
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const t = roamTarget(pin, pin, SCREEN, () => r);
      expect(t.y).toBe(pin.y);
      expect(Math.abs(t.x - pin.x)).toBeLessThanOrEqual(220);
      expect(Math.abs(t.x - pin.x)).toBeGreaterThanOrEqual(100);
      expect(t.x + PANDA_SIZE.width).toBeLessThanOrEqual(SCREEN.width);
      expect(roamTarget(pin, t, SCREEN, () => r)).toEqual(pin);
    }
  });
});

describe('desktop panda: settings file', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-companion-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('keeps the pin and the switches across a restart', () => {
    writeCompanionSettings(dir, { pin: { x: 812.4, y: 600 } });
    writeCompanionSettings(dir, { roam: true });
    writeCompanionSettings(dir, { shown: false });
    expect(readCompanionSettings(dir)).toEqual({ pin: { x: 812, y: 600 }, roam: true, shown: false });
  });

  it('ignores anything malformed, field by field', () => {
    expect(parseCompanionSettings({ pin: { x: 'a', y: 2 }, roam: 'yes', shown: true })).toEqual({ shown: true });
    expect(parseCompanionSettings({ pin: { x: Infinity, y: 1 } })).toEqual({});
    expect(parseCompanionSettings(null)).toEqual({});
    fs.writeFileSync(path.join(dir, 'companion.json'), '{ not json');
    expect(readCompanionSettings(dir)).toEqual({});
  });

  it('writing the same settings again changes nothing (no drift over many writes)', () => {
    writeCompanionSettings(dir, { pin: { x: 10, y: 20 }, roam: false });
    const first = fs.readFileSync(path.join(dir, 'companion.json'), 'utf8');
    for (let i = 0; i < 200; i += 1) writeCompanionSettings(dir, { pin: { x: 10, y: 20 } });
    expect(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8')).toBe(first);
    expect(fs.readdirSync(dir)).toEqual(['companion.json']); // no temp files left behind
  });

  it('keeps the "needs you" chime across a restart, and off until the owner turns it on (roadmap R4)', () => {
    expect(readCompanionSettings(dir)).toEqual({}); // a fresh install: no chime key, i.e. off
    writeCompanionSettings(dir, { chime: true });
    expect(readCompanionSettings(dir)).toEqual({ chime: true });
    writeCompanionSettings(dir, { chime: false });
    expect(readCompanionSettings(dir)).toEqual({ chime: false });
    expect(parseCompanionSettings({ chime: 'yes', muted: true })).toEqual({ muted: true }); // non-boolean ignored
  });

  it('remembers the one-time drag-and-tap hint as dismissed (bonus)', () => {
    expect(readCompanionSettings(dir)).toEqual({}); // a fresh install: no hint key, the hint shows
    writeCompanionSettings(dir, { hintDismissed: true });
    expect(readCompanionSettings(dir)).toEqual({ hintDismissed: true });
    expect(parseCompanionSettings({ hintDismissed: 'yes' })).toEqual({}); // non-boolean ignored
    expect(parseCompanionSettings({ hintDismissed: false })).toEqual({ hintDismissed: false });
  });
});

describe('desktop panda: the "needs you" chime (roadmap R4)', () => {
  it('chimes only on the transition into waiting, and only when the owner turned it on', () => {
    expect(chimeOnEnter(null, 'waiting', { chime: true })).toBe(false); // a page that opens already waiting stays quiet
    expect(chimeOnEnter('working', 'waiting', { chime: true })).toBe(true);
    expect(chimeOnEnter('waiting', 'waiting', { chime: true })).toBe(false); // never re-chimes while it still waits
    expect(chimeOnEnter('waiting', 'idle', { chime: true })).toBe(false); // leaving is not a chime
    expect(chimeOnEnter('working', 'waiting', { chime: false })).toBe(false); // muted by default
    expect(chimeOnEnter('idle', 'thinking', { chime: true })).toBe(false); // other states do not chime
  });
});

describe('desktop panda: states from real signals', () => {
  const base: CompanionSignals = { voice: [], replyPlaying: false, running: false, awaitingApproval: false, runPhase: null, walking: false };
  const mode = (p: Partial<CompanionSignals>) => companionMode({ ...base, ...p });

  it('every state has its own clip in the companion model', () => {
    const want = { idle: 'idle', roaming: 'walk', listening: 'standing_relax', speaking: 'agree', thinking: 'scratch', working: 'cast_a_spell', waiting: 'wait', greeting: 'greet_01', goodbye: 'wave_goodbye_01', celebrating: 'cheer', turning: 'turn' } as const;
    for (const [state, clip] of Object.entries(want)) expect(pickFrom(COMPANION_CLIPS[state as keyof typeof want], COMPANION_GLB), state).toBe(clip);
  });

  it('listening only while a microphone is open; speaking while the reply plays', () => {
    expect(mode({})).toBe('idle');
    expect(mode({ voice: ['idle', 'listening'] })).toBe('listening');
    expect(mode({ replyPlaying: true })).toBe('speaking');
    expect(mode({ voice: ['speaking'] })).toBe('speaking');
    expect(mode({ voice: ['transcribing'] })).toBe('thinking');
  });

  it('working, waiting for approval and thinking are told apart by the run', () => {
    expect(mode({ running: true, runPhase: 'reasoning' })).toBe('thinking');
    expect(mode({ running: true, runPhase: null })).toBe('thinking');
    expect(mode({ running: true, runPhase: 'tool' })).toBe('working');
    expect(mode({ running: true, runPhase: 'verifying' })).toBe('working');
    expect(mode({ running: true, runPhase: 'approval' })).toBe('waiting');
    expect(mode({ awaitingApproval: true })).toBe('waiting');
    // The owner speaking always wins.
    expect(mode({ running: true, runPhase: 'tool', voice: ['listening'] })).toBe('listening');
    expect(mode({ walking: true })).toBe('roaming');
    expect(mode({ walking: true, running: true })).toBe('thinking');
  });

  it('cheers once per completed turn, never for the turn seen at start', () => {
    expect(celebrateFor(null, { attemptId: 'a', outcome: 'completed' })).toBe(false);
    expect(celebrateFor({ attemptId: 'a', outcome: null }, { attemptId: 'a', outcome: 'completed' })).toBe(true);
    expect(celebrateFor({ attemptId: 'a', outcome: 'completed' }, { attemptId: 'a', outcome: 'completed' })).toBe(false);
    expect(celebrateFor({ attemptId: 'a', outcome: 'completed' }, { attemptId: 'b', outcome: 'completed' })).toBe(true);
    expect(celebrateFor({ attemptId: 'a', outcome: null }, { attemptId: 'a', outcome: 'failed' })).toBe(false);
  });

  it('a press that barely moves is a click; more is a drag', () => {
    expect(isDrag(0)).toBe(false);
    expect(isDrag(4)).toBe(false);
    expect(isDrag(5)).toBe(true);
  });

  it('frame budget: none while hidden, full only while something moves', () => {
    expect(companionFps({ hidden: true, mode: 'roaming', cue: true, dragging: true })).toBe(0);
    expect(companionFps({ hidden: false, mode: 'idle', cue: false, dragging: false })).toBe(30);
    expect(companionFps({ hidden: false, mode: 'roaming', cue: false, dragging: false })).toBe(60);
    expect(companionFps({ hidden: false, mode: 'idle', cue: false, dragging: true })).toBe(60);
  });
});

describe('desktop panda: the companion model in the avatar folder', () => {
  let dir: string;
  const put = (rel: string, size = 8) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(size, 7)); };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-avatars-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('the companion asks for the companion file; the Stage keeps the all-clips model', async () => {
    put('v5/Pandesh-21-H35-rigged-allanims.glb', 30);
    put('v5/Pandesh-21-H35-companion.glb', 6);
    put('v5/Pandesh-21-H35-rigged-7anims.glb', 9);
    expect((await readAvatar('21', dir, 'companion'))?.byteLength).toBe(6);
    expect((await readAvatar('21', dir))?.byteLength).toBe(30);
    expect(await listAvatars(dir)).toEqual([{ id: '21', label: 'Panda #21', clipSet: 'allanims', bytes: 30 }]);
  });

  it('without a companion file the companion falls back to the panda\'s best model', async () => {
    put('v6/glb/Pandesh-22-rigged-core20.glb', 12);
    expect((await readAvatar('22', dir, 'companion'))?.byteLength).toBe(12);
  });
});

describe('desktop panda: size presets and tap voice (roadmap R8)', () => {
  it('maps size presets to scale factors, unset and unknown fall back to normal', () => {
    expect(pandaSizeScale(undefined)).toBe(1);
    expect(pandaSizeScale('small')).toBe(PANDA_SCALES.small);
    expect(pandaSizeScale('normal')).toBe(1);
    expect(pandaSizeScale('large')).toBe(PANDA_SCALES.large);
  });

  it('the closed window is exactly the scaled panda box', () => {
    const pin = { x: 300, y: 500 };
    expect(companionLayout(pin, SCREEN, false).window.width).toBe(PANDA_SIZE.width);
    expect(companionLayout(pin, SCREEN, false, 0.8).window.width).toBe(PANDA_SIZE.width * 0.8);
    expect(companionLayout(pin, SCREEN, false, 1.25).window.height).toBe(PANDA_SIZE.height * 1.25 + BUBBLE_ROOM);
  });

  it('clamps the pin against the scaled panda box, not the fixed one', () => {
    const p = clampPin({ x: 5000, y: 300 }, [SCREEN], 1.25);
    expect(p.x).toBe(SCREEN.width - PANDA_SIZE.width * 1.25);
    expect(clampPin({ x: 700, y: 400 }, [SCREEN], 0.8)).toEqual({ x: 700, y: 400 });
  });

  it('roams within the scaled box', () => {
    const pin = { x: 100, y: 700 };
    const t = roamTarget(pin, pin, SCREEN, () => 0.999, 220, 1.25);
    expect(t.x).toBeLessThanOrEqual(SCREEN.width - PANDA_SIZE.width * 1.25);
    expect(t.y).toBe(pin.y);
  });

  it('persists size and tapVoice, and ignores junk', () => {
    expect(parseCompanionSettings({ size: 'large', tapVoice: false })).toEqual({ size: 'large', tapVoice: false });
    expect(parseCompanionSettings({ size: 'huge', tapVoice: 'yes' })).toEqual({});
  });

  it('the renderer mirrors the presets and only shows chips while the panda is closed', () => {
    expect(sizeScale('large')).toBe(PANDA_SCALES.large);
    expect(sizeScale(undefined)).toBe(1);
    expect(quickActionsVisible(false)).toBe(true);
    expect(quickActionsVisible(true)).toBe(false);
    // Bonus: the one-time drag-and-tap hint.
    expect(dragHintVisible(true, false, false)).toBe(true); // settled, not dismissed, panel closed
    expect(dragHintVisible(true, true, false)).toBe(false); // dismissed for good
    expect(dragHintVisible(true, false, true)).toBe(false); // the chat panel replaces the hint
    expect(dragHintVisible(false, false, false)).toBe(false); // not settled yet
    expect(QUICK_ACTIONS.map((a) => a.id)).toEqual(['newChat', 'menu', 'openMain']);
  });
});
