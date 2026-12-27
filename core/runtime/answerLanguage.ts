/**
 * "Bitte antworte mir ab jetzt immer auf Deutsch." got "Alles klar!", and the next question, written in English, was answered in English
 * (packaged app, 27 Dec 2026): the model follows the language of the message in front of it. The wish is read from the talk and told each turn.
 */
const NAMES: ReadonlyArray<[RegExp, string]> = [
  [/(?<!\p{L})(?:german|deutsch|deutsche[mr]?)(?!\p{L})/iu, 'German'], [/(?<!\p{L})(?:english|englisch)(?!\p{L})/iu, 'English'], [/(?<!\p{L})(?:spanish|spanisch|español)(?!\p{L})/iu, 'Spanish'],
  [/(?<!\p{L})(?:french|französisch|français)(?!\p{L})/iu, 'French'], [/(?<!\p{L})(?:italian|italienisch|italiano)(?!\p{L})/iu, 'Italian'], [/(?<!\p{L})(?:portuguese|portugiesisch|português)(?!\p{L})/iu, 'Portuguese'],
  [/(?<!\p{L})(?:hindi)(?!\p{L})/iu, 'Hindi'], [/(?<!\p{L})(?:turkish|türkisch|türkçe)(?!\p{L})/iu, 'Turkish'], [/(?<!\p{L})(?:polish|polnisch|polski)(?!\p{L})/iu, 'Polish'], [/(?<!\p{L})(?:dutch|niederländisch|nederlands)(?!\p{L})/iu, 'Dutch'],
];
const SPEAK = /(?<!\p{L})(?:answer|reply|respond|write|speak|talk|continue|antworte\p{L}*|schreib\p{L}*|sprich|red(?:e|en)|sprechen|mach\p{L}*\s+weiter)(?!\p{L})/iu;
/** For good, not for this one text ("write the letter in German"). */
const LASTING = /(?<!\p{L})(?:from now on|always|only|every time|going forward|to me|with me|ab (?:jetzt|sofort|heute)|von (?:jetzt|nun) an|immer|künftig|nur(?: noch)?|mit mir|mir)(?!\p{L})/iu;
/** A text to be made, or a text that is quoted, is not how to talk with the person. */
const A_TEXT = /(?<!\p{L})(?:letter|mail|email|e-mail|document|file|text|story|poem|summary|note|post|brief|dokument|datei|geschichte|gedicht|zusammenfassung|notiz|nachricht|message)(?!\p{L})/iu;

function wishIn(message: string): string | null {
  for (const sentence of message.split(/(?<=[.!?])\s+|\n+/).reverse()) {
    if (sentence.length > 200 || !SPEAK.test(sentence) || !LASTING.test(sentence) || A_TEXT.test(sentence) || /["“„»]/.test(sentence)) continue;
    // "Stop answering in English, only German please": the one that is wanted stands without a "not" or "stop" before it.
    const wanted = NAMES.flatMap(([re, name]) => { const m = re.exec(sentence); return m && !/(?:stop|not|don't|instead of|statt|nicht|kein\p{L}*)(?:\s+\p{L}+){0,3}\s*$/iu.test(sentence.slice(0, m.index)) ? [name] : []; });
    if (wanted.length === 1) return wanted[0];
  }
  return null;
}

/** The fact for the turn, or null. `messages`: what the person wrote in this talk, oldest first, with the one of now. The latest wish counts. */
export function answerLanguageNote(messages: readonly string[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const language = wishIn(messages[i]);
    if (language) return `LANGUAGE OF YOUR ANSWERS: ${language}. The person asked for it in this conversation, for every answer, whatever language they or a source write in. A text they want in another language is written in that one.`;
  }
  return null;
}
