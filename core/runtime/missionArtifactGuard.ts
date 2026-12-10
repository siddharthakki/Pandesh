/**
 * A review step looks at what earlier steps produced; it must not change it. Before a review runs, Core hashes the files the
 * earlier steps produced; afterwards it hashes them again. A file that changed or disappeared means the "reviewer" rewrote
 * the thing it was judging, so its verdict is not trusted (the step is marked unverified, with the file named).
 * Deterministic, no model, and only for review steps, so ordinary work steps and chat turns pay nothing.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';

const MAX_FILES = 50;
const MAX_BYTES = 20 * 1024 * 1024;

export type ArtifactSnapshot = Map<string, string | null>;

function hashOf(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch { return null; }
}

/** The identity of each existing file now (null = not readable or too large to hash; those are not compared). */
export function snapshotArtifacts(paths: readonly string[]): ArtifactSnapshot {
  const snap: ArtifactSnapshot = new Map();
  for (const p of [...new Set(paths)].slice(0, MAX_FILES)) snap.set(p, fs.existsSync(p) ? hashOf(p) : null);
  return snap;
}

/** Files that were present and readable before and are now different or gone. */
export function changedArtifacts(before: ArtifactSnapshot): string[] {
  const changed: string[] = [];
  for (const [file, was] of before) {
    if (was === null) continue;
    const now = fs.existsSync(file) ? hashOf(file) : 'gone';
    if (now !== null && now !== was) changed.push(file);
  }
  return changed;
}
