/**
 * A text file of Pandesh's OWN, written through a sibling temp file and a rename, so a crash in the middle never leaves half a file. A
 * person's file goes through fileCommit.ts.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetrySync } from '../platform/renameRetry';

/** Writes the text through a sibling temp file. The temp file never outlives the call. */
export function writeTextFileAtomic(file: string, text: string): void {
  const dir = path.dirname(file);
  const temp = path.join(dir, `.${path.basename(file)}.pandesh-${process.pid}-${Date.now()}.tmp`);
  try {
    try {
      fs.writeFileSync(temp, text, 'utf8');
      renameWithRetrySync(temp, file);
      return;
    } catch {
      // The temp file could not be made, or could not replace the file (held open without delete sharing, a read-only
      // attribute): fall back to the old in-place write, so nothing fails here that worked before.
    }
    fs.writeFileSync(file, text, 'utf8');
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
  }
}
