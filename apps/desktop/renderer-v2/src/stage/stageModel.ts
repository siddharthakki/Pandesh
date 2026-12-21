/**
 * Build 264 Stage: pure logic shared by the overlay, the 3D engine and the tests.
 *  - reduceStage: events in, state out (`level` is not state; it goes straight to the engine).
 *  - layoutGraph: a deterministic galaxy layout (same graph, same picture), clusters by kind.
 *  - createStageController: the object Pandesh talks to (dispatch events, subscribe to state, attach an engine).
 */
import { STAGE_NODE_KINDS, type StageEvent, type StageGraph, type StageNodeKind, type StageState } from './stageTypes';

/** At most this many cards on screen; a decision card is never dropped to make room. */
export const MAX_CARDS = 4;
/** Finished tasks stay this many on screen. */
export const MAX_DONE_TASKS = 2;

export function initialStageState(): StageState {
  return { awake: false, mood: 'idle', mode: 'talk', heard: '', said: '', cards: [], tasks: [], hands: null, model: '', lastRead: [] };
}

export function reduceStage(s: StageState, e: StageEvent): StageState {
  switch (e.type) {
    case 'wake': return { ...s, awake: true, mood: s.mood === 'idle' ? 'listening' : s.mood };
    case 'sleep': return { ...initialStageState(), mode: s.mode, model: s.model, tasks: s.tasks.filter((t) => t.state === 'running') };
    case 'mood': return { ...s, mood: e.mood, awake: s.awake || e.mood !== 'idle' };
    case 'mode': return { ...s, mode: e.mode };
    case 'heard': return { ...s, heard: e.text, awake: true };
    case 'say': return { ...s, said: e.text };
    case 'level': return s;
    case 'read': return { ...s, lastRead: [...new Set(e.nodeIds)] };
    case 'card': {
      const others = s.cards.filter((c) => c.id !== e.card.id);
      let cards = [...others, e.card];
      while (cards.length > MAX_CARDS) {
        const drop = cards.findIndex((c) => c.kind !== 'decision');
        if (drop < 0) break;
        cards = cards.filter((_, i) => i !== drop);
      }
      return { ...s, cards };
    }
    case 'uncard': return { ...s, cards: s.cards.filter((c) => c.id !== e.id) };
    case 'task': {
      const tasks = [...s.tasks.filter((t) => t.id !== e.task.id), e.task];
      const running = tasks.filter((t) => t.state === 'running');
      const ended = tasks.filter((t) => t.state !== 'running').slice(-MAX_DONE_TASKS);
      return { ...s, tasks: [...running, ...ended], mood: running.length && s.mood === 'idle' ? 'working' : s.mood };
    }
    case 'untask': return { ...s, tasks: s.tasks.filter((t) => t.id !== e.id) };
    case 'hands': return { ...s, hands: e.target };
    case 'model': return { ...s, model: e.label };
  }
}

// ---------------------------------------------------------------- layout

