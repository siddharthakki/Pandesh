/**
 * A whole rewrite of a program that leaves most of the program out. Asked for one more option, the model wrote shop.mjs anew with the one
 * command it was thinking of; "receipt" and "csv" were gone, and seven of twelve tests failed (23 December 2026). It had read the
 * file, so nothing held it back. Such a write is held once, with the lines that would go; sent again, it goes the usual way.
 */
import * as path from 'node:path';

const PROGRAM = /\.(?:py|[cm]?[jt]sx?|rb|go|rs|java|cs|php|c|h|cpp|swift|kt|sh|ps1)$/i;
/** The person wants it another way or shorter: then lines go. */
const WANTS_LESS = /\b(?:rewrite|re-write|refactor|simplif\w*|shorten|remove|delete|drop|strip|clean\s*up|split|translate|port|convert|redo|start over|from scratch|replace the (?:whole|entire))\b|(?<!\p{L})(?:umschreib\p{L}*|neu schreib\p{L}*|vereinfach\p{L}*|kürz\p{L}*|entfern\p{L}*|lösch\p{L}*|aufteil\p{L}*|teil\p{L}* .{0,40} auf|übersetz\p{L}*|aufräum\p{L}*|von vorn\p{L}*)(?!\p{L})/iu;

const linesOf = (s: string): string[] => s.split(/\r?\n/).map((l) => l.trim()).filter((l) => /[\p{L}\d]/u.test(l) && l.length >= 6 && !/^(?:\/\/|#(?!!)|\*|\/\*|import\b|from\b|"""|''')/.test(l));

/** The lines that would be lost, or null when the rewrite keeps enough of the file. */
export function lostInRewrite(file: string, before: string, after: string, request: string): string[] | null {
  if (!PROGRAM.test(file) || WANTS_LESS.test(request)) return null;
  const old = linesOf(before); if (old.length < 8) return null;
  // The same words with a small change in them are a changed line, not a lost one.
  const words = (l: string): string[] => l.match(/[\p{L}_$][\p{L}\d_$]*/gu) ?? [];
  const left = new Set(linesOf(after)); const known = new Set(words(after));
  const lost = old.filter((l) => !left.has(l) && words(l).some((w) => w.length > 2 && !known.has(w)));
  return lost.length >= 5 && lost.length >= old.length * 0.3 && linesOf(after).length < old.length ? lost : null;
}

export const lostInRewriteText = (name: string, lost: readonly string[]): string => `NOT WRITTEN YET: the new text of ${name} leaves out ${lost.length} lines that the file has now and the request does not ask to remove, among them:\n${lost.slice(0, 14).map((l) => `  ${l.slice(0, 160)}`).join('\n')}\nEverything the program could do before has to stay. Change only the part you mean, with find (exact text from the file) and replace; or send the complete text with these parts in it. If they really are to go, send the same call again.`;
