/**
 * A text for somebody else gets a second look for its language before it is shown. The local model slips in about every third German
 * letter: a word twice in one sentence, an English word in between, a wrong ending (27 Dec 2026; a calmer sampling did not help). Asked
 * afterwards, the same model finds most of them in under a second. It also "corrects" what was right, so no correction is taken on its
 * word: old and new sentence are put to it once more, in both orders, without saying which is which. Any doubt or error: the text stays.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';
import { languageOf } from './careTurn';

const MAX_CHARS = 4_000;
const MAX_SLIPS = 6;

const FIND = 'You proofread. The text was written quickly and may hold slips: a word twice, a word of another language in between, a wrong case or ending, a sentence that is not correct or that no native speaker would write. '
  + 'Go through it sentence by sentence and list every place that may be such a slip: "wrong" is the words exactly as they stand in the text, "right" is the corrected words. Leave style, names, numbers and facts alone. No slips: an empty list.';
const PICK = 'Two versions of one sentence. Which one is correct language, as a careful native speaker would write it? Answer with one letter: A, B, or S when both are correct.';
/** Asked for a bare letter the model often said S for a sentence with a plain mistake; in this form it was right on 22 of 22 pairs. */
const LETTER = { type: 'object', additionalProperties: false, required: ['letter'], properties: { letter: { enum: ['A', 'B', 'S'] } } };
const SLIPS = {
  type: 'object', additionalProperties: false, required: ['slips'],
  properties: { slips: { type: 'array', maxItems: MAX_SLIPS, items: { type: 'object', additionalProperties: false, required: ['wrong', 'right'], properties: { wrong: { type: 'string' }, right: { type: 'string' } } } } },
};

/** English is written without these slips; a text with a longer passage in another language is looked at. */
export function wantsProofreading(text: string): boolean {
  const t = text.trim();
  return t.length >= 40 && t.length <= MAX_CHARS && t.split(/\n+/).some((p) => (p.match(/\p{L}+/gu)?.length ?? 0) >= 5 && languageOf(p) !== 'en');
}

const figures = (s: string) => (s.match(/\d+/g) ?? []).join(' ');
/** Something to fill in, a link, an address or a name of a file is not language. */
const NOT_LANGUAGE = /[[\]{}<>@`]|https?:|\w\.\w{2,4}\b/;

/** Whether this may be a slip of language at all, by the text itself. */
export function plausible(text: string, wrong: string, right: string): boolean {
  if (!wrong.trim() || !right.trim() || wrong === right || !text.includes(wrong)) return false;
  if (figures(wrong) !== figures(right) || NOT_LANGUAGE.test(wrong) || NOT_LANGUAGE.test(right)) return false;
  return right.length <= wrong.length * 1.6 + 20 && right.length >= wrong.length * 0.4;
}

/** The line or sentence around a place, as [start, end]. */
function sentenceAround(text: string, from: number, to: number): [number, number] {
  const before = text.slice(0, from);
  const start = Math.max(before.lastIndexOf('\n') + 1, ...[...before.matchAll(/[.!?]["”“)]?\s+(?=\p{Lu})/gu)].map((m) => m.index + m[0].length), 0);
  const after = /[.!?](?=["”“)]?(?:\s|$))|\n|$/.exec(text.slice(to))!;
  return [start, to + after.index + (after[0] === '\n' ? 0 : after[0].length)];
}

const letter = (said: string | null): string => { try { return String((JSON.parse(said ?? '') as { letter?: unknown }).letter ?? ''); } catch { return ''; } };

/** "euch/euch": the same word offered as a choice between two needs no model. */
const oneOfTwins = (text: string) => text.replace(/(?<![\p{L}\/])(\p{L}{2,})\/\1(?![\p{L}\/])/gu, '$1');

export async function proofread(deps: AnswerCheckDeps, text: string): Promise<{ text: string; corrected: number; found: number }> {
  if (!wantsProofreading(text)) return { text, corrected: 0, found: 0 };
  const clean = oneOfTwins(text);
  const twins = clean === text ? 0 : 1;
  const same = { text: clean, corrected: twins, found: twins };
  const ask = (system: string, user: string, how: { maxTokens?: number; format?: object }) => askLoadedModel({ ...deps, timeoutMs: deps.timeoutMs ?? 8_000 }, [{ role: 'system', content: system }, { role: 'user', content: user }], how);
  let slips: Array<{ wrong: string; right: string }>;
  try { slips = (JSON.parse(await ask(FIND, clean, { maxTokens: 500, format: SLIPS }) ?? '') as { slips: typeof slips }).slips.slice(0, MAX_SLIPS); } catch { return same; }
  const now = { ...same, found: twins + slips.length };
  for (const { wrong, right } of slips) {
    if (typeof wrong !== 'string' || typeof right !== 'string' || !plausible(now.text, wrong, right)) continue;
    const at = now.text.indexOf(wrong);
    const [from, to] = sentenceAround(now.text, at, at + wrong.length);
    const old = now.text.slice(from, to).trim();
    const better = (now.text.slice(from, at) + right + now.text.slice(at + wrong.length, to)).trim();
    const pick = (a: string, b: string) => ask(PICK, `A: ${a}\n\nB: ${b}`, { maxTokens: 16, format: LETTER });
    const [first, second] = (await Promise.all([pick(old, better), pick(better, old)])).map(letter);
    // The new one at least once, the old one never.
    if (first === 'A' || second === 'B' || !(first === 'B' || second === 'A')) continue;
    now.text = now.text.slice(0, at) + right + now.text.slice(at + wrong.length);
    now.corrected += 1;
  }
  return now;
}
