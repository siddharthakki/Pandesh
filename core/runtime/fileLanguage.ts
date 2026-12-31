/**
 * A file in another language than the request. "Read each of the 74 documents and write a note for it", asked in English: one of the documents was
 * German, and all the notes came out in German (packaged app, 27 Dec 2026). The text goes back once before it is written; when the model
 * writes the same file in the same language again, it means it, and nothing is said any more in this turn.
 * A file that is there keeps its language: "make the letter nicer" had turned an English letter into a German one (31 December 2026).
 */
type Language = 'German' | 'English';
const DE = /(?<!\p{L})(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|eines|und|oder|ist|sind|war|mit|von|vom|für|auf|im|zu|zum|zur|nicht|als|auch|wird|werden|wurde|bei|nach|über|aus|sich|kein|keine|noch|aber|wenn|dass|sie|ich|wir)(?!\p{L})/giu;
const EN = /(?<!\p{L})(?:the|a|an|and|or|is|are|were|with|of|for|on|to|not|as|will|be|by|at|from|it|its|this|that|which|no|but|when|if|they|we|i|you|has|have)(?!\p{L})/giu;

/** Null when it is short, mixed or something else. */
export function proseLanguage(text: string): Language | null {
  const prose = text.replace(/```[\s\S]*?```|`[^`]*`|https?:\/\/\S+/g, ' '); const words = prose.match(/\p{L}+/gu)?.length ?? 0;
  if (words < 25) return null;
  const de = prose.match(DE)?.length ?? 0; const en = prose.match(EN)?.length ?? 0;
  if (Math.max(de, en) < words * 0.12 || Math.min(de, en) * 3 > Math.max(de, en)) return null;
  return de > en ? 'German' : 'English';
}

/** The request speaks of a language, of a translation, or of a text for somebody: then the model decides. */
const LANGUAGE_NAMED = /(?<!\p{L})(?:german|english|deutsch\w*|englisch\w*|french|spanish|language|sprache|bilingual|zweisprachig|translat\w*|übersetz\w*|same (?:text|words)|copy|kopier\w*|abschreib\w*)(?!\p{L})/iu;
/** Said of the answer itself. In a long order "in German and in English" tells how the thing is to be, not how to speak to the person (29 December 2026). */
const ANSWER_IN = /(?<!\p{L})(?:answer|reply|respond|report|tell me|explain|talk|speak|antwort\w*|bericht\w*|sag\w* mir|erklär\w*|sprich|schreib\w* mir)(?!\p{L})[^.!?\n]{0,40}?(?<!\p{L})(?:german|english|deutsch|englisch|french|spanish)(?!\p{L})/iu;
const LONG_ORDER_WORDS = 120;
const languageOpen = (request: string): boolean => (request.trim().split(/\s+/).length >= LONG_ORDER_WORDS ? ANSWER_IN : LANGUAGE_NAMED).test(request);
/** More English than German words in it: a line that Core or a program wrote below a German text. */
export const isEnglishLine = (line: string): boolean => { const en = line.match(EN)?.length ?? 0; return en >= 2 && en > (line.match(DE)?.length ?? 0); };
const FOR_SOMEBODY = /(?<!\p{L})(?:write|draft|compose|send|prepare|schreib\w*|verfass\w*|entw\w*|formulier\w*|antworte\w*)(?!\p{L})[^.!?\n]{0,40}?(?<!\p{L})(?:repl(?:y|ies)|answers?|letters?|e?-?mails?|messages?|antwort\w*|briefe?|nachricht\w*|bewerbung\w*|cover)(?!\p{L})/iu;

export class FileLanguage {
  private readonly returned = new Set<string>();
  private meant = false;
  /** The languages the turn read, one for each text. */
  constructor(private readonly request: string, private readonly read: () => string[]) {}

  /** The same for a file that is there and gets a new text: its own language counts, not the one of the request. */
  changed(file: string, before: string, content: string): string | null {
    if (this.meant || this.returned.size >= 12 || !/\.(?:md|txt)$/i.test(file) || LANGUAGE_NAMED.test(this.request)) return null;
    const was = proseLanguage(before); const is = proseLanguage(content);
    if (!was || !is || was === is) return null;
    const key = file.toLowerCase(); if (this.returned.has(key)) { this.meant = true; return null; }
    this.returned.add(key);
    return `NOT WRITTEN yet: this file is in ${was}, and the new text is in ${is}. Nobody asked for another language, so write it in ${was}. Only if it is meant to be in ${is}, call write_file again with the same text.`;
  }

  /** What to tell the model instead of writing the file, or null. */
  other(file: string, content: string): string | null {
    if (this.meant || this.returned.size >= 12 || !/\.(?:md|txt)$/i.test(file) || LANGUAGE_NAMED.test(this.request) || FOR_SOMEBODY.test(this.request)) return null;
    const asked = requestLanguage(this.request); const is = proseLanguage(content);
    if (!asked || !is || asked === is) return null;
    const sources = this.read().map(proseLanguage).filter(Boolean);
    if (sources.length && sources.filter((l) => l === is).length * 2 > sources.length) return null;
    const key = file.toLowerCase(); if (this.returned.has(key)) { this.meant = true; return null; }
    this.returned.add(key);
    return `NOT WRITTEN yet: the person asked in ${asked}, and this text is in ${is}. Write it in ${asked} (names, titles and quotes stay as they are), and the other files as well. Only if it is meant to be in ${is}, call write_file again with the same text.`;
  }
}

/** A request is often short; one clear sentence is enough. */
function requestLanguage(request: string): Language | null {
  const de = request.match(DE)?.length ?? 0; const en = request.match(EN)?.length ?? 0;
  return en >= 3 && en > de * 3 ? 'English' : de >= 3 && de > en * 3 ? 'German' : null;
}

const MONTH_NUM: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  januar: 1, februar: 2, märz: 3, mai: 5, juni: 6, juli: 7, oktober: 10, dezember: 12,
};
const MONTH_WORD = Object.keys(MONTH_NUM).join('|');
/** A date is written with every digit in one language and with the month as a word in the other ("21.07.2026" ↔ "21 July 2026" ↔ "21. Juli 2026"). */
const DATE_DIGITS = /\b(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/g;
const DATE_WORDS = new RegExp(`\\b(\\d{1,2})\\.?\\s+(${MONTH_WORD})\\b\\s+(\\d{4})\\b|\\b(${MONTH_WORD})\\b\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'giu');

