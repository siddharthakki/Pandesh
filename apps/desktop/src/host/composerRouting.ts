/**
 * What a message typed while a task is working should do.
 *
 * - stop:          handled before this (Stop wording acts immediately).
 * - correct:       it changes what the person asked for ("No wait, make it for RTX 5090"). It replaces the wording of
 *                  the latest request: a request still waiting in the queue is edited in place, a run that has not acted
 *                  yet is restarted on the same task with the correction, and a run that already acted is steered
 *                  (never re-run, so no tool action is repeated).
 * - steer:         it adjusts the running task ("also include the totals", "use Berlin time instead"). It is handed to
 *                  that run and the task keeps going.
 * - side_question: an unrelated quick question. It gets its own answer right away, next to the running task, which is
 *                  not stopped and not restarted.
 * - queue:         an order for later ("after that…", "remind me…") or a separate order ("open my mail") that starts after it.
 *
 * What a person says about the running work goes to the model that does it, and the model decides what it changes. Until
 * 26 Dec 2026 a message in doubt was queued: "not the blue one, the green one" came up when the job was over (20 of 36
 * everyday sentences), although the model followed all five corrections of a test once it saw them. Only a message that
 * is plainly another piece of work waits. A standalone question after "no," is still a quick question. Nothing here
 * decides to cancel work.
 */
export type RunningSendRoute = 'correct' | 'steer' | 'side_question' | 'queue';

