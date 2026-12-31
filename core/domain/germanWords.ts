/**
 * Odd words in German. A model that was made small enough for one graphics card slips now and then in a long German text: an English word in
 * the middle ("financially"), or one that does not exist ("Wahlstättenwahl"). 31 in six texts of 2,800 words together, 12 at the calmest
 * setting (Qwen4 35B at three bits, 29 Dec 2026). The dictionary finds them, the model says which word belongs there, and only a word that
 * the dictionary knows is put in its place. Nothing else in the text is touched.
 */

const COMMON = /^(?:der|die|das|und|ist|sind|nicht|ich|du|sie|wir|es|ein|eine|einen|einem|einer|mit|für|auf|den|dem|des|zu|von|im|in|am|an|auch|sich|wie|oder|aber|wenn|dass|hat|haben|wird|werden|kann|noch|bei|nach|aus|um|so)$/;
/** A text longer than a small book is data, and is not looked at. */
export const MAX_PROOF_CHARS = 200_000;
/** Shorter texts are read in a moment, and a slip in them is rare. */
export const MIN_GERMAN_WORDS = 40;

/** The text without what is no language: code, links, addresses, paths, file names, marks of a list or table. Same length, so places stay. */
export function onlyProse(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  return text.replace(/```[\s\S]*?(?:```|$)/g, blank).replace(/`[^`\n]*`/g, blank).replace(/\]\([^()\n]*\)/g, blank).replace(/(?:https?:\/\/|www\.)\S+/gi, blank)
    .replace(/(?<!\S)[^\s@]+@\S+/g, blank).replace(/(?:[A-Za-z]:)?[\\/][^\s<>"|]+/g, blank).replace(/(?<![\w-])[\w-]+\.[a-z]{2,5}\b/gi, blank).replace(/<[^<>\n]+>/g, blank).replace(/[*_#>|~\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ');
}

export function isLongGerman(text: string): boolean {
  if (text.length > MAX_PROOF_CHARS) return false;
  const words = onlyProse(text).toLowerCase().match(/\p{L}+/gu) ?? [];
  return words.length >= MIN_GERMAN_WORDS && speaksGerman(words);
}
/** "in", "am" and "so" are English too: a few of them make no German text. */
const speaksGerman = (words: readonly string[]): boolean => words.filter((w) => COMMON.test(w)).length / words.length > 0.14 && words.filter((w) => /^(?:der|die|das|und|ist|nicht|ich|sie|wir|ein|eine|mit|für|auf|den|dem|zu|von|im|bitte|wie|kann|mir)$/.test(w)).length >= Math.min(2, words.length / 6);

/** Written in German, however short. */
export function isGermanText(text: string): boolean { const words = onlyProse(text).toLowerCase().match(/\p{L}+/gu) ?? []; return words.length > 0 && speaksGerman(words); }

/**
 * How a model on this PC picks its words in German. At the maker's setting for thinking (temperature 1) four texts of 1,966 words had 27 odd
 * ones, at this setting 7 in 1,848 (Qwen4 35B, 29 Dec 2026). Other languages and code keep the setting of the maker.
 */
export const CALM_WORDS = { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0.05 } as const;

/** Of the words the dictionary does not know, those worth a question: not a word of the person, no short form, no number. */
export function oddWords(unknown: readonly string[], personWrote: string): string[] {
  const own = new Set((personWrote.toLowerCase().match(/\p{L}+/gu) ?? []));
  return [...new Set(unknown.map((w) => w.trim()))].filter((w) => /^\p{L}[\p{L}-]{2,}$/u.test(w) && !own.has(w.toLowerCase()) && w !== w.toUpperCase()).slice(0, 40);
}

const bounded = (word: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}-])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}-])`, 'gu');

/** What the model is asked: each word with the sentence it stands in. */
export function oddWordsPrompt(text: string, words: readonly string[]): string {
  const sentences = text.split(/(?<=[.!?:])\s+|\n+/); const lines = words.map((w) => `- ${w}: ${(sentences.find((s) => bounded(w).test(s)) ?? '').replace(/\s+/g, ' ').trim().slice(0, 260)}`);
  return `These words of a German text are not in the dictionary. Each is given with its sentence.\n${lines.join('\n')}\n\nSome are right all the same: names, brands, rare or put-together words, words of children's stories. Leave those out. For a word that is English or does not exist, give the German word that belongs in the sentence, in the form that fits (case, number, ending, capital letter).\nAnswer with JSON only: {"wrong word": "right word"}. {} when all are right.`;
}

/** The answer of the model as pairs. Anything that is not one of the asked words with one to three plain words is left out. */
export function readPairs(answer: string, words: readonly string[]): Array<[string, string]> {
  const from = answer.indexOf('{'); const to = answer.lastIndexOf('}'); if (from < 0 || to < from) return [];
  let parsed: unknown; try { parsed = JSON.parse(answer.slice(from, to + 1)); } catch { return []; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const asked = new Set(words);
  return Object.entries(parsed as Record<string, unknown>).flatMap(([wrong, right]): Array<[string, string]> => {
    if (typeof right !== 'string' || !asked.has(wrong)) return []; const r = right.trim();
    return r && r !== wrong && /^\p{L}[\p{L}-]*(?: \p{L}[\p{L}-]*){0,2}$/u.test(r) ? [[wrong, r]] : [];
  });
}

/** Tools that write a text for people. The words in it are looked at before it is written, and before a card shows it. */
export const WRITES_TEXT = /^(?:create_office_document|export_document_pdf|office_app_edit|gmail_create_draft|gmail_send|create_note|write_file)$/;
const NO_TEXT = /(?:path|file|output|folder|^to$|^cc$|^bcc$|^id$|url|template|format|style|formula|^type$|^op$|^kind$|^app$|^action$|^mode$|^align$|^color$|^font$|^sheet$|^cell$|^range$)/i;
/** A word of command, whatever its name in the call: "paragraph" had become "Paragraph" and "add_paragraph" "hinzufügen_Absatz", so no German letter got into Word (31 December 2026). */
const COMMAND = /^[a-z]+(?:_[a-z]+)+$/i;

/** Every text inside the arguments of a tool, or [] where it is no text for people (code, a page, a table of data). */
export function textsIn(tool: string, args: unknown): string[] {
  if (!WRITES_TEXT.test(tool)) return [];
  const target = String((args as Record<string, unknown> | null)?.filePath ?? (args as Record<string, unknown> | null)?.path ?? '');
  if (tool === 'write_file' && !/\.(?:md|txt)$/i.test(target)) return [];
  const out: string[] = []; mapTexts(args, (t) => { out.push(t); return t; }); return out;
}
export function mapTexts<T>(value: T, change: (text: string) => string, key = ''): T {
  if (typeof value === 'string') return (NO_TEXT.test(key) || COMMAND.test(value) ? value : change(value)) as T;
  if (Array.isArray(value)) return value.map((v) => mapTexts(v, change, key)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, change, k)])) as T;
  return value;
}

/** The text with the right words in place, everywhere but in code, links and names of files. */
export function putRight(text: string, pairs: ReadonlyArray<readonly [string, string]>): string {
  let out = text;
  for (const [wrong, right] of pairs) { const prose = onlyProse(out); let shift = 0; for (const m of prose.matchAll(bounded(wrong))) { const at = m.index! + shift; out = out.slice(0, at) + right + out.slice(at + wrong.length); shift += right.length - wrong.length; } }
  return out;
}
