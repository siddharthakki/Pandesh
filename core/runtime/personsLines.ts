/** The person's own words for one item of a list: their line in the message that started it. The brief was written by a model. */
import type { CoreDatabase } from '../db/connection';
import { getMission, type Mission } from '../domain/missions';

/** One job on its own line: "1. ..." or "- ...". */
const LIST_LINE = /^[ \t]*(?:\d{1,3}[.)]|[-*•])[ \t]+(\S.*)$/gm;

/** The person's own lines, one per item, or none when they do not match the items one to one. */
export function personsLines(db: CoreDatabase, m: Pick<Mission, 'parentAttemptId' | 'steps'> & { list?: Mission['list'] }): string[] {
  try {
    const text = db.get<{ t: string }>('SELECT r.currentMessage AS t FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [m.parentAttemptId])?.t ?? '';
    const lines = [...text.matchAll(LIST_LINE)].map((x) => x[1].trim());
    const items = m.steps.filter((s) => s.id !== m.list?.closing); // Core's own item at the end has no line
    if (lines.length === items.length) return lines;
    // One more item than lines ("use it once at the end"): each item that names its number has that line, when the numbers fit throughout.
    const numbered = items.map((s) => Number(/^(?:part|step|point|teil|schritt|punkt|nr\.?|no\.?|#)\s*(\d{1,3})\b/i.exec(s.title.trim())?.[1] ?? 0));
    const used = numbered.filter(Boolean);
    return lines.length > 2 && used.length === lines.length && used.every((n, i) => n === i + 1) ? numbered.map((n) => (n ? lines[n - 1] : '')) : [];
  } catch { return []; }
}

/** Whether this attempt does an item of a list (any try of it). */
export function isListItem(db: CoreDatabase, attemptId: string): boolean {
  try {
    const row = db.get<{ m: string }>('SELECT s.missionId AS m FROM attempts t JOIN attempts c ON c.requestId = t.requestId JOIN mission_steps s ON s.childAttemptId = c.id WHERE t.id = ? LIMIT 1', [attemptId]);
    return Boolean(row && getMission(db, row.m).list);
  } catch { return false; }
}

/** What an action is measured by: the request and, where a model wrote it, the person's own line too ("the target script" is a file in their words). */
export function wordsForScope(db: CoreDatabase, attemptId: string, requestText: string): string {
  const person = personsWordsFor(db, attemptId);
  return person.own || !person.line ? requestText : `${requestText}\n\nThe person's own words for this work: ${person.line}`;
}

/**
 * What the person said for the work of this attempt. `own`: the request is their own message. Otherwise a model wrote the request: `line` is the
 * person's line for this item, or null when there is none to compare with.
 */
export function personsWordsFor(db: CoreDatabase, attemptId: string): { own: true } | { own: false; line: string | null } {
  try {
    const parent = db.get<{ p: string | null }>('SELECT parentAttemptId AS p FROM attempts WHERE id = ?', [attemptId]);
    if (parent && !parent.p) return { own: true };
    const step = db.get<{ m: string; i: number }>('SELECT s.missionId AS m, s.idx AS i FROM attempts t JOIN attempts c ON c.requestId = t.requestId JOIN mission_steps s ON s.childAttemptId = c.id WHERE t.id = ? LIMIT 1', [attemptId]);
    return { own: false, line: step ? personsLines(db, getMission(db, step.m))[step.i] ?? null : null };
  } catch { return { own: false, line: null }; }
}
