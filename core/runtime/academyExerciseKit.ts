/** What every practice exercise is made of: its shape, a seeded generator, and small file helpers. */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ExerciseCheck { ok: boolean; problems: string[] }
export interface Exercise {
  id: string;
  family: string;
  prompt: string;
  /** Particulars of this draw (file names, vendors, amounts): a skill that contains one memorised the exercise. */
  literals: string[];
  setup(folder: string): void;
  check(folder: string): ExerciseCheck;
  /** What was done wrong, in general words without a particular of the draw: for the lesson writer after a training task. Decides nothing. */
  missed?(folder: string): string[];
}
export interface ExerciseFamily {
  id: string;
  title: string;
  /** Where the task comes from in the existing suites. */
  source: string;
  /** Draws a lesson may be written from. */
  train: readonly number[];
  /** Draws no lesson has seen: a skill that helps on them is nominated. */
  holdout: readonly number[];
  /** Fresh draws, run only for a nominated and since then unchanged skill: they decide whether it is promoted. */
  confirm: readonly number[];
  draw(seed: number): Exercise;
}

/** A small seeded generator (mulberry32): the same seed always makes the same exercise. */
export function rng(seed: number): () => number {
  let a = (seed * 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
export function shuffled<T>(r: () => number, list: readonly T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export const put = (folder: string, rel: string, text: string): void => { const f = path.join(folder, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); };
export const get = (folder: string, rel: string): string | null => { try { return fs.readFileSync(path.join(folder, rel), 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
export const names = (folder: string, rel: string): string[] => { try { return fs.readdirSync(path.join(folder, rel)).sort(); } catch { return []; } };
export const cents = (n: number): string => (n / 100).toFixed(2);
export const verdict = (problems: string[]): ExerciseCheck => ({ ok: problems.length === 0, problems: problems.slice(0, 12) });

/** Ten unseen draws per family and exam. */
export const HOLDOUT: readonly number[] = [21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
/** Draws only for measuring how often the task works without a skill; in no training and no exam. */
export const CALIBRATE: readonly number[] = [71, 72, 73, 74, 75, 76, 77, 78, 79, 80];
export const CONFIRM: readonly number[] = [51, 52, 53, 54, 55, 56, 57, 58, 59, 60];
