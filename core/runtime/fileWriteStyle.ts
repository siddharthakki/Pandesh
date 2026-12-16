/**
 * Build 326: how write_file puts text on disk.
 *
 * - A whole rewrite of an existing text file keeps that file's byte-order mark and its line-ending style (CRLF or LF) when
 *   the new text does not already match it. A model writes "\n" and no BOM; Windows tools that made the file expect both.
 * - The text is written to a sibling temp file and renamed over the target (with the Windows retry), so a crash or a full
 *   disk in the middle of a write can no longer leave the person's file truncated. If the rename cannot be done after the
 *   retries (another program holds the file without delete sharing), the text is written in place as before.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithRetrySync } from '../platform/renameRetry';

/** How much of an existing file is looked at to find its line-ending style. */
const STYLE_SAMPLE_BYTES = 256 * 1024;

export interface ExistingTextStyle {
  bom: boolean;
  /** The dominant line ending, or null when the file has none or uses both equally. */
  lineEnding: 'crlf' | 'lf' | null;
}

export function readExistingTextStyle(file: string): ExistingTextStyle | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(STYLE_SAMPLE_BYTES);
    const n = fs.readSync(fd, buf, 0, STYLE_SAMPLE_BYTES, 0);
    const head = buf.subarray(0, n);
    const bom = head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
    const text = head.toString('utf8');
    const crlf = (text.match(/\r\n/g) ?? []).length;
    const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
    return { bom, lineEnding: crlf > lf ? 'crlf' : lf > crlf ? 'lf' : null };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* nothing to close */ } }
  }
}

/**
 * The text to write over an existing file: the new content in the file's own BOM and line-ending style. Content that already
 * mixes both line endings, or already has the file's style, is left exactly as given.
 */
export function applyExistingTextStyle(content: string, style: ExistingTextStyle | null): string {
  if (!style) return content;
  let out = content;
  const hasCrlf = /\r\n/.test(out);
  const hasLoneLf = /(?<!\r)\n/.test(out);
  if (style.lineEnding === 'crlf' && hasLoneLf && !hasCrlf) out = out.replace(/\n/g, '\r\n');
  else if (style.lineEnding === 'lf' && hasCrlf && !hasLoneLf) out = out.replace(/\r\n/g, '\n');
  if (style.bom && !out.startsWith('﻿')) out = `﻿${out}`;
  return out;
}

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
