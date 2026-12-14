/**
 * Log rotation (release hardening, U-23): by size (10 MB, keeping 5 older files) and by age (routine logs older than 7
 * days are deleted, CLAUDE.md rule). No timer: it runs when a process starts a log (before the file is opened) and, for
 * the host's own appender, when this process has itself written past the limit. Work is bounded (at most MAX_ENTRIES
 * directory entries are looked at) and nothing is written when nothing changed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const KEEP_ROTATED = 5;
export const MAX_LOG_AGE_MS = 7 * 24 * 3600_000;
const MAX_ENTRIES = 500;

/** `file` -> `file.1`, older ones shift up, the one past `keep` is deleted. Returns true when it rotated. */
export function rotateIfLarge(file: string, maxBytes = MAX_LOG_BYTES, keep = KEEP_ROTATED): boolean {
  let size: number;
  try { size = fs.statSync(file).size; } catch { return false; }
  if (size < maxBytes) return false;
  try {
    fs.rmSync(`${file}.${keep}`, { force: true });
    for (let i = keep - 1; i >= 1; i -= 1) {
      if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    fs.renameSync(file, `${file}.1`);
    return true;
  } catch { return false; /* a log another process holds open stays where it is */ }
}

/** Deletes `*.log` and `*.log.N` files in `dir` not modified for `maxAgeMs`. Returns how many were deleted. */
export function pruneOldLogs(dir: string, now = Date.now(), maxAgeMs = MAX_LOG_AGE_MS): number {
  let names: string[];
  try { names = fs.readdirSync(dir).slice(0, MAX_ENTRIES); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!/\.log(\.\d+)?$/.test(name)) continue;
    const p = path.join(dir, name);
    try {
      if (now - fs.statSync(p).mtimeMs > maxAgeMs) { fs.rmSync(p, { force: true }); removed += 1; }
    } catch { /* in use or already gone */ }
  }
  return removed;
}

/** Start-up maintenance: rotate the named logs, then prune old ones in each of their folders. */
export function maintainLogs(files: string[], now = Date.now()): { rotated: string[]; pruned: number } {
  const rotated = files.filter((f) => rotateIfLarge(f));
  let pruned = 0;
  for (const dir of new Set(files.map((f) => path.dirname(f)))) pruned += pruneOldLogs(dir, now);
  return { rotated, pruned };
}

/** An appender that rotates by size from what this process has written (no timer, no stat per line). */
export function createRotatingAppender(file: string, maxBytes = MAX_LOG_BYTES, keep = KEEP_ROTATED): (line: string) => void {
  let written: number | null = null;
  return (line) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (written === null) { try { written = fs.statSync(file).size; } catch { written = 0; } }
    if (written >= maxBytes) { rotateIfLarge(file, maxBytes, keep); written = 0; }
    fs.appendFileSync(file, line, 'utf8');
    written += Buffer.byteLength(line);
  };
}
