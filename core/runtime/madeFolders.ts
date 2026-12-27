/**
 * Folders that came about only because a file was moved into them. "Sort these files" and then "put everything back": the files were back and four
 * empty folders stayed behind (packaged app, 27 Dec 2026). When the last file leaves such a folder, it goes as well. A folder that the
 * person made, or that holds anything at all, is never touched (rmdir removes only an empty one).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const made = new Set<string>();
const key = (dir: string) => path.resolve(dir).toLowerCase();

export function noteMadeFolders(dirs: readonly string[]): void { for (const d of dirs) { if (made.size > 2_000) made.clear(); made.add(key(d)); } }

/** Called after a file left `dir`. The folders that went, innermost first. */
export function dropLeftFolders(dir: string): string[] {
  const gone: string[] = [];
  for (let d = path.resolve(dir); made.has(key(d)); d = path.dirname(d)) {
    try { fs.rmdirSync(d); } catch { break; /* something is in it, or it is in use */ }
    made.delete(key(d)); gone.push(d);
  }
  return gone;
}
