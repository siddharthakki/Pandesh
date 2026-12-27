/**
 * "For meeting notes I only want three bullet points, next time as well." The reply said "short format from now on" and nothing had been
 * stored: the next chat knew nothing of it (27 Dec 2026, one of five corrections). A promise for later is kept by a record, not by a
 * sentence. When the person said how they want something in general, or the reply promises it, and the model stored nothing, the loaded
 * model words the wish once and Core stores it through the same tool, with the same rules, as the model would have.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';

/** Said in general, not about this one text. */
const IN_GENERAL = /(?<!\p{L})(?:always|never|every\s+time|next\s+time|from\s+now\s+on|in\s+(?:the\s+)?future|going\s+forward|whenever\s+(?:i|you)|by\s+default|i\s+(?:usually|only|prefer|hate|can'?t|cannot|don'?t)\s+(?:want|eat|drink|like|read|use|have|do|write)?|i'?m\s+(?:allergic|vegan|vegetarian)|immer|nie|niemals|jedes\s+mal|nächste[ns]?\s+mal|ab\s+(?:jetzt|sofort)|von\s+jetzt\s+an|künftig|in\s+zukunft|grundsätzlich|ich\s+(?:esse|trinke|mag|vertrage|hasse|bevorzuge|will|möchte|schreibe?|benutze|nutze)\s+(?:\p{L}+\s+){0,3}?(?:kein\p{L}*|nicht|nur|lieber))(?!\p{L})/iu;
/** The reply says that it will hold later on. */
const PROMISES = /(?<!\p{L})(?:from\s+now\s+on|going\s+forward|next\s+time|in\s+(?:the\s+)?future|for\s+(?:any\s+)?future|i'?ll\s+(?:keep|remember|always|stick|use\s+(?:this|that))|noted|gemerkt|merke?\s+ich\s+mir|ab\s+(?:jetzt|sofort)|künftig|in\s+zukunft|nächste[ns]?\s+mal|beim\s+nächsten\s+mal)(?!\p{L})/iu;
/** Something to run by itself has its own records: a reminder, a schedule, a rule for mail. */
const RUNS_BY_ITSELF = /(?<!\p{L})(?:remind|reminder|schedule|every\s+(?:day|morning|evening|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hour)|erinner\p{L}*|jeden\s+(?:tag|morgen|abend|monat|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|täglich|wöchentlich|monatlich)(?!\p{L})/iu;

export function mayHoldLater(message: string, reply: string): boolean {
  const m = message.trim();
  if (!m || m.length > 700 || RUNS_BY_ITSELF.test(m)) return false;
  if (IN_GENERAL.test(m)) return !/\?\s*$/.test(m);
  // A promise in the last or first lines of the reply; the text of a letter in between promises for somebody else.
  const parts = reply.trim().split(/\n\s*\n/);
  return PROMISES.test(`${parts[0] ?? ''}\n${parts.length > 1 ? parts[parts.length - 1] : ''}`);
}

export interface LastingWish { about: string; rule: string }

const SYSTEM = 'You read one message a person wrote to their assistant, and what it was about. Decide whether it says how the person wants something in general, for later replies too, or a lasting fact about them (what they cannot eat, what they use, how they sign). '
  + 'A change to only this one text or answer, a question, a job to do now, and anything about other people is not that. '
  + 'If it is: "about" names the kind of thing in one to four words (for example: cost tables, mails to colleagues, distances, recipes), and "rule" says it in one plain sentence as an instruction, in the language of the message, only with what the person said, without this one case\'s names, dates or numbers. If it is not: holds is false and both are empty.';
const SHAPE = {
  type: 'object', additionalProperties: false, required: ['holds', 'about', 'rule'],
  properties: { holds: { type: 'boolean' }, about: { type: 'string', maxLength: 60 }, rule: { type: 'string', maxLength: 240 } },
};

export async function lastingWishOf(deps: AnswerCheckDeps, message: string, before: string): Promise<LastingWish | null> {
  const said = await askLoadedModel({ ...deps, timeoutMs: deps.timeoutMs ?? 10_000 }, [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${before.trim() ? `The person had asked before:\n<<<\n${before.trim().slice(0, 500)}\n>>>\n\n` : ''}Now the person writes:\n<<<\n${message.trim()}\n>>>` },
  ], { maxTokens: 160, format: SHAPE });
  try {
    const { holds, about, rule } = JSON.parse(said ?? '') as { holds?: unknown; about?: unknown; rule?: unknown };
    if (holds !== true || typeof about !== 'string' || typeof rule !== 'string') return null;
    const wish = { about: about.replace(/\s+/g, ' ').trim(), rule: rule.replace(/\s+/g, ' ').trim() };
    // Figures come from the person or not at all.
    const own = new Set(message.match(/\d+/g) ?? []);
    if (wish.about.length < 3 || wish.rule.length < 8 || (wish.rule.match(/\d+/g) ?? []).some((d) => !own.has(d))) return null;
    return wish;
  } catch { return null; }
}
