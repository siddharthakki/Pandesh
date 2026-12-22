/**
 * The desktop panda's life on the whole desktop (pure; tested in apps/desktop/test/desktopCompanion.test.ts).
 *
 * While Pandesh is not busy he keeps doing something: he walks, runs or climbs to a spot anywhere on the display he is
 * on, does an activity there (sport, music, exercise, work, a dance), sometimes reacts to it, rests a moment, and goes
 * on. Activities come from every clip of his model; one played recently is not picked again, so over a while he gets
 * through all of them. A clip his model lacks falls back to idle in the page, so an older model still works.
 *
 * Durations are the clips' own, read from v5/Pandesh-21-H35-rigged-allanims.glb (97 clips) on 2026-12-18.
 */
import { PANDA_SIZE, type Point, type Rect } from './companionLayout';

export const LIFE_CLIP_SECONDS: Readonly<Record<string, number>> = {
  afraid: 2.58, agree: 4, angry_01: 3.5, angry_02: 2.17, angry_03: 3.58, basketball_shot: 6.58, bow: 6, box_01: 2.21, box_02: 2.79,
  box_03: 2.54, cast_a_spell: 5.38, cheer: 12.08, chop: 6.58, clap: 13.67, climb: 3.46, complain_01: 6.29, complain_02: 8.38,
  crossover_dribble: 9.79, cry: 7.88, dance_01: 23.17, dance_02: 12.79, dance_03: 12.79, dance_04: 10.79, dance_05: 2.88, dance_06: 10.88,
  defeat_02: 8.46, defeat_03: 5.54, depressed: 4.58, dig: 16.38, dive: 2.71, dribble: 9.29, fall: 3, fire: 1.5, flee_01: 2.67, flee_02: 3.67,
  flip: 4.46, fold_arms: 17.08, football_catch: 3.46, football_pass: 11, football_save: 3.29, freaky: 0.79, frightened: 3.38,
  front_kick_01: 2.5, front_kick_02: 1.38, frustrated_01: 3.54, frustrated_02: 10.79, greet_01: 3.5, greet_02: 5.58, greet_03: 9.08,
  greet_04: 2.79, heart_pose: 5.38, hit_to_body_01: 1.29, hit_to_body_02: 1.71, hit_to_head: 1.83, hit_to_side: 1.25, hit_to_stomach: 1.54,
  hug: 5.58, idle: 15.33, jump: 2.21, jump_down: 3.71, jump_rope_01: 9.67, jump_rope_02: 9.67, laugh_01: 5.58, laugh_02: 5.58,
  lift_heavy: 19.5, look_around: 15.58, make_a_call_01: 17.58, make_a_call_02: 17.29, pitch_baseball: 3.79, play_mobile_game: 17.79,
  play_video_game: 15.79, 'press-up': 1.96, run: 1.25, run_upstairs: 0.79, scared_01: 3.29, scared_02: 3.29, scratch: 13.79, shoot: 9.04,
  shovel: 15.5, sing_01: 15.5, sing_02: 15.08, sing_03: 13.5, sing_04: 17.5, sit: 7.17, slash: 6.58, sob: 5.58, standing_relax: 17.58,
  surf: 3.67, swagger: 3.67, swim: 5.71, turn: 3.83, volleyball: 8.58, wait: 6, walk: 2.33, warm_up: 18.29, wave_goodbye_01: 6.58,
  wave_goodbye_02: 5.88,
  // The Magic Wand clips and the flight, from the props folder's own clip file (host/avatarProps.ts). A model without that file has shorter
  // wand clips of the same names, or none.
  wand_raise: 1.08, wand_hold: 2.4, wand_cast: 1.5, wand_return: 1.3, wand_fail: 2.2, fly: 2,
};

/** Played only for the Magic Wand, never as a life activity. */
export const WAND_CLIPS: ReadonlySet<string> = new Set(['wand_raise', 'wand_hold', 'wand_cast', 'wand_return', 'wand_fail']);

/** How he gets from one spot to the next. */
export type Gait = 'walk' | 'run' | 'climb' | 'fly';
export const GAIT_CLIP: Record<Gait, string> = { walk: 'walk', run: 'run', climb: 'climb', fly: 'fly' };
/** Screen px per second, about each clip's own pace at the panda's size. */
export const GAIT_PX_PER_S: Record<Gait, number> = { walk: 95, run: 280, climb: 70, fly: 380 };
/** From this far (px) he flies, wand first. */
export const FLY_FROM_PX = 900;

