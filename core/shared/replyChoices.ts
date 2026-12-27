/**
 * Answers to tap under a question. A reply that ends with a question may carry its few likely answers as the very last line,
 * ">> Keep both | Delete the old one". That line is never shown: the person sees buttons, and a tap sends the words as their message.
 * Nothing waits for the tap; typing something else is as good, and a restart loses nothing.
 */
export const REPLY_CHOICES_EVENT = 'reply_choices';
const MAX_CHOICES = 4;
const MAX_CHARS = 90;
/** On its own line, or right behind the question it belongs to. */
const LINE = /(?:^|\n|(?<=[?!.:)*"”])(?=[ \t]+>>[^\n]*\|))[ \t]*>>[ \t]*([^\n]+?)[ \t]*$/;

/** The reply without its line of answers, and the answers. Answers that make no buttons (too long, too many) stand in the reply as a list; the line itself is never shown. */
export function takeChoices(reply: string): { text: string; choices: string[] } {
  const whole = String(reply ?? '').trimEnd();
  const m = LINE.exec(whole);
  if (!m) return { text: reply, choices: [] };
  const choices = [...new Set(m[1].split('|').map((c) => c.replace(/^[\s*_`"“„]+|[\s*_`"”“]+$/g, '')).filter(Boolean))];
  const text = whole.slice(0, m.index).trimEnd();
  if (!text || !m[1].includes('|') || choices.length < 2) return { text: reply, choices: [] };
  if (choices.length > MAX_CHOICES || choices.some((c) => c.length > MAX_CHARS || /https?:|[<>]/.test(c))) return { text: `${text}\n\n${choices.map((c) => `- ${c}`).join('\n')}`, choices: [] };
  return { text, choices };
}

/** While a reply is still being written: the line of answers, or its beginning, is not shown. */
export const withoutChoicesLine = (partial: string): string => partial.replace(/(?:\n[ \t]*>>?|(?<=[?!.:)*"”])[ \t]+>>?(?=[^\n]*\||[ \t]*$))[^\n]*$/, '');
