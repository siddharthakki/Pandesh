/**
 * What an item of a list really uses from earlier items.
 *
 * "One after another" is an order. A small model writes it down as a need ("needs": the item before), and one job that could not be done then
 * took three others with it that had nothing to do with it (live 2026-12-22). So Core reads the words: the person's own line first, then the
 * brief. A need is proven when they name the earlier item, "the previous result", or a file the earlier item makes. A need that is only
 * claimed keeps the order and gives the item what is there; it never skips it. The item is told what is missing and can say that it cannot go on.
 */
import type { CoreDatabase } from '../db/connection';
import type { Mission, MissionStep } from '../domain/missions';
import { fileRoleInRequest } from './callVerifiers';
import { namedInputs } from './turnReceipt';

/** One job on its own line: "1. ..." or "- ...". */
export const LIST_LINE = /^[ \t]*(?:\d{1,3}[.)]|[-*•])[ \t]+(\S.*)$/gm;

/** The person's own lines, one per item, or none when they do not match the items one to one. */
export function personsLines(db: CoreDatabase, m: Pick<Mission, 'parentAttemptId' | 'steps'>): string[] {
  try {
    const text = db.get<{ t: string }>('SELECT r.currentMessage AS t FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [m.parentAttemptId])?.t ?? '';
    const lines = [...text.matchAll(LIST_LINE)].map((x) => x[1].trim());
    return lines.length === m.steps.length ? lines : [];
  } catch { return []; }
}

const NUMBERS = String.raw`\d{1,3}(?:\s*(?:,|&|and|und|or|oder|-|–|to|bis)\s*(?:and\s+|und\s+)?\d{1,3})*`;
const NAMED_ITEM = new RegExp(String.raw`(?:\b(?:jobs?|tasks?|items?|steps?|points?|parts?|numbers?|aufgaben?|punkte?n?|schritte?n?|teile?n?|nummern?|nr\.?|no\.)\s*#?\s*|#)(${NUMBERS})\b`, 'giu');
const BEFORE_THIS = /\b(?:previous|preceding|prior)\s+(?:jobs?|tasks?|items?|steps?|points?|one|results?)\b|\b(?:vorig|vorherig|vorangehend)\p{L}*\s+(?:aufgabe|punkt|schritt|ergebnis)/iu;
/** "after job 2", "once item 3 is done": when, not from what. */
const ONLY_WHEN = /\b(?:after|once|when|until|before|following|nach|sobald|wenn|bevor|bis)\s+(?:the\s+|der\s+|dem\s+|die\s+)?$/iu;
const NOT_THIS = /\b(?:do not|don['’]?t|never|without|not|nicht|nie|kein\p{L}*|ohne)\b/iu;

/** The part of the sentence before `at`. */
const clauseBefore = (text: string, at: number) => text.slice(0, at).split(/(?<=[.;!?])\s|\n/).pop() ?? '';

function numbersOf(list: string): number[] {
  const out: number[] = [];
  for (const part of list.split(/\s*(?:,|&|\band\b|\bund\b|\bor\b|\boder\b)\s*/i).filter(Boolean)) {
    const [a, b] = part.split(/\s*(?:-|–|\bto\b|\bbis\b)\s*/i).map(Number);
    for (let n = a; n <= (b || a) && out.length < 300; n += 1) out.push(n);
  }
  return out;
}

/** The numbers (from 1) of the items these words use. */
export function itemsNamedIn(text: string, own: number): Set<number> {
  const found = new Set<number>();
  for (const m of text.matchAll(NAMED_ITEM)) {
    const before = clauseBefore(text, m.index ?? 0);
    if (ONLY_WHEN.test(before) || NOT_THIS.test(before)) continue;
    for (const n of numbersOf(m[1])) if (n < own) found.add(n);
  }
  const back = text.match(BEFORE_THIS);
  if (back && own > 1 && !ONLY_WHEN.test(clauseBefore(text, back.index ?? 0)) && !NOT_THIS.test(clauseBefore(text, back.index ?? 0))) found.add(own - 1);
  return found;
}

const baseName = (f: string) => f.replace(/\\/g, '/').split('/').pop()!.toLowerCase();

/** The files an item makes or changes, by its own words: not one it only reads. */
function madeBy(step: Pick<MissionStep, 'brief' | 'doneWhen'>, line: string): string[] {
  const text = `${line}\n${step.brief}`; const done = new Set(namedInputs(step.doneWhen ?? '').map(baseName));
  return [...new Set(namedInputs(`${text}\n${step.doneWhen ?? ''}`).map(baseName))].filter((f) => { const role = fileRoleInRequest(text, f); return role === 'output' || (role === 'unknown' && done.has(f)); });
}

export interface ItemNeeds { proven: Set<number>; claimed: Set<number> }
/** Indexes (from 0): `proven` by the words, and `claimed` by the plan without a trace in the words. */
export function needsOf(m: Pick<Mission, 'steps'>, step: MissionStep, lines: readonly string[] = []): ItemNeeds {
  const words = [lines[step.idx] ?? '', step.brief].filter(Boolean);
  const proven = new Set<number>();
  for (const w of words) for (const n of itemsNamedIn(w, step.idx + 1)) proven.add(n - 1);
  for (const earlier of m.steps.slice(0, step.idx)) {
    if (proven.has(earlier.idx)) continue;
    const made = madeBy(earlier, lines[earlier.idx] ?? '');
    if (words.some((w) => made.some((f) => { const at = w.toLowerCase().indexOf(f); return at >= 0 && !NOT_THIS.test(clauseBefore(w, at)); }))) proven.add(earlier.idx);
  }
  return { proven, claimed: new Set(step.dependsOn.filter((i) => i < step.idx && !proven.has(i))) };
}