/** Never picked at random: being hit, crying, gloom, guns. Kept for nothing on the desktop. */
export const LIFE_NEVER: ReadonlySet<string> = new Set(['hit_to_body_01', 'hit_to_body_02', 'hit_to_head', 'hit_to_side', 'hit_to_stomach', 'cry', 'sob', 'depressed', 'shoot', 'fire']);
/** Getting about, not an activity. */
const LOCOMOTION: ReadonlySet<string> = new Set(['walk', 'run', 'run_upstairs', 'climb', 'turn', 'fly']);
/** Short comic moods: only as a reaction right after an activity, never on their own. */
export const LIFE_REACTIONS: readonly string[] = [
  'laugh_01', 'laugh_02', 'cheer', 'clap', 'agree', 'heart_pose', 'bow', 'swagger', 'freaky', 'jump', 'flip',
  'frustrated_01', 'frustrated_02', 'complain_01', 'complain_02', 'angry_01', 'angry_02', 'angry_03', 'defeat_02', 'defeat_03',
  'scared_01', 'scared_02', 'frightened', 'afraid', 'flee_01', 'flee_02', 'fall', 'scratch',
];
const RESTS = ['idle', 'standing_relax', 'look_around', 'sit', 'fold_arms', 'wait'];
const REACTION_SET = new Set(LIFE_REACTIONS);
/** The activities he picks a spot for: every other clip. */
export const LIFE_ACTIVITIES: readonly string[] = Object.keys(LIFE_CLIP_SECONDS)
  .filter((n) => !LIFE_NEVER.has(n) && !LOCOMOTION.has(n) && !WAND_CLIPS.has(n) && !REACTION_SET.has(n) && !RESTS.includes(n));

export type LifeStep =
  | { kind: 'go'; to: Point; gait: Gait }
  | { kind: 'do'; clip: string; ms: number };

/** How long an activity plays: whole loops of the clip, about 6 to 16 seconds, but a short clip at most three times in a row. */
export function activityMs(clip: string, random: () => number): number {
  const d = LIFE_CLIP_SECONDS[clip] ?? 6;
  const want = 6 + random() * 8;
  const loops = Math.min(3, Math.max(1, Math.round(want / d)));
  return Math.round(Math.min(16, Math.max(d, loops * d)) * 1000);
}

/** A spot anywhere in the work area, at least 250 px from here when the area allows. */
export function lifeSpot(at: Point, area: Rect, random: () => number): Point {
  const maxX = area.x + area.width - PANDA_SIZE.width; const maxY = area.y + area.height - PANDA_SIZE.height;
  let best: Point = { x: at.x, y: at.y }; let bestD = -1;
  for (let i = 0; i < 6; i += 1) {
    const p = { x: Math.round(area.x + random() * Math.max(0, maxX - area.x)), y: Math.round(area.y + random() * Math.max(0, maxY - area.y)) };
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d >= 250) return p;
    if (d > bestD) { best = p; bestD = d; }
  }
  return best;
}

/** Flying when it is very far, climbing when the way is mostly up, running when it is far, walking otherwise. */
export function gaitFor(from: Point, to: Point): Gait {
  const dx = to.x - from.x; const dy = to.y - from.y;
  if (Math.hypot(dx, dy) >= FLY_FROM_PX) return 'fly';
  if (dy < -150 && -dy > Math.abs(dx)) return 'climb';
  return Math.hypot(dx, dy) > 600 ? 'run' : 'walk';
}

/**
 * Where he is at `t` (0..1) of the way. On foot: a straight line at an even pace. Flying: he gathers speed, rises in a gentle arc and slows
 * down to land; the arc never leaves the display (`top` is the highest y he may take).
 */
export function wayPoint(from: Point, to: Point, t: number, gait: Gait, top: number): Point {
  const u = Math.min(1, Math.max(0, t));
  if (gait !== 'fly') return { x: Math.round(from.x + (to.x - from.x) * u), y: Math.round(from.y + (to.y - from.y) * u) };
  const e = u * u * (3 - 2 * u);
  const y = from.y + (to.y - from.y) * e;
  const lift = Math.min(90, Math.hypot(to.x - from.x, to.y - from.y) * 0.08) * Math.sin(Math.PI * e);
  return { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(Math.max(Math.min(y, top), y - lift)) };
}

/** Picks from `pool`, skipping anything in `recent`; when everything is recent, the least recent. */
export function pickFresh(pool: readonly string[], recent: readonly string[], random: () => number): string {
  const seen = new Set(recent);
  const fresh = pool.filter((n) => !seen.has(n));
  if (fresh.length) return fresh[Math.min(fresh.length - 1, Math.floor(random() * fresh.length))]!;
  // All recent: the one played longest ago.
  let oldest = pool[0]!; let idx = Infinity;
  for (const n of pool) { const i = recent.indexOf(n); if (i < idx) { idx = i; oldest = n; } }
  return oldest;
}

/**
 * The next stretch of his life: go to a new spot, do an activity there, now and then a reaction to it, then a short rest.
 * `recent` lists clips played lately, oldest first; the caller appends what this returns.
 */
export function planLife(at: Point, area: Rect, random: () => number, recent: readonly string[]): LifeStep[] {
  const to = lifeSpot(at, area, random);
  const steps: LifeStep[] = [{ kind: 'go', to, gait: gaitFor(at, to) }];
  const activity = pickFresh(LIFE_ACTIVITIES, recent, random);
  steps.push({ kind: 'do', clip: activity, ms: activityMs(activity, random) });
  if (random() < 0.45) {
    const reaction = pickFresh(LIFE_REACTIONS, recent, random);
    steps.push({ kind: 'do', clip: reaction, ms: Math.round(Math.min(8, LIFE_CLIP_SECONDS[reaction] ?? 3) * 1000) });
  }
  const rest = RESTS[Math.min(RESTS.length - 1, Math.floor(random() * RESTS.length))]!;
  steps.push({ kind: 'do', clip: rest, ms: Math.round(2500 + random() * 4500) });
  return steps;
}

/** How many recent clips to remember: long enough that he goes through most of his repertoire before repeating. */
export const LIFE_RECENT = 40;