/** FNV-1a: a stable number per id, so a node keeps its place across reloads. */
export function hashId(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function unit(h: number, salt: number): number {
  const x = Math.sin(h * 0.0001 + salt * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

export const KIND_COLORS: Record<StageNodeKind, string> = {
  person: '#ff6fa8', mail: '#4ea8ff', file: '#ffb347', task: '#dfe8ff', note: '#9d8cff', skill: '#5ff0ff', event: '#ffd86b', folder: '#7dffb0', app: '#c7a6ff',
};

export interface LaidOutNode { id: string; kind: StageNodeKind; x: number; y: number; z: number; size: number; color: string }

/**
 * A spiral galaxy: each kind is an arm cluster around the centre, nodes spread around it with a seeded jitter; heavier
 * nodes sit nearer their cluster's heart. Units are scene units (the engine's camera looks at a ~12-unit disc).
 */
export function layoutGraph(g: StageGraph): LaidOutNode[] {
  const k = STAGE_NODE_KINDS.length;
  return g.nodes.map((n) => {
    const h = hashId(n.id);
    const ki = Math.max(0, STAGE_NODE_KINDS.indexOf(n.kind));
    const arm = (ki / k) * Math.PI * 2;
    const w = Math.min(1, Math.max(0, n.weight ?? 0.3));
    const r = 2.2 + unit(h, 1) * 3.6 * (1 - w * 0.5);
    const a = arm + r * 0.32 + (unit(h, 2) - 0.5) * 0.9;
    return {
      id: n.id,
      kind: n.kind,
      x: Math.cos(a) * r,
      y: (unit(h, 3) - 0.5) * 1.6 * (1 - w * 0.4),
      z: Math.sin(a) * r,
      size: 0.6 + w * 1.6 + unit(h, 4) * 0.4,
      color: KIND_COLORS[n.kind] ?? '#ffffff',
    };
  });
}

// ---------------------------------------------------------------- screen layout

/** Wide windows put the orb in a right-hand column; narrower ones in a band at the top. */
export const WIDE_ASPECT = 1.15;
const TOP_BAR = 64;
/** Under 760 px the top bar wraps onto two rows (name + menu, then controls); see stageStyles.ts. */
const TWO_ROW_BELOW = 760;
const topBar = (width: number) => (width < TWO_ROW_BELOW ? 104 : TOP_BAR);

/**
 * Where the orb sits and how big it is, in CSS pixels. The radius includes its rings, and is bounded by its zone, so
 * the orb never overlaps the top bar, the cards column (left 38 % on wide screens) or the captions.
 */
export function stageLayout(width: number, height: number): { x: number; y: number; r: number; wide: boolean } {
  const wide = width / Math.max(1, height) >= WIDE_ASPECT;
  if (wide) {
    // Column from 40 % to 100 % of the width, between the top bar and the captions (bottom 130 px).
    const zoneW = width * 0.6; const zoneTop = topBar(width); const zoneBottom = height - 130;
    const r = Math.max(40, Math.min(zoneW * 0.42, (zoneBottom - zoneTop) / 2 - 8, 300));
    return { x: width * 0.4 + zoneW * 0.55, y: zoneTop + (zoneBottom - zoneTop) * 0.45, r, wide };
  }
  // Band at the top: at most 30 % of the height, never wider than the window.
  const r = Math.max(40, Math.min(width / 2 - 16, height * 0.15, 260));
  // 40 px under the bar is kept for the "Pandesh is driving …" pill.
  return { x: width / 2, y: topBar(width) + 40 + r, r, wide };
}

// ---------------------------------------------------------------- controller

/** What the overlay needs from the 3D engine (stage/engine implements it with three.js). */
export interface StageEngineApi {
  setGraph(g: StageGraph): void;
  setMood(m: StageState['mood']): void;
  setLevel(v: number): void;
  read(ids: string[]): void;
  setTaskCount(n: number): void;
  setHands(on: boolean): void;
  ignite(): void;
  sleep(): void;
  /** CSS pixels relative to the canvas, or null when the node is unknown or behind the camera. */
  nodeScreen(id: string): { x: number; y: number } | null;
  /** The orb's centre and outer radius in CSS pixels, and whether the wide (side column) layout is used. */
  orbScreen(): { x: number; y: number; r: number; wide: boolean };
  resize(): void;
  dispose(): void;
  // Exploring the brain (owner input; none of it changes what is lit by real reads).
  /** Multiply the zoom (wheel / pinch / keys); clamped. */
  zoomBy(factor: number): void;
  getZoom(): number;
  /** Turn the brain by a drag of dx, dy CSS pixels. */
  orbit(dx: number, dy: number): void;
  /** Keep the brain still for a few seconds (the pointer is on it). */
  hold(): void;
  /** Back to the overview: zoom 1, nothing picked. */
  resetView(): void;
  /** Ring a star and glide to it (null: let go). */
  select(id: string | null): void;
  /** R10: soft ring on the star under the pointer (null: nothing hovered). Does not pick or zoom. */
  hover(id: string | null): void;
  /** The star under a screen point (CSS px), or null. */
  pick(x: number, y: number): string | null;
  /** The biggest stars on screen right now (for name labels when zoomed in), largest first. */
  labelled(limit: number): Array<{ id: string; x: number; y: number; size: number }>;
}

export interface StageController {
  dispatch(e: StageEvent): void;
  getState(): StageState;
  subscribe(fn: (s: StageState) => void): () => void;
  attach(engine: StageEngineApi | null): void;
  readonly engine: StageEngineApi | null;
}

/** The object Pandesh drives. Events update the state (and its subscribers) and are forwarded to the engine. */
export function createStageController(initial: StageState = initialStageState()): StageController {
  let state = initial;
  let engine: StageEngineApi | null = null;
  const subs = new Set<(s: StageState) => void>();
  const toEngine = (e: StageEvent) => {
    if (!engine) return;
    switch (e.type) {
      case 'wake': engine.ignite(); engine.setMood(state.mood); break;
      case 'sleep': engine.sleep(); engine.setMood('idle'); break;
      case 'mood': engine.setMood(e.mood); break;
      case 'level': engine.setLevel(e.value); break;
      case 'read': engine.read(e.nodeIds); break;
      case 'task': case 'untask': engine.setTaskCount(state.tasks.filter((t) => t.state === 'running').length); break;
      case 'hands': engine.setHands(e.target !== null); break;
      default: break;
    }
  };
  return {
    dispatch(e) {
      const next = reduceStage(state, e);
      const changed = next !== state;
      state = next;
      toEngine(e);
      if (changed) for (const fn of subs) fn(state);
    },
    getState: () => state,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    attach(e) {
      engine = e;
      if (!e) return;
      e.setMood(state.mood);
      e.setTaskCount(state.tasks.filter((t) => t.state === 'running').length);
      e.setHands(state.hands !== null);
      if (state.awake) e.ignite();
    },
    get engine() { return engine; },
  };
}

/**
 * Build 276: what the captions show of a long answer: its first sentence or two, never its tail. The owner saw the end of a folder
 * listing ("… AISignalCheck (72.05 GB) ├── …") filling the bottom of the screen in large type; the whole answer is on its card.
 */
export function captionOf(text: string, max = 180): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  let out = '';
  for (const s of t.split(/(?<=[.!?])\s+/)) {
    if ((out + ' ' + s).trim().length > max) break;
    out = (out + ' ' + s).trim();
  }
  if (!out) { const cut = t.slice(0, max); out = cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)); }
  return `${out} …`;
}
