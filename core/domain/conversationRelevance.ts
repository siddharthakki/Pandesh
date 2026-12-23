/**
 * Conversation relevance — the latest user request is authoritative.
 *
 * Durable tasks stay stored and resumable, but they are only offered to the model when the
 * current request clearly refers to them. Prior turns are bounded by size, never by their number,
 * and an old answer (a contract table, say) is shortened so that it is not re-delivered whole.
 *
 * Deterministic and request-text-only: no model is consulted.
 */

/** Words that explicitly ask to pick a previous piece of work back up. */
const EXPLICIT_RESUME = /\b(?:continue|resume|carry on|keep going|pick (?:it|that|this) back up|go on with)\b|\b(?:what(?:'s| is| was) the (?:status|progress)|what happened (?:with|to)|any (?:updates?|progress)|status (?:of|on|update)|next steps?)\b|^\s*(?:status|updates?|progress)\s*\??\s*$/i;

/** Nouns that only point back at earlier work ("continue that task", "show the earlier results"). */
const BACK_REFERENCE_WORDS = stemmed(['task', 'workflow', 'extraction', 'inventory', 'result', 'results', 'table', 'job', 'earlier', 'previous', 'last', 'those', 'these']);

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'my', 'me', 'all', 'from', 'with', 'is', 'it', 'this', 'that', 'please', 'can', 'you', 'i', 'do', 'what', 'how', 'are', 'was', 'be', 'at', 'by', 'as']);

function stemmed(words: string[]): Set<string> {
  return new Set(words.map(stem));
}

/** Crude suffix stripping so "contracts"/"contract" and "extraction"/"extract" meet. */
function stem(word: string): string {
  return word.length > 5 ? word.replace(/(?:ions?|ing|ed|es|s)$/, '') : word.replace(/s$/, '');
}

function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    if (!STOPWORDS.has(w)) out.add(stem(w));
  }
  return out;
}

const RESUME_FILLER = stemmed(['continue', 'resume', 'status', 'update', 'updates', 'progress', 'next', 'steps', 'happened', 'going', 'where', 'left', 'off', 'carry', 'keep', 'back', 'pick', 'pickup', 'details', 'there', 'stopped']);

/** True when the request asks to resume/inspect earlier work (as opposed to starting something new). */
export function isExplicitResumeRequest(text: string): boolean {
  return EXPLICIT_RESUME.test(text);
}

/**
 * The request's own subject words: content words that are not resume/control filler, not back-references to earlier
 * work, and not in `ignore` (e.g. the control verbs a caller already matched). Empty for "Continue", "Cancel",
 * "What's the status?"; non-empty for "stop the music".
 */
export function subjectWords(text: string, ignore: readonly string[] = []): string[] {
  const skip = stemmed([...ignore]);
  return [...contentWords(text)].filter((w) => !RESUME_FILLER.has(w) && !BACK_REFERENCE_WORDS.has(w) && !skip.has(w));
}

export interface RelevantTaskCandidate {
  objective: string;
  status: string;
}

/**
 * Returns the task the request clearly refers to, or undefined.
 *
 * A task is relevant when the request shares subject words with its objective, or when it is an
 * explicit resume request that is not itself about some other subject. A bare "continue" resumes
 * the most recent open task; "continue printing the report" does not hijack an unrelated one.
 */
export function selectRelevantTask<T extends RelevantTaskCandidate>(tasks: readonly T[], requestText: string): T | undefined {
  const open = tasks.filter((t) => t.status === 'in_progress' || t.status === 'partial');
  if (open.length === 0) return undefined;
  const request = contentWords(requestText);

  let best: { task: T; overlap: number } | undefined;
  for (const task of open) {
    const objective = contentWords(task.objective);
    let overlap = 0;
    for (const w of request) if (objective.has(w)) overlap += 1;
    if (overlap > 0 && (!best || overlap > best.overlap)) best = { task, overlap };
  }
  if (best) return best.task;

  if (isExplicitResumeRequest(requestText)) {
    // Resume words with no subject of their own ("continue", "status?") refer to the latest open task.
    const subject = [...request].filter((w) => !RESUME_FILLER.has(w));
    if (subject.every((w) => BACK_REFERENCE_WORDS.has(w))) return open[0];
  }
  return undefined;
}

export interface ContextTurn {
  role: string;
  content: string;
}

export interface BoundedContext<T extends ContextTurn> {
  turns: T[];
  /** Messages the model does not see, oldest first, as they are stored. */
  left: T[];
  omitted: number;
  /** Earlier assistant replies that were shortened to their opening and closing. */
  shortened: number;
}

export const MAX_TURN_CHARS = 4_000;
/** An assistant reply before the latest one keeps this much: its opening and its closing (decisions usually come last). */
export const OLD_REPLY_HEAD_CHARS = 1_000;
export const OLD_REPLY_TAIL_CHARS = 500;
export const SHORTENED_MARK = '\n[... earlier answer shortened ...]\n';

