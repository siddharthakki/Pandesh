/**
 * What an item of a list really uses from earlier items.
 *
 * "One after another" is an order. A small model writes it down as a need ("needs": the item before), and one job that could not be done then
 * took three others with it that had nothing to do with it (live 2026-12-22). So Core reads the words: the person's own line first, then the
 * brief. A need is proven when they name the earlier item, "the previous result", or a file the earlier item makes. Not every wording is
 * caught, and none has to be: a need that is only claimed keeps the order, and the item runs. Its agent is told what is not done and to say
 * "open" instead of inventing it, and the person reads in the report that it ran although the other one is open.
 */
import type { Mission, MissionStep } from '../domain/missions';
import { fileRoleInRequest } from './callVerifiers';
import { namedInputs } from './turnReceipt';

const NUMBERS = String.raw`\d{1,3}(?:\s*(?:,|&|and|und|or|oder|-|–|to|bis)\s*(?:and\s+|und\s+)?\d{1,3})*`;
const RESULT = String.raw`(?:results?|outputs?|answers?|findings|antwort\p{L}*|ergebnis\p{L}*)`; const ITEM = String.raw`(?:jobs?|tasks?|items?|aufgaben?|aufträge?|auftrag)`; const STEP = String.raw`(?:steps?|points?|numbers?|schritte?n?|punkte?n?|nummern?)`;
const FROM = String.raw`(?:from|of|in|with|by|using|use|and|aus|von|mit|in|und)`;
/** Not "item 1 of the agenda", "points 1 to 3 of the contract": those are parts of something else. */
const OF_THIS_LIST = String.raw`(?!\s*(?:\.\d|(?:of|von|der|des)\s+(?!(?:this|the|my|your|dieser|der|meiner)\s+list)\S))`;
/** In the person's own line: "job 2", "from step 2". */
const NAMED_BY_PERSON = new RegExp(String.raw`\b(?:${ITEM}|(?<=\b${FROM}\s+(?:the\s+|den\s+|dem\s+)?)${STEP})\s*#?\s*(${NUMBERS})\b${OF_THIS_LIST}`, 'giu');
/** In a brief, which a model wrote (often as "Step 1: ... Step 2: ..."): only "the result of item 2". */
const NAMED_IN_BRIEF = new RegExp(String.raw`\b${RESULT}\s+(?:of|from|aus|von)\s+(?:the\s+|der\s+|den\s+)?(?:${ITEM}|${STEP})\s*#?\s*(${NUMBERS})\b${OF_THIS_LIST}`, 'giu');
const BEFORE_THIS = /\b(?:previous|preceding|prior)\s+(?:jobs?|tasks?|items?|results?)\b|\b(?:vorig|vorherig|vorangehend)\p{L}*\s+(?:aufgabe|ergebnis)\p{L}*/giu;
/** "after job 2", "once item 3 is done", "if job 1 did not work": when, not from what. */
const ONLY_WHEN = /\b(?:after|once|when|until|before|following|nach|sobald|wenn|bevor|bis)\s+(?:the\s+|der\s+|dem\s+|die\s+)?$|(?:^|[\s,])(?:if|unless|falls|sofern|wenn)\b[^,]*$/iu;
const NEVER_FORGET = /\b(?:not|never|nicht|nie)\s+(?:to\s+)?(?:forget|vergessen)\b|\bvergiss\s+nicht\b/giu;
const NO = /^(?:not|don['’]?t|never|without|except|nicht|nie|kein\p{L}*|ohne|außer)$/iu;

/** What stands before `at` in the same sentence, and whether it turns the words into something that is not a need. */
function noNeed(text: string, at: number): boolean {
  const before = text.slice(0, at).split(/(?<=[.;!?])\s|\n/).pop() ?? '';
  if (ONLY_WHEN.test(before)) return true;
  // A "not" counts only close by and in the same clause: "without changing anything else, put the total from job 2" is a need.
  return (before.replace(NEVER_FORGET, ' ').split(',').pop() ?? '').trim().split(/\s+/).slice(-5).some((w) => NO.test(w));
}

function numbersOf(list: string): number[] {
  const out: number[] = [];
  for (const part of list.split(/\s*(?:,|&|\band\b|\bund\b|\bor\b|\boder\b)\s*/i).filter(Boolean)) {
    const [a, b] = part.split(/\s*(?:-|–|\bto\b|\bbis\b)\s*/i).map(Number);
    for (let n = a; n <= (b || a) && out.length < 300; n += 1) out.push(n);
  }
  return out;
}

/** The numbers (from 1) of the earlier items these words use. */
export function itemsNamedIn(text: string, own: number, wrote: 'person' | 'model' = 'person'): Set<number> {
  const found = new Set<number>();
  for (const m of text.matchAll(wrote === 'person' ? NAMED_BY_PERSON : NAMED_IN_BRIEF)) if (!noNeed(text, m.index ?? 0)) for (const n of numbersOf(m[1])) if (n >= 1 && n < own) found.add(n);
  if (own > 1) for (const m of text.matchAll(BEFORE_THIS)) if (!noNeed(text, m.index ?? 0)) found.add(own - 1);
  return found;
}

const baseName = (f: string) => f.replace(/\\/g, '/').split('/').pop()!.toLowerCase();

/**
 * A name an item could make: with an ending, and neither an abbreviation nor a settings file that every check of a project names. Three jobs on
 * a program were not begun, because "(e.g." was taken for a file of the first one and "tsc -p tsconfig.core.json" stood in all (29 Dec 2026).
 */
const couldBeMade = (f: string): boolean => /^[\p{L}\p{N}_][^()\[\]"'`<>|]*\.[\p{L}\p{N}]{1,8}$/u.test(f) && !/^(?:e\.g|i\.e|z\.b|u\.a|d\.h|o\.ä|vs|etc|no|nr)\.?$/iu.test(f)
  && !/^(?:[jt]sconfig[\w.-]*\.json|package(?:-lock)?\.json|(?:vite|vitest|jest|eslint|webpack|rollup|babel|playwright)[\w.-]*\.config\.[cm]?[jt]s|pyproject\.toml|cargo\.toml|go\.mod)$/i.test(f);
/** The files an item makes or changes, by its own words: not one it only reads. */
function madeBy(step: Pick<MissionStep, 'brief' | 'doneWhen'>, line: string): string[] {
  const text = `${line}\n${step.brief}`; const done = new Set(namedInputs(step.doneWhen ?? '').map(baseName));
  return [...new Set(namedInputs(`${text}\n${step.doneWhen ?? ''}`).map(baseName))].filter(couldBeMade).filter((f) => { const role = fileRoleInRequest(text, f); return role === 'output' || (role === 'unknown' && done.has(f)); });
}

/** The whole file name ("a.txt" is not in "data.txt"), and not only to say that it stays as it is. */
export function usesFile(text: string, file: string): boolean {
  const whole = new RegExp(`(?<![\\p{L}\\p{N}_.-])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'giu');
  return [...text.matchAll(whole)].some((m) => !noNeed(text, m.index ?? 0));
}

/**
 * A file that this item writes to like many others: a log, a list of findings. Each adds its own line, and none needs the line before it. An open
 * item 5 of 42 took all 37 after it along, because every one of them "adds a line to FINDINGS.md" (30 December 2026).
 */
function sharedFiles(m: Pick<Mission, 'steps'>, step: MissionStep, lines: readonly string[]): Set<string> {
  const own = madeBy(step, lines[step.idx] ?? ''); if (!own.length || m.steps.length < 4) return new Set();
  const times = new Map<string, number>(); for (const s of m.steps) for (const f of madeBy(s, lines[s.idx] ?? '')) times.set(f, (times.get(f) ?? 0) + 1);
  return new Set(own.filter((f) => (times.get(f) ?? 0) >= 4));
}

export interface ItemNeeds { proven: Set<number>; claimed: Set<number> }
/**
 * Indexes (from 0): `proven` by the words, and `claimed` by the plan, or by a brief that adds to what the person said. When the person's own
 * line says which jobs it uses, that is the answer: "the total from job 2 and the fault from job 4" was skipped because the model had added
 * "and a line on prices.md", which job 3 could not make (live 2026-12-23).
 */
export function needsOf(m: Pick<Mission, 'steps'>, step: MissionStep, lines: readonly string[] = []): ItemNeeds {
  const line = lines[step.idx] ?? ''; const shared = sharedFiles(m, step, lines);
  const uses = (words: string, wrote: 'person' | 'model') => {
    const found = new Set([...itemsNamedIn(words, step.idx + 1, wrote)].map((n) => n - 1));
    for (const earlier of m.steps.slice(0, step.idx)) if (!found.has(earlier.idx) && madeBy(earlier, lines[earlier.idx] ?? '').some((f) => !shared.has(f) && usesFile(words, f))) found.add(earlier.idx);
    return found;
  };
  const person = uses(line, 'person'); const model = uses(step.brief, 'model');
  const proven = itemsNamedIn(line, step.idx + 1).size ? person : new Set([...person, ...model]);
  return { proven, claimed: new Set([...step.dependsOn, ...model].filter((i) => i < step.idx && !proven.has(i))) };
}
