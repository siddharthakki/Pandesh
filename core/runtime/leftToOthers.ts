/**
 * In a list, other items make files too. 31 December 2026, the long job on Build 424: "note it for report.md" stood in item 1, only item 10 writes
 * report.md, and the right result of item 1 was called NOT DONE because "report.md could not be found". Four items were lost to it, and in Build 423
 * to a sibling of it. Which item makes which file is known from the list, so a file that is another item's to make is never what this one lacks.
 */
import type { CoreDatabase } from '../db/connection';
import { getMission, isItemDone, missionForAttempt } from '../domain/missions';
import { fileNamesIn, namedOutputFiles } from './deliverableLedger';
import { personsLines } from './personsLines';

const NONE: ReadonlySet<string> = new Set();
const baseOf = (f: string): string => (f.trim().split(/[\\/]/).pop() ?? '').toLowerCase();

/** What an item is ordered to make, and only that: by its brief, by "x.csv exists" in what makes it done, and by the person's line that begins with the name ("10. report.md: what you made"). */
export function ordered(step: { brief: string; doneWhen?: string | null }, line: string): Set<string> {
  const exists = [...(step.doneWhen ?? '').matchAll(/(?:^|[.;,]\s+|\band\s+)(\S+\.\w{1,8})\s+exists?\b/gi)].map((m) => m[1]);
  const first = /^["'`]?([^\s"'`:]+\.\w{1,8})["'`]?\s*:/.exec(line.trim())?.[1];
  return new Set([...namedOutputFiles(step.brief), ...fileNamesIn(exists.join('\n')), ...(first ? [first] : [])].map(baseOf));
}

/** "Read budget.csv", "the total from budget.csv": this item works from it. Not "note it for report.md". */
function readsIt(brief: string, file: string): boolean {
  const name = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!\\p{L})(?:reads?|opens?|loads?|uses?|using|from|based on|takes?|parses?|imports?|looks? (?:at|in|into)|lies|liest|öffne|nimm|aus)\\s+(?:(?!for\\b|für\\b)[^\\s.;]+\\s+){0,3}["'\`]?(?:[^\\s"'\`]*[\\\\/])?${name}(?![\\p{L}\\p{N}_-])`, 'iu').test(brief);
}

/**
 * Names (small letters, no folder) of files that are for other items to make: a later one's, unless this item is told to read it, for then it does
 * lack it; and an earlier open one's, about which the item was told. What a finished item says it made and is not there stays a real lack.
 */
export function leftToOthers(db: CoreDatabase, attemptId: string): ReadonlySet<string> {
  try {
    const at = missionForAttempt(db, attemptId); if (!at) return NONE;
    const m = getMission(db, at.missionId); const step = m.steps.find((s) => s.id === at.stepId);
    if (!m.list || !step) return NONE;
    const lines = personsLines(db, m); const own = ordered(step, lines[step.idx] ?? ''); const out = new Set<string>();
    for (const s of m.steps) {
      if (s.idx === step.idx || (s.idx < step.idx && isItemDone(s))) continue;
      for (const f of ordered(s, lines[s.idx] ?? '')) if (!own.has(f) && (s.idx < step.idx || !readsIt(step.brief, f))) out.add(f);
    }
    return out;
  } catch { return NONE; }
}

/** Without the names that are for others to make. */
export const notLeftToOthers = (names: readonly string[], others: ReadonlySet<string>): string[] => (others.size ? names.filter((n) => !others.has(baseOf(n))) : [...names]);
