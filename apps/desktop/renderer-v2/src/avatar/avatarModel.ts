/**
 * The panda avatar's behaviour, without three.js: which clip plays for which Pandesh state, and which moments of the
 * Stage are worth a one-off gesture. The engine (stage/engine/avatarEngine.ts) only plays what this file picks.
 *
 * Honesty: the panda moves only on a real state change (the Stage's mood, a real wake, a task that really finished).
 */
import type { StageMood, StageState } from '../stage/stageTypes';

/** A looping state (the Stage's mood) or a one-off gesture that returns to the current mood when done. */
export type AvatarCue = 'greeting' | 'celebrating' | 'goodbye';
export type AvatarState = StageMood | AvatarCue;

export const AVATAR_CUES: readonly AvatarCue[] = ['greeting', 'celebrating', 'goodbye'];
export const isCue = (s: AvatarState): s is AvatarCue => (AVATAR_CUES as readonly string[]).includes(s);

/**
 * Clip names in preference order. The first that the model has wins, so the 20-clip models (core20: idle,
 * standing_relax, agree, fold_arms, look_around, cast_a_spell, greet_01, wave_goodbye_01, cheer, clap, ...) and the
 * all-clips models (scratch, wait, greet_02, ...) both work. `idle` is the last resort for every state.
 */
export const CLIP_PREFS: Record<AvatarState, readonly string[]> = {
  idle: ['idle', 'standing_relax'],
  // Attentive: standing still and alert, the way a person waits for you to finish.
  listening: ['standing_relax', 'wait', 'idle'],
  // Pondering: head scratch, else arms folded.
  thinking: ['scratch', 'fold_arms', 'look_around'],
  // Talking along: nodding gestures.
  speaking: ['agree', 'standing_relax'],
  // A magician at work.
  working: ['cast_a_spell', 'fold_arms'],
  greeting: ['greet_01', 'greet_02', 'wave_goodbye_01'],
  celebrating: ['cheer', 'clap', 'dance_01'],
  goodbye: ['wave_goodbye_01', 'wave_goodbye_02', 'bow'],
};

/** The clip for a state among the model's clips, or null when the model has none of them (not even idle). */
export function pickClip(state: AvatarState, available: readonly string[]): string | null {
  const have = new Set(available);
  for (const name of CLIP_PREFS[state]) if (have.has(name)) return name;
  if (have.has('idle')) return 'idle';
  return available[0] ?? null;
}

/** The longest a one-off gesture holds the panda before it returns to the current mood (seconds of real time). */
export const CUE_MAX_S = 4;
export const cueHoldMs = (clipSeconds: number): number => Math.round(Math.min(Number.isFinite(clipSeconds) && clipSeconds > 0 ? clipSeconds : CUE_MAX_S, CUE_MAX_S) * 1000);

type CueInput =Pick<StageState, 'awake' | 'tasks'>;

/**
 * A one-off gesture for what just changed on the Stage, or null:
 * waking → greeting, going to sleep → goodbye, a task newly finished as done → celebrating.
 */
export function cueFor(prev: CueInput | null, next: CueInput): AvatarCue | null {
  if (!prev) return next.awake ? 'greeting' : null;
  if (!prev.awake && next.awake) return 'greeting';
  if (prev.awake && !next.awake) return 'goodbye';
  const wasDone = new Set(prev.tasks.filter((t) => t.state === 'done').map((t) => t.id));
  if (next.tasks.some((t) => t.state === 'done' && !wasDone.has(t.id) && prev.tasks.some((p) => p.id === t.id))) return 'celebrating';
  return null;
}

/** The saved panda choice: a two-digit lineup number from storage, if it is one of the pandas found. */
export function chosenAvatar(saved: string | null | undefined, ids: readonly string[], fallback = '21'): string | null {
  if (saved && ids.includes(saved)) return saved;
  if (ids.includes(fallback)) return fallback;
  return ids[0] ?? null;
}

export const AVATAR_STATE_WORD: Record<AvatarState, string> = {
  idle: 'Resting', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', working: 'Working',
  greeting: 'Hello!', celebrating: 'Done!', goodbye: 'Bye',
};
