/**
 * Conversation relevance — the latest user request is authoritative.
 *
 * Durable tasks stay stored and resumable, but they are only offered to the model when the
 * current request clearly refers to them. Prior turns are bounded and, when the request is a
 * new topic, reduced to a short tail so an old answer (a contract table, say) is not available
 * to be echoed back as the answer to an unrelated question.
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
  omitted: number;
  /** Earlier assistant replies that were shortened to their opening and closing. */
  shortened: number;
}

export const MAX_RELEVANT_TURNS = 10;
export const MAX_TURN_CHARS = 4_000;
/** An assistant reply before the latest one keeps this much: its opening and its closing (decisions usually come last). */
export const OLD_REPLY_HEAD_CHARS = 1_000;
export const OLD_REPLY_TAIL_CHARS = 500;
export const SHORTENED_MARK = '\n[... earlier answer shortened ...]\n';

/**
 * Bounds the prior turns offered to the model. The last MAX_RELEVANT_TURNS turns are always kept, whatever words the
 * new message uses: a short follow-up ("I only have 15 minutes") continues the conversation, and a word-overlap test
 * cut the topic away from it (2026-12-11, Build 319). The user's own messages are never shortened beyond
 * MAX_TURN_CHARS, because they carry the objective and the standing instructions. A long assistant reply before the
 * latest one keeps its opening and closing, so a big table from an earlier topic is not there to be re-delivered whole.
 */
export function boundConversationContext<T extends ContextTurn>(turns: readonly T[], _requestText: string): BoundedContext<T> {
  const recent = turns.slice(-MAX_RELEVANT_TURNS);
  const latestReply = recent.map((t) => t.role).lastIndexOf('assistant');
  let shortened = 0;
  const capped = recent.map((t, i) => {
    if (t.role === 'assistant' && i !== latestReply && t.content.length > OLD_REPLY_HEAD_CHARS + OLD_REPLY_TAIL_CHARS + SHORTENED_MARK.length) {
      shortened += 1;
      return { ...t, content: `${t.content.slice(0, OLD_REPLY_HEAD_CHARS)}${SHORTENED_MARK}${t.content.slice(-OLD_REPLY_TAIL_CHARS)}` };
    }
    return t.content.length > MAX_TURN_CHARS ? { ...t, content: `${t.content.slice(0, MAX_TURN_CHARS)}...` } : t;
  });
  return { turns: capped, omitted: Math.max(0, turns.length - capped.length), shortened };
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
