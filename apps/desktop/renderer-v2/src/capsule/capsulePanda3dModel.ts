/**
 * The 3D role panda in a capsule header, without three.js or Electron (tested in apps/desktop/test/capsulePanda3d.test.ts).
 *
 * Cost control (owner measured ~44 MB VRAM per 3D panda): every capsule is its own window, so the cap on how many draw in 3D
 * is a small lease table in localStorage (shared by same-origin windows); a capsule without a lease keeps its flat portrait.
 */
import { COMPANION_CLIPS } from '../avatar/companionModel';
import type { CapsuleStateKind } from './capsuleModel';

/** The one place that says how many capsules may draw a 3D panda at once. */
export const MAX_3D_CAPSULES = 3;
/** Frame cap while the panda moves, and while it only idles. */
export const CAPSULE_3D_FPS = 15;
export const CAPSULE_3D_IDLE_FPS = 8;
/** While a specialist makes his own move (a trail at 15 fps would be a dotted line). */
export const CAPSULE_3D_MOVE_FPS = 30;
/** One signature move lasts about this long. */
export const SIGNATURE_MS = 3_800;
/** The waits after the first and the second move of a task; after the third he only works (owner: never the same animation over and over). */
const SIGNATURE_GAPS_MS: readonly number[] = [45_000, 150_000];
export const MAX_SIGNATURES = SIGNATURE_GAPS_MS.length + 1;
/** How often he made his move for this task, and from when the next one may come (Infinity = no more). */
export interface SignatureState { played: number; nextAt: number }
export const FRESH_SIGNATURE: SignatureState = { played: 0, nextAt: 0 };
/** The count belongs to one task: waiting for the owner or being out of sight keeps it, only the end of the work clears it. */
export const signatureFor = (s: SignatureState, kind: CapsuleStateKind): SignatureState => (kind === 'working' || kind === 'needs' ? s : FRESH_SIGNATURE);
/** Milliseconds until the next move (0 = now), or null when there is none left. */
export const signatureWait = (s: SignatureState, now: number): number | null => (s.played >= MAX_SIGNATURES || !Number.isFinite(s.nextAt) ? null : Math.max(0, s.nextAt - now));
/** After a move made at `now`: the next gap is longer than the last, and up to a fifth shorter or longer than planned. */
export function signaturePlayed(s: SignatureState, now: number, random: () => number = Math.random): SignatureState {
  const gap = SIGNATURE_GAPS_MS[s.played];
  return { played: s.played + 1, nextAt: gap === undefined ? Infinity : now + Math.round(gap * (0.8 + random() * 0.4)) };
}
/** Textures are drawn down to this on load (smaller than the companion's 1024: the header face is ~56 px). */
export const CAPSULE_3D_TEXTURE = 512;
export const LEASE_KEY = 'pandesh.capsule3d.leases';
/** A lease not renewed for this long is dead (its window closed or crashed). */
export const LEASE_TTL_MS = 15_000;
export const LEASE_RENEW_MS = 5_000;

/** Role pandas of the existing lineup (capsuleModel's roles); anything else has no 3D model to ask for. */
const ROLE_PANDAS: ReadonlySet<string> = new Set(['21', '22', '23', '24', '25', '26', '27', '28', '29', '30']);
export const roleAvatarId = (panda: string): string | null => (ROLE_PANDAS.has(panda) ? panda : null);

export type LeaseTable = Readonly<Record<string, number>>;

/** Parse the stored table; anything malformed is an empty table. */
export function parseLeases(raw: string | null): LeaseTable {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [k, t] of Object.entries(v)) if (typeof t === 'number' && Number.isFinite(t)) out[k] = t;
    return out;
  } catch { return {}; }
}

/**
 * Ask for a 3D slot. A holder with a live lease keeps it (and renews it); otherwise a slot is granted only while fewer than
 * `max` live leases exist. Returns the table to store and whether this capsule may draw in 3D.
 */
export function claimSlot(leases: LeaseTable, id: string, now: number, max: number = MAX_3D_CAPSULES, ttl: number = LEASE_TTL_MS): { leases: LeaseTable; granted: boolean } {
  const live: Record<string, number> = {};
  for (const [k, t] of Object.entries(leases)) if (k !== id && now - t < ttl) live[k] = t;
  const had = id in leases && now - (leases[id] as number) < ttl;
  if (!had && Object.keys(live).length >= max) return { leases: live, granted: false };
  live[id] = now;
  return { leases: live, granted: true };
}

export function releaseSlot(leases: LeaseTable, id: string): LeaseTable {
  const { [id]: _gone, ...rest } = leases as Record<string, number>;
  return rest;
}

export interface CapsuleClipPlan { loop: readonly string[]; once: readonly string[] | null; label: string }

/**
 * The companion's own clip names for the capsule's real state. Done earns the cheer once (when it just turned done);
 * failed and stopped never show a success animation: they rest on the plain idle loop.
 */
export function capsuleClipPlan(kind: CapsuleStateKind, justFinished = false): CapsuleClipPlan {
  switch (kind) {
    case 'working': return { loop: COMPANION_CLIPS.working, once: null, label: 'working' };
    case 'needs': return { loop: COMPANION_CLIPS.waiting, once: null, label: 'waiting' };
    case 'done': return { loop: COMPANION_CLIPS.idle, once: justFinished ? COMPANION_CLIPS.celebrating : null, label: 'done' };
    case 'failed': return { loop: COMPANION_CLIPS.idle, once: null, label: 'failed' };
    default: return { loop: COMPANION_CLIPS.idle, once: null, label: 'idle' };
  }
}

/** True only for a transition that ends a live run well (never from failed/stopped/idle). */
export const justCompleted = (prev: CapsuleStateKind | null, next: CapsuleStateKind): boolean => next === 'done' && (prev === 'working' || prev === 'needs');

/** Frames per second: none while the window is hidden or the canvas is out of view. */
export function capsule3dFps(o: { hidden: boolean; offscreen: boolean; kind: CapsuleStateKind; moving?: boolean }): number {
  if (o.hidden || o.offscreen) return 0;
  if (o.moving) return CAPSULE_3D_MOVE_FPS;
  return o.kind === 'working' || o.kind === 'needs' ? CAPSULE_3D_FPS : CAPSULE_3D_IDLE_FPS;
}