const CORRECTION_MARKER = /^(?:(?:oh|ok(?:ay)?|hmm+|um+|uh+)[\s,]+)*(?:(?:no|nope|nah)\b[\s,.!-]*(?:(?:wait|sorry|actually|i meant|i mean|hold on)\b[\s,.!-]*)?|(?:wait|hold on)[\s,.!-]+(?=(?:no|sorry|i meant|i mean|make|change|it'?s|that'?s|for)\b)|sorry\b[\s,.!-]*|scratch that\b[\s,.!-]*|never ?mind\b[\s,.!-]*|correction\b[\s,:.!-]*|i meant\b[\s,:.!-]*|i mean\b[\s,:.!-]*|make that\b[\s,:.!-]*|change (?:that|it) to\b[\s,:.!-]*|let me rephrase\b[\s,:.!-]*)/i;
/** A question that does not point back at the request ("no, what is 17 times 23?") is a new question, not a fix. */
const POINTS_BACK = /\b(it|that|this|them|those|instead|rather|mean|meant|for|to)\b/i;
const STEER_START = /^(?:(?:and|also|oh|ok(?:ay)?|btw|actually|wait|hold on|one more thing|additionally|please)[\s,]+)*(?:also|instead|actually|additionally|change|switch|make (?:it|them|the|this)|use|don'?t|do not|only|add|include|exclude|skip|ignore|focus|prioriti[sz]e|remember to|keep|rename|but)\b/i;
const STEER_ANYWHERE = /\b(?:also|instead|additionally|as well|while you'?re at it|for this task|for that task|the current task|in the summary|in the report|in that file|in the same)\b/i;
const QUESTION_START = /^(?:(?:quick question|btw|by the way|hey|hi|ok(?:ay)?|so|and)[\s,:]*)*(?:what|who|when|where|why|how|which|is|are|can|could|do|does|did|will|would|should|whats|what's|tell me|give me)\b/i;

/**
 * "Take me there", "open the settings", "go to my projects": opening a place in the window (navigate_to) changes only
 * what the window shows, so it is answered alongside the running task instead of waiting behind it.
 */
const NAVIGATION_REQUEST = /^(?:(?:please|pandesh|hey|ok(?:ay)?|and|now)[\s,]+)*(?:take me (?:there|back|to\b)|bring me (?:there|to\b)|navigate to\b|go to\b|(?:open|show(?: me)?)\s+(?:the\s+|my\s+)?(?:settings|connections?|connected services|permission(?:s| settings| mode)?|software discovery|software & services|projects|board|team|tools(?: & skills)?|processes|second brain|automations|media studio|social studio|wish to reality|ai radar|revenue|google(?: account)?(?: setup| settings)?|model menu)\b)/i;

/** One thing against another, or a wish that starts with "actually": the wording of the request changes. */
const CONTRAST = /^(?:(?:oh|and|ok(?:ay)?|sorry|please)[\s,]+)*(?:act[ua]+l+y|acutally|rather|eigentlich|doch(?:\s+(?:lieber|besser))?|nee|nein|moment|ich meinte?|sorry|wrong|falsch\w*)\b[\s,:.!-]*\S|\b(?:instead of|rather than|anstatt|statt|sondern|doch lieber)\b|\bnot\s+(?:the\s+)?[\p{L}\d]+(?:\s+(?:one|ones|file|copy|folder))?\s*(?:,|but\b)|(?:,|\b(?:and|und))\s*(?:not|nicht)\s+(?:the\s+)?[\p{L}\d]+(?:\s+(?:one|ones))?\s*[.!]*$|^(?:not|nicht)\s+(?:the\s+|de[rnm]\s+|die\s+|das\s+)?[\p{L}\d]+|\b[\p{L}\d]+ not [\p{L}\d]+\s*[.!]*$/iu;
/** Said for the time after this job. */
const FOR_LATER = /^(?:(?:and|ok(?:ay)?|please|und)[\s,]+)*(?:after(?:wards| that| this| (?:you|it)\b)|(?:when|once|as soon as)\s+(?:you|it|that|this)(?:'?s|\s+(?:is|are|have|has)|'re|re)?\s*(?:all\s+)?(?:done|finished|ready)|then\b|next\b|later\b|danach|anschließend|wenn du (?:fertig|damit)|als nächstes|später|remind me|erinner\w* mich)\b/i;
/** An order that begins like a new piece of work and names nothing of the running one. */
const NEW_ORDER = /^(?:(?:please|pandesh|hey|ok(?:ay)?|now|can you|could you|bitte)[\s,]+)*(?:create|write|make|build|draw|paint|open|launch|close|check|search|find|look up|send|reply|call|book|schedule|play|show|read|summari[sz]e|translate|delete|move|copy|install|run|start|turn|set|download|print|scan|calculate|plan|erstelle?|schreib\w*|mach\w*|bau\w*|öffne|such\w*|finde|schick\w*|lies|lösch\w*|starte?|zeig\w*|spiel\w*|plane?|draft|research|prepare|generate|design|compare|fix)\b(?!\s+(?:it|that|this|them|those|these|es|das|sie)\b)/i;
/** "No", "thanks", "ok": nothing the running work could follow. */
const NOTHING_NEW = /^(?:(?:no|nope|nah|yes|yeah|ok(?:ay)?|thanks?|thank you|thx|great|nice|cool|good|super|danke|nein|ja)[\s,.!]*)+$/i;

/** Longer than a quick question: that is a new piece of work, not an aside. */
const QUICK_QUESTION_MAX_CHARS = 280;
/** A correction is a short sentence; a long message is a new request. */
const CORRECTION_MAX_CHARS = 400;

/** True when the text explicitly corrects the request before it, and says what the correction is. */
export function isExplicitCorrection(text: string): boolean {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!value || value.length > CORRECTION_MAX_CHARS) return false;
  const marker = CORRECTION_MARKER.exec(value);
  if (!marker) return false;
  const rest = value.slice(marker[0].length).trim();
  if (rest.split(/\s+/).filter(Boolean).length < 2) return false;
  if (/^(?:thanks|thank you|thx|please don'?t|it'?s fine|it'?s ok(?:ay)?|that'?s fine)\b/i.test(rest)) return false;
  if (/\?\s*$/.test(rest) && !POINTS_BACK.test(rest)) return false;
  return true;
}

const POLITE = /(?:[\s,.!]+(?:thanks?|thank you|please|danke|bitte|pandesh))*[\s.!]*$/i;
/**
 * A bare "no" or "yes" typed while a card is open is about that card. It used to be queued as a request of its own. "No" declines, as a click does.
 * "Yes" approves nothing: what a card allows is shown on it, and the click on it stays the one way to allow it.
 */
export function wordForCard(text: string): 'no' | 'yes' | null {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim().replace(POLITE, '');
  if (/^(?:no|nope|nah|nein|nee|don'?t|do not|better not|lieber nicht|bitte nicht|nicht machen|decline|reject|ablehnen)$/i.test(value)) return 'no';
  return /^(?:yes|yeah|yep|yup|ok(?:ay)?|sure|go ahead|do it|approve|ja|jo|klar|passt|mach(?: das| es)?)$/i.test(value) ? 'yes' : null;
}

export function routeSendWhileRunning(text: string): RunningSendRoute {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!value) return 'queue';
  if (isExplicitCorrection(value)) return 'correct';
  if (/^(?:steer|update)\s*:/i.test(value)) return 'steer';
  if (FOR_LATER.test(value)) return 'queue';
  const asks = /\?\s*$/.test(value);
  if (!asks && value.length <= CORRECTION_MAX_CHARS && CONTRAST.test(value)) return 'correct';
  if (STEER_START.test(value) || STEER_ANYWHERE.test(value)) return 'steer';
  const questionLike = /\?\s*$/.test(value) || QUESTION_START.test(value) || NAVIGATION_REQUEST.test(value);
  if (questionLike && value.length <= QUICK_QUESTION_MAX_CHARS) return 'side_question';
  if (value.length > CORRECTION_MAX_CHARS || NEW_ORDER.test(value) || NOTHING_NEW.test(value)) return 'queue';
  return 'steer';
}