/** Stands for an old answer that did not fit, so that question and answer still alternate. */
export const ANSWER_LEFT_OUT = '[This earlier answer is not shown here.]';
/** Cut in steps: a cut that moved by one message on every turn would make the model read the whole chat again each time. */
const CUT_STEP = 8;

/**
 * Bounds the prior turns offered to the model by `budgetChars` alone, whatever words the new message uses: a short
 * follow-up ("I only have 15 minutes") continues the conversation, and a word-overlap test cut the topic away from it
 * (2026-12-11, Build 319). A limit of ten turns lost what the person had said in message 3 although nearly the whole
 * window was free (2026-12-23). When it does not fit, the oldest answers go first and the person's own messages last;
 * the last exchange always stays. The user's own messages are never shortened beyond
 * MAX_TURN_CHARS, because they carry the objective and the standing instructions. A long assistant reply before the
 * latest one keeps its opening and closing, so a big table from an earlier topic is not there to be re-delivered whole.
 */
export function boundConversationContext<T extends ContextTurn>(turns: readonly T[], budgetChars: number): BoundedContext<T> {
  const recent = turns;
  const latestReply = recent.map((t) => t.role).lastIndexOf('assistant');
  let shortened = 0;
  const capped = recent.map((t, i) => {
    if (t.role === 'assistant' && i !== latestReply && t.content.length > OLD_REPLY_HEAD_CHARS + OLD_REPLY_TAIL_CHARS + SHORTENED_MARK.length) {
      shortened += 1;
      return { ...t, content: `${t.content.slice(0, OLD_REPLY_HEAD_CHARS)}${SHORTENED_MARK}${t.content.slice(-OLD_REPLY_TAIL_CHARS)}` };
    }
    return t.content.length > MAX_TURN_CHARS ? { ...t, content: `${t.content.slice(0, MAX_TURN_CHARS)}...` } : t;
  });
  const size = (list: ReadonlyArray<ContextTurn | null>) => list.reduce((n, t) => n + (t ? t.content.length : 0), 0);
  const kept: Array<T | null> = [...capped]; const gone = new Set<number>();
  const cut = (indices: number[], drop: (i: number) => void) => {
    for (let n = 0; n < indices.length && size(kept) > budgetChars; n += CUT_STEP) indices.slice(n, n + CUT_STEP).forEach(drop);
  };
  const old = capped.map((_, i) => i).slice(0, Math.max(0, capped.length - 2));
  cut(old.filter((i) => capped[i].role === 'assistant' && capped[i].content.length > ANSWER_LEFT_OUT.length), (i) => { gone.add(i); kept[i] = { ...capped[i], content: ANSWER_LEFT_OUT }; });
  // Only now the person's own messages, each with the mark of its answer.
  cut(old, (i) => { gone.add(i); kept[i] = null; });
  return { turns: kept.filter((t): t is T => t !== null), left: turns.filter((_, i) => gone.has(i)), omitted: gone.size, shortened };
}

/** Words for finding something in the chat again, in any language; short and common ones carry nothing. */
const COMMON = new Set('the and for that this with from have has had was were are you your what when where which who how did does not but can could would should tell told said say about again earlier before mentioned remember know please there here they them then than der die das und ist sind war wie was wer wann welche welcher welches dass mir mich dir dich mein meine dein deine habe hast hat hatte ich wir ihr sie nicht noch auch von mit für auf ein eine einen einem bitte sagen gesagt vorhin'.split(' '));
const searchWords = (text: string): string[] => [...new Set((text.toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !COMMON.has(w)))];

/**
 * What the part of the chat that is not shown says about `query`: the messages with most of its words, the person's before Pandesh's, in the
 * order they were written. Empty when none has any of them.
 */
export function findInConversation(left: readonly ContextTurn[], query: string, limits: { messages: number; chars: number } = { messages: 4, chars: 1_600 }): Array<{ index: number; role: string; text: string }> {
  const words = searchWords(query); if (!words.length) return [];
  const hits = left.map((t, index) => {
    const have = searchWords(t.content); const n = words.filter((w) => have.some((h) => h === w || (w.length >= 5 && h.length >= 5 && (h.startsWith(w.slice(0, -1)) || w.startsWith(h.slice(0, -1)))))).length;
    return { index, role: t.role, content: t.content, score: n * 2 + (n && t.role === 'user' ? 1 : 0) };
  }).filter((h) => h.score > 0).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, limits.messages).sort((a, b) => a.index - b.index);
  const each = Math.floor(limits.chars / Math.max(1, hits.length));
  return hits.map((h) => ({ index: h.index, role: h.role, text: h.content.length <= each ? h.content : around(h.content, words, each) }));
}
function around(text: string, words: readonly string[], chars: number): string {
  const low = text.toLowerCase(); const at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0), text.length); const from = Math.max(0, Math.min(at - Math.floor(chars / 3), text.length - chars));
  return `${from ? '…' : ''}${text.slice(from, from + chars).trim()}…`;
}

