/**
 * The desktop panda's behaviour, without three.js or Electron (tested in apps/desktop/test/desktopCompanion.test.ts).
 *
 * Every state comes from a real signal: a window's microphone is open, the reply is playing, Core waits for an approval,
 * a run is in a tool or model phase, the host is walking the window. Clip names are the companion GLB's
 * (v5/Pandesh-21-H35-companion.glb: idle, walk, turn, standing_relax, agree, scratch, fold_arms, cast_a_spell, wait,
 * look_around, cheer, greet_01, wave_goodbye_01, heart_pose).
 */
import type { RunPhase } from '../runModel';

export type CompanionMode = 'idle' | 'roaming' | 'listening' | 'speaking' | 'thinking' | 'working' | 'waiting';
export type CompanionCue = 'greeting' | 'goodbye' | 'celebrating' | 'turning' | 'wand';
/** What the host tells the panda about the Magic Wand: the press began, the capsule opened (cast), or it did not work. */
export type WandCueName = 'wand_start' | 'wand' | 'wand_fail';

/** Clip names in preference order; the first the model has wins, `idle` is the last resort. */
export const COMPANION_CLIPS: Record<CompanionMode | CompanionCue, readonly string[]> = {
  idle: ['idle', 'standing_relax'],
  roaming: ['walk'],
  listening: ['standing_relax', 'idle'],
  speaking: ['agree', 'standing_relax'],
  thinking: ['scratch', 'fold_arms', 'look_around'],
  working: ['cast_a_spell', 'fold_arms'],
  waiting: ['wait', 'look_around'],
  greeting: ['greet_01', 'wave_goodbye_01'],
  goodbye: ['wave_goodbye_01', 'greet_01'],
  celebrating: ['cheer', 'heart_pose'],
  turning: ['turn'],
  /** The Magic Wand's swoosh: he casts the spell once. */
  wand: ['cast_a_spell', 'fold_arms'],
};

/** The wand clips' own durations (s), read from the exported model; the host's LIFE_CLIP_SECONDS holds the same (tested equal). */
export const WAND_CLIP_SECONDS: Readonly<Record<string, number>> = { wand_raise: 1.08, wand_hold: 2.4, wand_cast: 1.5, wand_return: 1.3, wand_fail: 2.2 };
/** The raised wand waits for the capture this long at most; then he goes back to what he was doing. */
export const WAND_HOLD_MAX_MS = 20_000;
/** Clips the wand model adds; a model without them still works through the fallbacks below. */
const WAND_FALLBACK_FAIL = ['frustrated_01', 'wait', 'look_around'] as const;
/** Never played for a failure, cancel or an empty capture: the clips that read as success. */
export const SUCCESS_CLIPS: ReadonlySet<string> = new Set(['cheer', 'clap', 'heart_pose', 'cast_a_spell', 'wand_cast', 'wand_return', 'wand_hold', 'dance_01', 'dance_02', 'dance_03', 'dance_04', 'dance_05', 'dance_06', 'greet_01', 'swagger']);

/**
 * The clips to play, in order, for a wand cue on a model that has `available` clips.
 * wand_start: raise the wand and keep it up, star lit, until the capture is done. wand: the cast, then putting the wand away (older model: the old single cast). wand_fail: a
 * fizzle and a shrug (older model: a frustrated or waiting clip) and never a success clip.
 */
export function wandPlan(cue: WandCueName, available: readonly string[]): string[] {
  const have = new Set(available);
  if (cue === 'wand_start') return ['wand_raise', 'wand_hold'].filter((n) => have.has(n) && have.has('wand_raise'));
  if (cue === 'wand') {
    if (have.has('wand_cast')) return have.has('wand_return') ? ['wand_cast', 'wand_return'] : ['wand_cast'];
    return COMPANION_CLIPS.wand.filter((n) => have.has(n)).slice(0, 1);
  }
  if (have.has('wand_fail')) return ['wand_fail'];
  const f = WAND_FALLBACK_FAIL.find((n) => have.has(n));
  return f ? [f] : [];
}

