/**
 * A German recipe went on in English from its second step (packaged app, 27 Dec 2026): the local model slides over when it writes a list it
 * knows from English pages. The lines that slid are put into the language of the answer by the same model, line for line, and only when each
 * keeps its figures. Nothing else of the answer is touched; in any doubt it stays.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';

/** The person wants English in it, or writes about words of it. */
const ENGLISH_WANTED = /\b(?:englisch\w*|english|übersetz\w*|translat\w*|zweisprachig|bilingual)\b/i;
const GERMAN = /(?<!\p{L})(?:ich|du|wir|ihr|sie|es|und|oder|nicht|mit|nach|für|von|vom|zu|zum|zur|im|am|auf|aus|bei|bis|dann|der|die|das|den|dem|des|ein|eine[nmrs]?|ist|sind|wird|werden|kann|was|wie|wo|wann|warum|wer|heute|morgen|gibt|mir|mich|mein\p{L}*|dein\p{L}*|noch|auch|wenn|etwas|ca|am\s+besten|kochen|geben|braten|machen)(?!\p{L})|[äöüß]/giu;
const ENGLISH = /(?<!\p{L})(?:the|and|or|of|to|with|for|from|into|until|then|it|it's|its|is|are|you|your|a|an|about|add|while|when|if|too|this|that|on|at|by|well|total|enjoy|fresh|before|after|let|cook|mix|serve)(?!\p{L})/giu;
const hits = (s: string, of: RegExp) => s.match(of)?.length ?? 0;
/** Counted on many small words: a line of a recipe has few of them. */
const languageOf = (s: string): 'de' | 'en' | null => { const de = hits(s, GERMAN); const en = hits(s, ENGLISH); return de > en ? 'de' : en >= 2 && en > de * 2 ? 'en' : null; };
const words = (s: string) => s.match(/\p{L}+/gu)?.length ?? 0;
/** A quotation, a link or code may be English in a German answer. */
const QUOTED = /https?:|`|^\s*(?:[-*]|\d+\.)?\s*[>"“„»]/;
const LINES = { type: 'object', additionalProperties: false, required: ['lines'], properties: { lines: { type: 'array', items: { type: 'string' } } } };
const figures = (s: string) => (s.match(/\d+/g) ?? []).join(' ');

/** The lines that slid into English, by their place; empty when the answer is of one piece. */
export function slidIntoEnglish(message: string, reply: string): number[] {
  if (languageOf(message) !== 'de' || ENGLISH_WANTED.test(message) || reply.includes('```')) return [];
  const lines = reply.split('\n');
  const german = lines.filter((l) => words(l) >= 4 && languageOf(l) === 'de').length;
  const english = lines.map((l, i) => ({ l, i })).filter(({ l }) => words(l) >= 5 && !QUOTED.test(l) && languageOf(l) === 'en').map(({ i }) => i);
  return german >= 2 && english.length && english.length <= 40 ? english : [];
}

/** Letters of another script that nobody asked for ("最长是 3 Minuten am Stück"): the model has read much Chinese. */
const OTHER_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const SCRIPT_WANTED = /\b(?:chines\w*|mandarin|cantonese|japan\w*|kanji|korea\w*|hangul|china|translat\w*|übersetz\w*|character|zeichen)\b/i;
export function strayScript(message: string, reply: string): number[] {
  if (OTHER_SCRIPT.test(message) || SCRIPT_WANTED.test(message) || reply.includes('```')) return [];
  const at = reply.split('\n').map((l, i) => ({ l, i })).filter(({ l }) => OTHER_SCRIPT.test(l) && !/https?:|`/.test(l)).map(({ i }) => i);
  return at.length <= 10 ? at : [];
}

export async function inOneLanguage(deps: AnswerCheckDeps, message: string, reply: string): Promise<{ text: string; lines: number }> {
  const slid = slidIntoEnglish(message, reply);
  const stray = slid.length ? [] : strayScript(message, reply);
  const at = slid.length ? slid : stray;
  if (!at.length) return { text: reply, lines: 0 };
  const lines = reply.split('\n');
  const said = await askLoadedModel({ ...deps, timeoutMs: deps.timeoutMs ?? 20_000 }, [
    { role: 'system', content: stray.length ? 'Some lines of an answer hold a few words in another script by mistake. Give each line again, fully in the language the rest of the line is in, in the same order and the same number. Keep everything else, figures and marks such as "-" and ** exactly.' : 'An answer in German slid into English in some lines. Give each of these lines in natural German, in the same order and the same number. Keep figures, names, list marks such as "2." or "-" and marks such as ** exactly.' },
    { role: 'user', content: JSON.stringify({ lines: at.map((i) => lines[i]) }) },
  ], { maxTokens: Math.min(1_600, 100 + Math.ceil(at.reduce((n, i) => n + lines[i].length, 0) / 2)), format: LINES });
  try {
    const german = (JSON.parse(said ?? '') as { lines: string[] }).lines;
    if (!Array.isArray(german) || german.length !== at.length) return { text: reply, lines: 0 };
    let changed = 0;
    at.forEach((i, k) => { const g = german[k]; if (typeof g === 'string' && g.trim() && !g.includes('\n') && figures(g) === figures(lines[i]) && !OTHER_SCRIPT.test(g) && (stray.length || languageOf(g) !== 'en')) { lines[i] = g; changed += 1; } });
    return { text: lines.join('\n'), lines: changed };
  } catch { return { text: reply, lines: 0 }; }
}