/** The figures of a text, a date as one: it may be written the way of its language, but its day, month and year must be the same. */
const figures = (s: string): string => {
  const dates: string[] = [];
  const rest = s
    .replace(DATE_WORDS, (_match: string, ...g: Array<string | undefined>) => {
      const [d1, w1, y1, w2, d2, y2] = g;
      dates.push(`@${+(d1 ?? d2!)}.${MONTH_NUM[(w1 ?? w2)!.toLowerCase()]}.${+(y1 ?? y2!)}`);
      return ' ';
    })
    .replace(DATE_DIGITS, (_match: string, d: string, m: string, y: string) => {
      dates.push(`@${+d}.${+m}.${+y}`);
      return ' ';
    });
  return [...(rest.match(/\d+/g) ?? []), ...dates].sort().join(' ');
};
/** An answer in the other language than the question is written once more in theirs; taken only when every figure and every name in code marks is still in it. */
export async function inTheirLanguage(ask: (system: string, user: string, maxTokens: number) => Promise<string | null>, request: string, reply: string): Promise<string | null> {
  if (languageOpen(request) || FOR_SOMEBODY.test(request) || reply.length > 6_000) return null;
  const asked = requestLanguage(request); const is = proseLanguage(reply);
  if (!asked || !is || asked === is) return null;
  const said = (await ask(`You translate from ${is} into ${asked}. Every sentence of your output is in ${asked}. Same content, same order, same markdown; file names, paths, code between backticks and numbers stay as they are. Only the translation, no remark.`, `Translate into ${asked}:\n\n${reply}`, 2_500))?.trim().replace(/^translat[^\n:]{0,30}:\s*\n+/i, '');
  if (!said || proseLanguage(said) !== asked || said.length < reply.length * 0.5 || said.length > reply.length * 1.8 || figures(said) !== figures(reply)) return null;
  return (reply.match(/`[^`\n]+`/g) ?? []).every((c) => said.includes(c)) ? said : null;
}
