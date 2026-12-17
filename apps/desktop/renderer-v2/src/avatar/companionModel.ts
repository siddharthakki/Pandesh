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
export type CompanionCue = 'greeting' | 'goodbye' | 'celebrating' | 'turning';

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
};

/** A variant now and then so a long wait does not look frozen. */
export const COMPANION_VARIANTS: Partial<Record<CompanionMode, readonly string[]>> = { waiting: ['look_around'], thinking: ['fold_arms'] };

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

/** A press that moved less than this (screen px, summed) is a click; more is a drag. */
export const DRAG_THRESHOLD_PX = 4;
export const isDrag = (movedPx: number): boolean => movedPx > DRAG_THRESHOLD_PX;

/** Frames per second the panda needs: full while something moves, less while resting, none while hidden. */
export function companionFps(o: { hidden: boolean; mode: CompanionMode; cue: boolean; dragging: boolean }): number {
  if (o.hidden) return 0;
  if (o.dragging || o.cue || o.mode === 'roaming') return 60;
  return 30;
}
