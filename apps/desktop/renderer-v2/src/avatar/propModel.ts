/**
 * What a panda holds, without three.js (tested in apps/desktop/test/avatarProps.test.ts): the shape of the host's answer
 * (host/avatarProps.ts), when the prop is in his paw, and which effects are due at a moment of a clip.
 */
export type Keys = ReadonlyArray<readonly [number, number]>;
export type Spans = ReadonlyArray<readonly [number, number]>;
export type TrailKind = 'star' | 'rainbow' | 'ink' | 'light';

export interface PropFx {
  trail?: TrailKind;
  extra?: 'butterflies' | 'fireflies';
  /** The lit star on the wand: size (panda heights), its resting brightness, and the brightness during named clips. */
  glow?: { size?: number; idle?: number; clips?: Record<string, number> };
  /** Seconds of a clip in which the tip draws its trail. */
  clips?: Record<string, Spans>;
  /** [second, power] of each hit. */
  bursts?: Record<string, Keys>;
  /** Seconds of a clip in which butterflies or fireflies come out. */
  flies?: Record<string, Spans>;
}
export interface PropSpec {
  id: string;
  prop: string;
  bone: string;
  position: readonly number[];
  rotation: readonly number[];
  scale: number;
  /** This specialist's own move. */
  signature?: string;
  /** Parts that turn (a gear, a compass needle), faster at moments of a clip. */
  spin?: ReadonlyArray<{ node: string; axis: 'x' | 'y' | 'z'; radPerSecond: number; boost?: { clip: string; keys: Keys } }>;
  /** A part that follows a clip (the ledger's cover), in degrees. */
  motion?: { node: string; axis: 'x' | 'y' | 'z'; clip: string; keys: Keys };
  fx?: PropFx;
}
export interface AvatarPropFiles { spec: PropSpec; prop: Uint8Array; clips: Uint8Array | null }

/**
 * Clips in which he keeps the prop in his paw. In all others (sport, music, phone, both paws at the face) it is put away and
 * comes back afterwards: those clips were made for an empty paw.
 */
const HELD: ReadonlySet<string> = new Set(['idle', 'walk', 'run', 'turn', 'standing_relax', 'look_around', 'wait', 'agree', 'swagger', 'bow', 'fly']);
export const holdsProp = (clip: string | null): boolean => clip !== null && (HELD.has(clip) || clip.startsWith('wand_') || clip.startsWith('sig_'));

export const FLY_CLIP = 'fly';

/**
 * On the Stage the mood changes many times within one task (thinking, working, thinking, ...). The specialist's own move belongs to
 * the start of work after a rest, and never comes twice within a minute.
 */
export const STAGE_MOVE_GAP_MS = 60_000;
export const stageMoveDue = (o: { mood: string; rested: boolean; lastAt: number | null; now: number }): boolean =>
  o.mood === 'working' && o.rested && (o.lastAt === null || o.now - o.lastAt >= STAGE_MOVE_GAP_MS);

export const within = (spans: Spans | undefined, t: number): boolean => (spans ?? []).some(([a, b]) => t >= a && t <= b);

/** The strongest hit due between `from` (exclusive) and `to` (inclusive) of this clip; 0 when none. */
export function burstDue(bursts: Keys | undefined, from: number, to: number): number {
  let k = 0;
  for (const [at, power] of bursts ?? []) if (at > from && at <= to) k = Math.max(k, power);
  return k;
}

/** Eased value of keys [[t, v], ...] at t. */
export function keyed(keys: Keys, t: number): number {
  const first = keys[0]; if (!first) return 0;
  if (t <= first[0]) return first[1];
  for (let i = 1; i < keys.length; i += 1) {
    const [b, y] = keys[i]!;
    if (t > b) continue;
    const [a, x] = keys[i - 1]!;
    const u = b > a ? (t - a) / (b - a) : 1;
    return x + (y - x) * u * u * (3 - 2 * u);
  }
  return keys[keys.length - 1]![1];
}