/** How long a wand cue needs the full frame rate; 0 when there is nothing to play (then it must be given back at once). */
export function wandCueMs(plan: readonly string[]): number {
  if (!plan.length) return 0;
  return Math.max(4000, plan.reduce((ms, clip) => ms + wandStepMs(clip), 0) + 500);
}
/** When the clip after this one starts: just before this one ends, so he does not drop back to idle in between. */
export const wandStepMs = (clip: string): number => Math.max(0, (WAND_CLIP_SECONDS[clip] ?? 1) * 1000 - 100);

/** A turn that just settled (a new attempt, or a new outcome for the same one); null when nothing new. */
export function settledOutcome(prev: { attemptId: string | null; outcome: string | null } | null, next: { attemptId: string | null; outcome: string | null }): string | null {
  if (!prev || !next.outcome || !next.attemptId) return null;
  return prev.attemptId !== next.attemptId || prev.outcome !== next.outcome ? next.outcome : null;
}

/** After a wand cast, how its task ended: failed and cancelled get the fail clip; completed is the cheer (celebrateFor); null while nothing settled. */
export function wandOutcomeCue(wandPending: boolean, settled: string | null): WandCueName | null {
  if (!wandPending || !settled) return null;
  return settled === 'failed' || settled === 'cancelled' ? 'wand_fail' : null;
}

/**
 * Life on the whole desktop: the gait's clip while the host moves him, the host's activity while Pandesh is idle.
 * Null: his state's own clips. A clip his model lacks falls back to walk or idle.
 */
export function lifeClips(mode: CompanionMode, gait: 'walk' | 'run' | 'climb' | 'fly' | undefined, act: string | undefined): readonly string[] | null {
  if (mode === 'roaming' && gait === 'fly') return ['fly', 'run', 'walk'];
  if (mode === 'roaming' && gait && gait !== 'walk') return [gait, 'walk'];
  if (mode === 'idle' && act) return [act, 'idle'];
  return null;
}

/**
 * Which way he faces while the host moves him (radians, 0 = to the viewer): side-on on foot, his back to the owner on a climb, and half
 * turned to the owner in flight, so his face and the lit wand are both seen.
 */
export function travelYaw(o: { walking: boolean; direction: -1 | 0 | 1; gait: 'walk' | 'run' | 'climb' | 'fly' | undefined; canFly: boolean }): number {
  if (o.walking && o.gait === 'climb') return Math.PI;
  if (o.direction === 0) return 0;
  return o.direction * (o.gait === 'fly' && o.canFly ? 1.05 : Math.PI / 2);
}

/** A variant now and then so a long wait does not look frozen. */
export const COMPANION_VARIANTS: Partial<Record<CompanionMode, readonly string[]>> = {
  waiting: ['look_around', 'standing_relax', 'scratch', 'fold_arms', 'wait'],
  thinking: ['fold_arms', 'scratch', 'look_around', 'standing_relax'],
};

/**
 * The next variant and how long until it plays. Never one of the last two, at an uneven pace: one fixed move every 9 s looked like
 * a stuck record (owner, 2026-12-22). `recent` is oldest first; the rest of the pool follows as a fallback for a panda that lacks the clip.
 */
export function nextVariant(pool: readonly string[], recent: readonly string[], random: () => number = Math.random): { clips: string[]; afterMs: number } {
  const last = new Set(recent.slice(-2));
  const fresh = pool.filter((n) => !last.has(n));
  const from = fresh.length ? fresh : pool;
  const pick = from[Math.min(from.length - 1, Math.floor(random() * from.length))]!;
  return { clips: [pick, ...from.filter((n) => n !== pick)], afterMs: Math.round(12_000 + random() * 14_000) };
}

export function pickFrom(prefs: readonly string[], available: readonly string[]): string | null {
  const have = new Set(available);
  for (const n of prefs) if (have.has(n)) return n;
  if (have.has('idle')) return 'idle';
  return available[0] ?? null;
}

