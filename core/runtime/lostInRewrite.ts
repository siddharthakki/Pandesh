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

/**
 * A file written anew as a whole to add something: lines that now read a little differently. A permission text lost "and run commands
 * there" that way, and nobody was told (Pandesh's own job on its code, 29 December 2026). Only when most of the file stayed as it was.
 * A line that is gone without one like it has an empty `now`: of five old test lines written anew by heart four were named and put back, and the
 * fifth, which had become another sentence, stayed wrong (30 December 2026).
 */
export function rewordedInRewrite(before: string, after: string, request = '', max = 8): Array<{ was: string; now: string }> {
  const all = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter((l) => /[\p{L}\d]/u.test(l)); const old = all(before); const fresh = all(after);
  if (old.length < 20) return [];
  const has = new Set(fresh); const had = new Set(old); const gone = old.filter((l) => !has.has(l)); if (!gone.length || gone.length > old.length * 0.2) return [];
  const words = (l: string) => l.toLowerCase().match(/[\p{L}\d]+/gu) ?? []; const added = fresh.filter((l) => !had.has(l)).map((line) => ({ line, words: words(line), used: false }));
  const pairs: Array<{ was: string; now: string }> = []; const without: string[] = [];
  for (const was of gone) {
    const w = words(was); if (w.length < 3) continue;
    let best: { x: (typeof added)[number]; share: number } | null = null;
    for (const x of added) { if (x.used) continue; const set = new Set(x.words); const share = w.filter((q) => set.has(q)).length / Math.max(w.length, x.words.length); if (share >= 0.6 && (!best || share > best.share)) best = { x, share }; }
    if (best) { best.x.used = true; const now = new Set(best.x.words); if (/^import\b/.test(was) && w.every((q) => now.has(q))) continue; pairs.push({ was, now: best.x.line }); if (pairs.length >= max) break; }
    else if (w.length >= 4 && !/^(?:import|export \{|from)\b/.test(was)) without.push(was);
  }
  return WANTS_LESS.test(request) ? pairs : [...pairs, ...without.map((was) => ({ was, now: '' }))].slice(0, max);
}

const TEST_FILE = /(?:^|[\\/])(?:tests?|__tests__|specs?)[\\/]|[._-](?:test|spec)\.[^.\\/]+$|(?:^|[\\/])test_[^\\/]+$/i;
export const isTestFile = (file: string): boolean => TEST_FILE.test(file);
/**
 * What a test file expected before this turn and does not expect any more. Pandesh was sure of a law, changed a deadline that was right and then the three
 * old tests that said so (its own job on its code, 30 December 2026). A line that only got something added to it still says what it said.
 */
export function oldExpectationsGone(file: string, before: string, after: string): string[] {
  if (!PROGRAM.test(file) || !TEST_FILE.test(file)) return [];
  const all = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter((l) => /[\p{L}\d]/u.test(l) && !/^(?:\/\/|#|\*|\/\*|import\b|from\b|export\b)/.test(l));
  const bare = (l: string) => l.replace(/\s*\/\/ .*$/, ''); const words = (l: string) => bare(l).match(/[\p{L}\d]+/gu) ?? [];
  const now = all(after); const same = new Set(now.map(bare)); const had = new Set(all(before)); const fresh = now.filter((l) => !had.has(l)).map((l) => new Set(words(l)));
  return all(before).filter((l) => !same.has(bare(l)) && !fresh.some((n) => words(l).every((w) => n.has(w))));
}
export const oldExpectationsText = (gone: readonly string[]): string => (gone.length ? `\nTHIS TEST WAS HERE BEFORE YOUR CHANGE, and it no longer expects what it did:\n${gone.slice(0, 6).map((l) => `- ${l.slice(0, 200)}`).join('\n')}${gone.length > 6 ? `\nand ${gone.length - 6} more` : ''}\nAn old test that fails after your change usually means that the change is wrong. What you know by heart about a law, a rule or a format is no proof against it: open a source that says so, or put the old lines back and take your change out. Unless the request asks for these tests to change, name this in your answer.` : '');

export const rewordedText = (pairs: ReadonlyArray<{ was: string; now: string }>): string => (pairs.length ? `\nLOOK AT THIS: ${pairs.length === 1 ? `a line that was there before ${pairs[0].now ? 'now reads differently' : 'is gone'}` : `${pairs.length} lines that were there before ${pairs.every((p) => p.now) ? 'now read differently' : 'now read differently or are gone'}`}:\n${pairs.map((p) => (p.now ? `- was: ${around(p.was, p.now)}\n  now: ${around(p.now, p.was)}` : `- gone: ${p.was.length > 260 ? `${p.was.slice(0, 260)}…` : p.was}`)).join('\n')}\nWhere the request does not ask for the change, put the old wording back now (write_file with find and replace), and next time add to this file with find and replace instead of writing it all again.` : '');

/** A long line cut to the place where the two differ. */
function around(line: string, other: string): string {
  if (line.length <= 260) return line;
  let i = 0; while (i < line.length && line[i] === other[i]) i += 1; const from = Math.max(0, i - 110);
  return `${from ? '…' : ''}${line.slice(from, from + 240)}${from + 240 < line.length ? '…' : ''}`;
}
