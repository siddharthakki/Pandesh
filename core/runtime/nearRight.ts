/**
 * One look, before a repair counts as done, at what was right until now.
 *
 * Pandesh found 14 faults in its own code in one night and proved each with a test. Three of the repairs were wrong for an input that its test did not
 * try and that every day brings (30 December 2026): with "sum(1,250.00, 2,040.00)" put right, "sum(1,2)" became 1.2; with "1.300" read as thirteen
 * hundred in a German price file, the comma of "2025-01-03,12.500" made every English file a German one. The test of a repair shows the one input that
 * was wrong. Nobody had asked for the ones beside it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isTestFile } from './lostInRewrite';

const PROGRAM = /\.(?:py|[cm]?[jt]sx?|rb|go|rs|java|cs|php|c|h|cpp|swift|kt)$/i;
const TO_REPAIR = /\b(?:repair\w*|fix(?:e[sd]|ing)?|bugs?|debug\w*|mistakes?|faults?|wrong(?:ly)?|broken|errors?|fails?|failing|incorrect\w*)\b|(?<!\p{L})(?:repar\p{L}*|behe[bn]\p{L}*|fehler\p{L}*|falsch\p{L}*|kaputt\p{L}*|korrigier\p{L}*)(?!\p{L})/iu;
/** More than this is a new piece of work, and its own tests have to show it. */
const MOST_LINES = 40;

export interface Repair { file: string; gone: string[]; fresh: string[] }

/** The programs that were there before the turn and that it changed a little. `before`: each file as it was when the turn first wrote it. */
export function repairsMade(requestText: string, before: ReadonlyMap<string, string>, root: string): Repair[] {
  if (!TO_REPAIR.test(requestText)) return [];
  const out: Repair[] = [];
  for (const [full, was] of before) {
    if (!was || !PROGRAM.test(full) || isTestFile(full)) continue;
    let now: string; try { now = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); const old = lines(was); const has = lines(now); const [oldSet, nowSet] = [new Set(old), new Set(has)];
    const code = (l: string) => !/^(?:\/\/|#|\*|\/\*|import\b|from\b)/.test(l);
    const gone = old.filter((l) => !nowSet.has(l) && code(l)); const fresh = has.filter((l) => !oldSet.has(l) && code(l));
    if (!fresh.length && !gone.length || fresh.length + gone.length > MOST_LINES) continue;
    out.push({ file: path.relative(root, full) || path.basename(full), gone, fresh });
  }
  return out.slice(0, 4);
}

const shown = (sign: string, l: readonly string[]) => l.slice(0, 8).map((x) => `${sign} ${x.length > 300 ? `${x.slice(0, 300)}…` : x}`);
export const nearRightMessage = (repairs: readonly Repair[]): string => `ONE LOOK BEFORE YOU FINISH, at what was right until now. You changed:
${repairs.map((r) => [r.file, ...shown('-', r.gone), ...shown('+', r.fresh)].join('\n')).join('\n')}
Your test shows the input that was wrong. The change also reaches inputs that were right. Take six of those that gave the RIGHT answer with the old lines:
- the two plainest ones, as people write them every day (short, small numbers, no special signs);
- two in the other usual way of writing (German and English, with and without a space, another separator, one line instead of many);
- two in which the sign or word that the new lines look for stands there for another reason.
An input for which the old and the new lines cannot differ proves nothing: a day and a month that are the same number, a text with nothing in it that the new lines touch. Take ones that would come out differently if the change went too far.
Run all six through the changed code now, in one command, and compare each with what the old lines gave. If one is worse than before, make the change narrower, add that input to the test and run it again. If none is, change nothing and give your answer as it was, with one sentence that names what you tried.`;