/** What the voice of any Pandesh window is doing, as that window reported it. */
export type ReportedVoice = 'idle' | 'listening' | 'transcribing' | 'speaking' | 'interrupted' | 'error';

export interface CompanionSignals {
  /** The latest voice state each window reported (main window, the companion's own panel). */
  voice: readonly ReportedVoice[];
  /** The host is playing a spoken reply (snapshot.speaking). */
  replyPlaying: boolean;
  running: boolean;
  awaitingApproval: boolean;
  /** The live run's phase, when one is followed. */
  runPhase: RunPhase | null;
  /** The host is walking the window. */
  walking: boolean;
}

const WORK_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>(['tool', 'selecting_tool', 'verifying']);

export function companionMode(s: CompanionSignals): CompanionMode {
  if (s.voice.includes('listening')) return 'listening';
  if (s.replyPlaying || s.voice.includes('speaking')) return 'speaking';
  if (s.awaitingApproval || s.runPhase === 'approval') return 'waiting';
  if (s.running) return s.runPhase && WORK_PHASES.has(s.runPhase) ? 'working' : 'thinking';
  if (s.voice.includes('transcribing')) return 'thinking';
  if (s.walking) return 'roaming';
  return 'idle';
}

/** A finished turn worth a cheer: completed, and not the one already cheered (nor the one seen when the window opened). */
export function celebrateFor(prev: { attemptId: string | null; outcome: string | null } | null, next: { attemptId: string | null; outcome: string | null }): boolean {
  if (!prev) return false;
  if (next.outcome !== 'completed' || !next.attemptId) return false;
  return prev.attemptId !== next.attemptId || prev.outcome !== 'completed';
}

/**
 * The "needs you" chime (roadmap R4): a soft sound for the moment the state machine lands on 'waiting' — an approval
 * only the owner can clear. A transition, not a state: it never re-chimes while the approval still waits, and a fresh
 * session that opens already waiting stays quiet until the state changes. Muted by default: the host reports `chime`
 * on only when the owner turned it on in the panda's right-click menu.
 */
export function chimeOnEnter(prev: CompanionMode | null, mode: CompanionMode, o: { chime: boolean }): boolean {
  return o.chime && prev !== null && prev !== mode && mode === 'waiting';
}

/** A press that moved less than this (screen px, summed) is a click; more is a drag. */
export const DRAG_THRESHOLD_PX = 4;
export const isDrag = (movedPx: number): boolean => movedPx > DRAG_THRESHOLD_PX;

/** Frames per second the panda needs: full while something moves, less while resting, none while hidden. */
export function companionFps(o: { hidden: boolean; mode: CompanionMode; cue: boolean; dragging: boolean }): number {
  if (o.hidden) return 0;
  if (o.dragging || o.cue || o.mode === 'roaming') return 60;
  return 30;
}

/**
 * A deliberate tap gets a short spoken reaction, picked for what Pandesh is doing and never the same line twice in a row.
 * None while a microphone is open or Pandesh is already speaking (no talking over the owner, nothing fed into the mic).
 */
export const TAP_LINES = {
  idle: ['Hehe! Need me?', 'At your service!', 'Ooh, hello!', 'My wand is ready!', 'You called?', 'Hi there!', 'What shall we do?'],
  busy: ['On it! Just a moment.', 'Working my magic!', 'Almost there!', 'Still on it!'],
  waiting: ['I need your OK on something.', 'Have a look when you can!', 'Waiting for you!'],
} as const;
export const TAP_COOLDOWN_MS = 1500;

/**
 * Roadmap R11: how long (ms) after the host's last notice a tap still reacts to it. The host pushes short lines
 * through the existing view.notice + nonce plumbing (wand results today); a tap within the window acknowledges
 * that moment instead of reciting a generic mode line. After the window the tap falls back to the mode lines.
 */
export const NOTICE_TAP_WINDOW_MS = 90_000;

