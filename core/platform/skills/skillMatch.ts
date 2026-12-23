/**
 * When a request plainly asks for a known skill, and when it is the same kind of job as one that worked before. Words only, no
 * model. Measured on 1,946 recorded turns: one shared word ("plan") opened a wrong skill in 17 of 17 turns, and the words of a
 * folder path made a question about a folder look like the job that had written into it. So a path, a name or a number is never evidence, and one word is
 * never enough.
 */
import type { SkillManifest } from './skillRuntime';

const FILLER = new Set(('the and for with this that these those them they their there from into onto your you our are was were has have had not any all '
  + 'can could should would will may must please how what why when where which who does did then than also just only about after before again '
  + 'its his her him she out over under per via now here some more most each every one two three four five six und der die das den dem ein eine '
  + 'einen einem mit von für auf aus bei ist sind mir mich ich wir uns bitte auch noch nicht oder wie was').split(' '));
/** Words that say little about which skill fits. They still count when two whole requests are compared. */
const GENERIC = new Set(('write make create build read search check use using short new file files folder app apps help show find get set add run look tell '
  + 'need want like good best work thing data text page code simple thread post link item list demo live open give say name change').split(' ').map(stem));

function stem(word: string): string {
  const cut = word.replace(/(?:ing|ed|es|e|s)$/, '');
  return cut.length >= 4 ? cut : word.length > 3 ? word.replace(/s$/, '') : word;
}

/** What a model or the runner put around the person's words. */
const WRAPPER = /^(?:list item|mission step) \d+ of \d+ \(run \w+\)\.\s*/i;

/** A request with its particulars removed: file names and paths, quoted text, addresses and long numbers become placeholders. */
export function generalizeRequest(text: string): string {
  return String(text ?? '')
    .replace(WRAPPER, '')
    // A quote opens after a space and closes before one: the apostrophes of "don't ... can't" are not quotation marks.
    .replace(/(^|[\s(:=])["“”'‘’`][^"“”`\n]{1,200}?["“”'‘’`](?![\p{L}\p{N}])/gu, '$1 <text> ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' <address> ')
    .replace(/https?:\/\/\S+/gi, ' <link> ')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])[^\s"'<>|*?]+/g, ' <file> ')
    .replace(/[^\s"'<>|*?\\/:]+\.[A-Za-z0-9]{1,8}\b/g, ' <file> ')
    .replace(/\b\d{3,}\b/g, ' <n> ')
    .replace(/\s+/g, ' ').trim();
}

/** The words that say what kind of job it is. Letters only: an id, a key or a code never gets in. */
export function jobWords(text: string, max = 40): string[] {
  const words = generalizeRequest(text).replace(/<[a-z]+>/g, ' ').toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return [...new Set(words.filter((w) => /^\p{L}{3,20}$/u.test(w) && !FILLER.has(w)).map(stem))].slice(0, max);
}

/** How alike two jobs are: the share of the longer one's words that the other has too. */
export function likeness(a: readonly string[], b: readonly string[]): number {
  const other = new Set(b);
  const shared = a.filter((w) => other.has(w)).length;
  return shared < MIN_SHARED ? 0 : shared / Math.max(a.length, b.length);
}
const MIN_SHARED = 3;
/** From here on it is the same job. In the recorded turns every pair from 0.6 up was; the first wrong one stood at 0.5. */
export const SAME_JOB = 0.6;

/** The best likeness of a request to any of the jobs a procedure worked for. */
export function bestLikeness(words: readonly string[], jobs: ReadonlyArray<readonly string[]>): number {
  return jobs.reduce((best, job) => Math.max(best, likeness(words, job)), 0);
}

/** The words that name a subject: a path, a number and everyday words say nothing about which job it is. */
const significant = (text: string): string[] => jobWords(text).filter((w) => !GENERIC.has(w));

const wordsOf = (skill: Pick<SkillManifest, 'name' | 'description' | 'tags' | 'intents'>) => significant([skill.name, skill.description, ...skill.tags, ...skill.intents].join(' '));
/** Words a skill shares with the request, for the order of the index. */
export function sharedWords(skill: Pick<SkillManifest, 'name' | 'description' | 'tags' | 'intents'>, words: ReadonlySet<string>): number {
  return wordsOf(skill).filter((w) => words.has(w)).length;
}

/** Several jobs in one message, one per numbered line: no single skill is asked for. */
const SEVERAL_JOBS = /(?:^[ \t]*\d{1,2}[.)][ \t]+\S.*$[\s\S]*?){3}/m;

/**
 * Whether Core opens the skill itself. A skill says when: with trigger phrases (`intents`: every word of one phrase is in the request)
 * or with `min-tags` (that many of its subjects, one of them more than an everyday word). One that says neither goes by its name: half of the name's own words, and three of
 * its words in all (or half of them, when it says little about itself).
 */
export function plainlyAsksFor(skill: Pick<SkillManifest, 'name' | 'description' | 'tags' | 'intents' | 'minTags' | 'excludes'>, request: string): boolean {
  const words = new Set(jobWords(request, 400));
  const holds = (phrase: string) => { const w = jobWords(phrase); return w.length >= 2 && w.every((x) => words.has(x)); };
  if (SEVERAL_JOBS.test(request) || skill.excludes?.some(holds)) return false;
  if (skill.minTags) {
    const subjects = jobWords(skill.tags.join(' ')).filter((w) => words.has(w));
    return subjects.length >= skill.minTags && subjects.some((w) => !GENERIC.has(w));
  }
  if (skill.intents.length) return skill.intents.some(holds);
  const name = significant(skill.name); const named = name.filter((w) => words.has(w)).length;
  const shared = sharedWords(skill, words);
  return named > 0 && named * 2 >= name.length && shared >= 2 && (shared >= 3 || shared * 2 >= wordsOf(skill).length);
}