/** "You never told me", "there is no mention of it in our conversation", said by a model that did not see all of it. */
const NEVER_TOLD = /\byou\s+(?:have\s+not|haven['’]t|never|did\s+not|didn['’]t)\s+(?:\w+\s+)?(?:told|tell|mention(?:ed)?|sa(?:y|id)|shared?|given|give|provided?|specif(?:y|ied))\b|\b(?:no|not|nothing|don['’]t|cannot|can['’]t)\b[^.!?\n]{0,30}\b(?:mention(?:ed)?|find|found|sa(?:y|id)|told|information|record|reference|details?|see|stated|discussed)\b[^.!?\n]{0,60}\b(?:in|from|during)\s+(?:our|this|the)\s+(?:\w+\s+)?(?:conversation|chat|messages?)\b|(?<!\p{L})du\s+hast\s+(?:mir\s+)?[^.!?\n]{0,60}(?:nicht|nie|noch\s+nicht|kein\p{L}*)\s+[^.!?\n]{0,40}(?:gesagt|erwähnt|genannt|erzählt|mitgeteilt)|(?:nicht|nichts|kein\p{L}*)[^.!?\n]{0,60}\s(?:in|aus)\s+(?:unsere[rm]|diese[rm])\s+(?:\p{L}+\s+)?(?:gespräch|chat|unterhaltung|verlauf)/iu;
/**
 * A long chat is not shown whole, so "you never told me" cannot be known from what was shown. Null when the sentence may stand (all was shown, or
 * the stored chat was searched); otherwise the reply with what the stored chat says instead.
 */
export function correctNeverTold(reply: string, whole: readonly ContextTurn[], omitted: number, requestText: string, searched: boolean): string | null {
  if (!omitted || searched || !NEVER_TOLD.test(reply)) return null;
  const german = /(?<!\p{L})(?:du|nicht|unser\p{L}*|habe|ich)(?!\p{L})/iu.test(reply) && !/\b(?:you|the|our)\b/i.test(reply);
  const found = findInConversation(whole.filter((t) => t.role === 'user'), requestText, { messages: 2, chars: 600 });
  const said = found.map((h) => `> ${h.text.replace(/\s*\n\s*/g, ' ')}`).join('\n');
  const plain = german
    ? said ? `Weiter oben in diesem langen Chat hast du geschrieben:\n\n${said}` : 'Den Anfang dieses langen Chats habe ich nicht mehr vor mir, und die Suche darin hat dazu nichts gefunden. Schreib es mir bitte noch einmal.'
    : said ? `Earlier in this long chat you wrote:\n\n${said}` : 'I no longer see the beginning of this long chat, and searching it found nothing about this. Please tell me again.';
  let once = false;
  return reply.split('\n').map((line) => (NEVER_TOLD.test(line) ? line.split(/(?<=[.!?])\s+/).map((s) => (!NEVER_TOLD.test(s) ? s : once ? '' : ((once = true), plain))).filter(Boolean).join(' ') : line)).join('\n').trim();
}

const SMALL_TALK = new RegExp(String.raw`^(?:(?:hi|hello|hey|hiya|yo|namaste|good (?:morning|afternoon|evening|night)|(?:many )?thanks(?: a lot| so much)?|thank you(?: so much| very much)?|thx|ty|cheers|ok(?:ay)?|cool|nice|great|awesome|perfect|got it|sounds good|bye|goodbye|see you(?: later)?|how are you(?: doing)?|who are you|what(?:'s| is) your name|what model are you(?: running| using)?|which model are you(?: running| using)?)[\s,.!?]*)+$`, 'i');

/**
 * True only for a message that is entirely small talk: a greeting, thanks, an acknowledgement, a farewell, or a
 * question about the assistant itself. Such a turn is answered without tools. Everything else — however short, and
 * whether or not it names a known service — is offered the tools, so "check my mail" or "how hot is it in Delhi"
 * is acted on instead of answered with an offer to act.
 */
export function isSmallTalk(text: string): boolean {
  const t = String(text ?? '').trim().replace(/^(?:pandesh|panda)[\s,!]+|[\s,]+(?:pandesh|panda)(?=[\s.!?]*$)/gi, '');
  return t.length > 0 && t.length <= 80 && SMALL_TALK.test(t);
}

/** Appended to the system prompt so the model answers the latest request and never re-answers history. */
export const LATEST_REQUEST_AUTHORITATIVE = `LATEST REQUEST IS AUTHORITATIVE (STRICT RULE):
- Answer the user's most recent message. Never repeat, summarize or re-deliver an earlier answer unless the latest message asks for it.
- The earlier messages are this conversation. A short message ("I only have 15 minutes", "give me the first two steps", "make it suitable for a child") continues the topic being discussed, and what the user set earlier (language, format, platform, budget, limits, decisions) still holds until they change it.
- Stored workflows and tasks from earlier chats or runs are not resumed unless the latest message refers to them. That never makes this conversation's own topic unknown.`;
