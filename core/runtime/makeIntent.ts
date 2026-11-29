/**
 * Does a request ask Pandesh to make something outside the chat (a file, an app, an image, a reminder…)? Only then
 * can a turn end "with nothing built" and be handed to a stronger model.
 *
 * The verb alone is not enough: "Write a haiku about autumn in Ulm" is answered by writing the haiku in the reply.
 * Build 165 counted it as an unbuilt file, escalated twice and a 27B model tried to save haiku_autumn_ulm.txt
 * (owner test, 2026-11-12).
 */
const MAKE_VERB = /\b(?:build|create|make|write|generate|draft|fix|add|delete|install|organi[sz]e|save|open)\b/i;

/** Things that are written in the reply itself. */
const TEXT_FORM = /\b(?:haiku|poem|poetry|limerick|verse|lyrics|song|rhyme|story|joke|riddle|summary|paragraph|sentence|essay|email|e-mail|message|reply|answer|letter|note to|tweet|post|caption|description|bio|slogan|tagline|title|headline|outline|list|explanation|definition|translation|recipe|toast|speech|wish|greeting|quote|example|flashcard|quiz|minutes|checklist|plan|itinerary|faq|agenda|template|brief|calendar|video script|question|meta|seo|unit test|snippet|regex|one-liner|formula|sql|query|queries|matrix|comparison|layout|speaker note|idea)s?\b/i;

/** Signs that the result must exist outside the chat. */
const ARTIFACT = /\b(?:file|folder|directory|document|docx?|pdf|spreadsheet|xlsx?|csv|slides?|deck|app|application|website|web\s*page|page|script|program|code|project|repo(?:sitory)?|widget|dashboard|component|function|image|picture|photo|video|reminder|task|event|calendar|label|filter|draft in|gmail|send|save|install|delete|fix|organi[sz]e|open)\b|\.[a-z0-9]{1,5}\b/i;

/** "Add up the Amount column", "add these together": arithmetic, answered in the reply. Not "add a file". */
const ARITHMETIC_ADD = /\badd(?:ing)?\s+(?:up|together)\b|\badd\s+(?:up\s+)?(?:the\s+|all\s+|these\s+|those\s+)?(?:numbers?|figures?|amounts?|totals?|values?|column|rows?)\b/gi;

/** "Don't send anything", "without saving it": a refusal of the action is not a request for it (live 2026-11-29: a drafted out-of-office reply was replaced by a NOT DONE message because "send" appeared in the refusal). */
const NEGATED_ACTION = /\b(?:do\s*not|don'?t|dont|never|without|no need to|not to)\s+(?:\w+\s+){0,2}?(?:send|sending|save|saving|create|creating|write|writing|open|opening|install|installing|build|building|make|making|post|posting|delete|deleting|add|adding|book|booking|schedule|scheduling|change|changing|touch)\b[^.!?\n]*/gi;

/** "Save 6000 euros", "save money": saving in the financial sense is not saving a file. */
const SAVE_MONEY = /\bsav(?:e|ing)\s+(?:up\s+)?(?:[0-9€$£]|money|time|energy|costs?|up\b)/gi;

const STRONG_ARTIFACT = /\b(?:files?|folders?|directory|pdf|docx?|xlsx?|csv|pptx?|spreadsheet|save|saved|send|sent|install|reminders?|calendar event|gmail|desktop|download|export|html|\.\w{2,4})\b/i;

export function asksToMakeSomething(requestText: string): boolean {
  // "Add up the Amount column in expenses.csv and tell me the total" was counted as an unbuilt file: a correct answer was
  // reported as not done and handed to a stronger model twice (everyday tasks, 2026-11-24).
  const text = String(requestText ?? '').replace(ARITHMETIC_ADD, ' sum ').replace(NEGATED_ACTION, ' ').replace(SAVE_MONEY, ' ');
  if (!MAKE_VERB.test(text)) return false;
  // "Draft only", "wording only": the text itself is the whole request.
  if (/\b(?:draft|text|wording|outline)\s+only\b/i.test(text) && !STRONG_ARTIFACT.test(text)) return false;
  // "Write a haiku / a poem / an email text" without anything that must be saved or sent is a chat answer.
  if (TEXT_FORM.test(text) && !ARTIFACT.test(text)) return false;
  // Weak artifact words ("page", "project", "code") do not make "Write SEO title and meta description for a page about X"
  // a file request (live 2026-11-29: the answer was replaced by NOT DONE); only a named file, save or delivery does.
  if (TEXT_FORM.test(text) && /\b(?:write|draft|compose|outline|prepare)\b/i.test(text) && !STRONG_ARTIFACT.test(text)) return false;
  // Writing the text of anything (an invoice, a blog intro) is a chat answer unless something real is to be built or saved
  // (bulk run 2026-11-29: "Write the text of an invoice ..." and a blog intro were reported as not done).
  if (/^\s*(?:please\s+|can you\s+|could you\s+)?(?:write|draft|compose|outline)\b/i.test(text) && !STRONG_ARTIFACT.test(text) && !/\b(?:script|program|app|application|website|web\s*page|widget|dashboard|component|plugin|extension|macro|function|class|module)\b/i.test(text)) return false;
  return true;
}

/**
 * A multi-step word problem or logic puzzle. Measured 2026-11-29 on the installed models (same prompt, repeated): with "answer with
 * just the number" Gemma 26B, Gemma 12B and Qwen 27B all gave a wrong number first (19, 35, 15, 29) in 8 of 9 runs; told to work
 * through the steps first and give the number last, Gemma 26B was right 3 of 3. So this is answered by an instruction, not a bigger model.
 */
export function needsStepwiseWorking(text: string): boolean {
  const t = String(text ?? '');
  if (t.length > 600) return false;
  if (/\b(?:all but \d+|(?:twice|half|three times|double|triple) as many|riddle|logic puzzle|brain ?teaser)\b/i.test(t)) return true;
  const numbers = t.match(/\b\d+(?:[.,]\d+)?\b/g) ?? [];
  return numbers.length >= 2 && /\b(?:how (?:many|much|long|old)|what is the (?:total|remaining|difference))\b/i.test(t) && /\b(?:then|after|remaining|left|more than|less than|each|per|in total|altogether)\b/i.test(t);
}

/** A request for text in the reply (draft, outline, plan, design, describe...) with nothing to save, send or schedule. */
export function isChatTextRequest(text: string): boolean {
  const t = String(text ?? '');
  return !asksToMakeSomething(t) && /^\s*(?:please\s+|can you\s+|could you\s+)?(?:write|draft|make|create|generate|prepare|outline|compose|turn|design|plan|describe|brainstorm|suggest|give me|list|explain|rewrite|translate|summari[sz]e|tell me|how (?:do|can|should|would)|what should)\b/i.test(t);
}

/** The user wants only text in the reply: a draft/suggestion/plan, or an explicit "don't send/create/save anything". */
export function asksForTextOnly(text: string): boolean {
  const t = String(text ?? '');
  return isChatTextRequest(t) || new RegExp(NEGATED_ACTION.source, 'i').test(t) || /\b(?:draft|text|wording|outline)\s+only\b/i.test(t);
}