/** Tap reactions for a fresh host notice: acknowledges the moment, never repeats the notice itself. */
export const TAP_CONTEXT_LINES = [
  'That little line I showed you — still fresh, and I am still here.',
  'You tapped right after I had something to say. It was short, I promise.',
  'Fresh from me a moment ago — want me to say it again?',
] as const;

export interface TapContext {
  /** The host's most recent notice text, if the page has seen one this session. */
  notice?: string | null;
  /** When the page received it (Date.now()). */
  noticeAt?: number;
  /** The tap moment (Date.now()); defaults to Date.now() — injectable for tests. */
  now?: number;
}

export function tapLine(mode: CompanionMode, last: string | null, random: () => number = Math.random, context?: TapContext): string | null {
  if (mode === 'listening' || mode === 'speaking') return null;
  const now = context?.now ?? Date.now();
  const noticeAt = context?.noticeAt ?? 0;
  if (context?.notice && now - noticeAt < NOTICE_TAP_WINDOW_MS) {
    const choices = TAP_CONTEXT_LINES.filter((l) => l !== last);
    return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))] ?? TAP_CONTEXT_LINES[0];
  }
  const lines: readonly string[] = mode === 'waiting' ? TAP_LINES.waiting : mode === 'thinking' || mode === 'working' ? TAP_LINES.busy : TAP_LINES.idle;
  const choices = lines.filter((l) => l !== last);
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))] ?? null;
}

/** The voice state of every voice in every window, keyed `window:voice`; a window whose page went away drops all of its. */
export type VoiceReports = Readonly<Record<string, ReportedVoice>>;
export function reduceVoice(reports: VoiceReports, e: { kind?: unknown; window?: unknown; source?: unknown; state?: unknown }): VoiceReports {
  if (typeof e.window !== 'string') return reports;
  if (e.kind === 'renderer_voice_gone') {
    const next: Record<string, ReportedVoice> = {};
    for (const [k, v] of Object.entries(reports)) if (!k.startsWith(`${e.window}:`)) next[k] = v;
    return next;
  }
  if (e.kind !== 'renderer_voice' || typeof e.state !== 'string') return reports;
  const key = `${e.window}:${typeof e.source === 'string' ? e.source : 'page'}`;
  if (e.state === 'idle') { if (!(key in reports)) return reports; const { [key]: _gone, ...rest } = reports; return rest; }
  return reports[key] === e.state ? reports : { ...reports, [key]: e.state as ReportedVoice };
}

/** A real state change ends a decorative one-off at once (greeting, tap reaction, variant); idle lets it play out. */
export const PREEMPTING_MODES: ReadonlySet<CompanionMode> = new Set<CompanionMode>(['listening', 'speaking', 'thinking', 'working', 'waiting']);

/** Panda size presets (roadmap R8): the host scales the panda box and the window to match; the renderer draws at this scale. */
export const COMPANION_SIZES = { small: 0.8, normal: 1, large: 1.25 } as const;
export type CompanionSize = keyof typeof COMPANION_SIZES;
export function sizeScale(size: CompanionSize | string | undefined): number {
  return COMPANION_SIZES[(size ?? 'normal') as CompanionSize] ?? 1;
}

/** One-tap actions on the closed panda (roadmap R8): each chip maps to an existing host action. */
export interface QuickAction { id: 'newChat' | 'menu' | 'openMain'; label: string; icon: string }
export const QUICK_ACTIONS: readonly QuickAction[] = [
  { id: 'newChat', label: 'New chat', icon: '✚' },
  { id: 'menu', label: 'Pandesh menu', icon: '☰' },
  { id: 'openMain', label: 'Open app', icon: '⧉' },
];
/** Chips only make sense while the chat panel is tucked away. */
export function quickActionsVisible(open: boolean | undefined): boolean { return !open; }

/** Bonus: the one-time drag-and-tap hint shows only while the panda is ready, the hint is not yet dismissed, and the chat panel is closed. */
export function dragHintVisible(ready: boolean, hintDismissed: boolean | undefined, panelOpen: boolean | undefined): boolean {
  return ready && !hintDismissed && !panelOpen;
}
