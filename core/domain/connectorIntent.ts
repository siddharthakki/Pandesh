/**
 * Request-intent guard for connector mutations, enforced at the dispatch boundary.
 *
 * Invariant: a request that asks only to READ or SUGGEST (availability, free slots, "without creating events")
 * never reaches an approval for a calendar mutation. The model may propose `calendar_draft_event` for a
 * suggestion-only request; Core refuses it before any approval exists, so the user is never asked to authorize
 * something they explicitly excluded.
 *
 * The guard fails open for ambiguous follow-ups ("yes, go ahead", "the second one"): those still need the human
 * approval card. It only closes the case where the user's own words are read-only.
 */

const CALENDAR_MUTATION_TOOLS = new Set([
  'calendar_draft_event',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
]);

const MUTATING_STEM = '(?:creat|book|schedul|add|mak|send|invit|chang|modif|updat|delet|put|mutat|writ|sav)\\w*';
/** The rest of the clause after a negated verb: what the person does not want touched. */
const CLAUSE_REST = '\\s*([^.!?;,\\n]*)';

/** "without creating events", "don't book anything", "do not schedule". Group 1 is the verb, group 2 its object. */
const NEGATION = new RegExp(
  `\\b(?:without|don'?t|do not|never|no need to|avoid|instead of|rather than|not to|stop)\\s+(?:(?:actually|yet|really|even|just|any|an?|the|new|calendar|forget)\\s+){0,2}(${MUTATING_STEM})${CLAUSE_REST}`,
  'gi',
);
const READ_ONLY = /\bread[- ]only\b|\bno\s+new\s+(?:events?|meetings?|invites?|appointments?|bookings?)\b/i;
/** "no events please" refuses on its own; after an order it describes the event ("a focus block, no meetings"). */
const NO_EVENTS = /\bno\s+(?:events?|meetings?|invites?|appointments?|bookings?)\b/i;
// "don't book it without asking me", "until I confirm": still no order to do it now.
const NOTHING_MORE = '(?:\\s*(?:yet|please|now|for now|right now|at all|today|though))*(?:\\s*\\b(?:without|until|till|before|unless)\\b.*)?';
/** A negated object that means the whole change: "don't book it", "don't create anything", "without creating events". */
const WHOLE_CALENDAR_CHANGE = new RegExp(`^(?:anything|it|that|this|them|those|these|(?:(?:any|an?|the|new|my|more|calendar)\\s+)*(?:calendar|events?|meetings?|appointments?|bookings?|entr(?:y|ies)|things?|changes?))?${NOTHING_MORE}$`, 'i');
/** "anything else", "any other events": the negation limits the order, it does not cancel it. */
const LIMITS_ONLY = /\b(?:else|other|others|further|additional|another|the rest)\b/i;

/** "when am I free", "suggest three slots", "find a time", "what's my availability". */
const ADVISORY = new RegExp(
  '\\bwhen\\s+(?:am\\s+i|i\\s+am|i\'m|are\\s+we|we\\s+are|is\\s+\\w+|\\w+\\s+is)\\s+(?:free|available)\\b'
  + '|\\b(?:am\\s+i|are\\s+we)\\s+(?:free|available)\\b'
  + '|\\b(?:free|available|open)\\s+(?:slots?|times?|windows?|time)\\b'
  + '|\\bavailability\\b'
  + '|\\b(?:suggest|propose|recommend|find|show|list|check|give|offer|pick)\\b[^.!?\\n]{0,60}\\b(?:slots?|times?|windows?|options?|availability|free|available)\\b',
  'i',
);

/**
 * Where an order may start: a clause start, "and/then/also/please", or a polite request ("Can you book…",
 * "I'd like to schedule…"). The polite forms count only at a clause start, so "which mails would you archive?" is
 * still a question.
 */
const ORDER_START = '(?:(?:^|[.!?\\n,;:]\\s*)(?:(?:hi|hey|hello|ok|okay|pandesh)[\\s,!]+){0,2}|\\b(?:and|then|also|please)\\s+)'
  + "(?:(?:(?:can|could|would|will)\\s+you|i(?:'d|\\s+would)\\s+like(?:\\s+you)?\\s+to|i\\s+(?:want|need)(?:\\s+you)?\\s+to)\\s+)?"
  + '(?:(?:please|kindly)\\s+)?(?:go ahead and\\s+)?';

/** An imperative that really orders a change. */
const AFFIRMATIVE = new RegExp(`${ORDER_START}(?:book|schedule|create|add|reserve|block|reschedule|cancel|delete|remove|move|invite|put|set\\s+up|update|change)\\b`, 'i');

const GMAIL_MUTATION_TOOLS = new Set(['gmail_apply_plan', 'gmail_undo_plan']);

/** "analyze my inbox", "how many", "group by sender", "preview" - looking, not changing. */
const GMAIL_ADVISORY = /\b(?:analy[sz]e|analysis|summari[sz]e|how many|count|group|classify|break ?down|overview|which|what|show|list|preview|report)\b/i;
const GMAIL_AFFIRMATIVE = new RegExp(`${ORDER_START}(?:organi[sz]e|archive|move|label|categori[sz]e|recategori[sz]e|apply|clean\\s*up|sort|tidy|undo|restore|revert|put|mark|tag|file)\\b`, 'i');
const GMAIL_NEGATION = new RegExp(`\\b(?:don'?t|do not|without)\\s+(?:\\w+\\s+){0,2}((?:organi[sz]|archiv|mov|label|categori[sz]|chang|touch|modif)\\w*)${CLAUSE_REST}`, 'gi');
const WHOLE_INBOX_CHANGE = new RegExp(`^(?:anything|it|that|this|them|those|these|(?:(?:any|an?|the|my|of)\\s+)*(?:inbox|mails?|e-?mails?|messages?|gmail|things?|changes?))?${NOTHING_MORE}$`, 'i');

/** A negation and what it is about: "do not | send | Sam an invite yet", "without | telling | him", "don't | let | them know". */
const NOT_TO_PEOPLE = /\b(?:without|don'?t|do not|never|not to|no need to)\s+(?:(?:yet|actually|even|just|please)\s+)?(send\w*|e-?mail\w*|mail\w*|invit\w*|notif\w*|inform\w*|tell\w*|let)\b([^.!?;,\n]*)/gi;
const MAIL_ABOUT_EVENT = /\b(?:invit\w*|notif\w*|notices?|cancell?ations?|updates?)\b/i;
/** Everybody the event is about. A person named only in the negation ("don't invite Tom", "don't tell my boss") is somebody else. */
const THE_GUESTS = /^\s*(?:to\s+)?(?:any(?:one|body)|every(?:one|body)|people|them|him|her|(?:the|any|other|my)?\s*(?:guests?|attendees?|participants?|invitees?|others))\b/i;
const NO_MAIL_WORDS = /\bno\s+(?:invites?|invitations?|notifications?|notices?|e-?mails?)\b(?!\s+(?:on|to|for)\s+(?:my|me|us)\b)|\bkeine?n?\s+(?:einladung\w*|benachrichtigung\w*|absagen?|e-?mails?|mails?)\b(?!\s+(?:auf|an)\s+(?:mein\w*|mich)\b)|\bohne\s+(?:einladung\w*|benachrichtigung\w*)|\bnicht\s+(?:einladen|benachrichtigen|informieren)\b|\bschick\w*\s+(?:ihm|ihr|ihnen|niemandem)\s+(?:noch\s+)?(?:nichts|keine)\b/i;
/**
 * True when the person's own words say that the guests of an event are not to be mailed. Core then leaves them off a new event, or
 * changes the event without mail. It must not fire on other things that are not to be sent ("invite Sam and Ana, don't send the agenda
 * yet"): guests the person wants to have invited would silently get nothing.
 */
export function saysNobodyMailed(requestText: string | null | undefined): boolean {
  const text = plain(requestText);
  if (NO_MAIL_WORDS.test(text)) return true;
  for (const m of text.matchAll(NOT_TO_PEOPLE)) {
    const verb = m[1].toLowerCase(); const about = m[2] ?? '';
    if (/^\s*(?:to\s+)?(?:me|us|my|our)\b/i.test(about)) continue;
    if (verb === 'let' && !/\bknow\b/i.test(about)) continue;
    if (/^(?:send|e-?mail|mail)/.test(verb) && MAIL_ABOUT_EVENT.test(about)) return true;
    // "anything to him": the person decides, not the word before.
    const whom = about.replace(/^\s*(?:anything|something|it)\b/i, '');
    const anything = whom !== about && /^\s*anything\b/i.test(about);
    if (anything && !/^\s*to\b/i.test(whom)) return true;
    if ((!about.trim() || /^\s*(?:yet|now|today)\b/i.test(about)) && !/^(?:send|let)/.test(verb)) return true;
    if (THE_GUESTS.test(whom)) return true;
    // "Cancel the review without telling Sam": Sam is a guest. "Don't invite Tom" is about somebody extra, unless Tom is named elsewhere too.
    const name = /^\s*(?:to\s+)?([\p{L}][\p{L}'-]+)/u.exec(whom)?.[1];
    const rest = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
    if (name && !verb.startsWith('invit') && /^\p{Lu}/u.test(name)) return true;
    if (name && !/^(?:the|a|an|any|it|this|that|out|tomorrow)$/i.test(name) && new RegExp(`(?<![\\p{L}])${name}(?![\\p{L}])`, 'iu').test(rest)) return true;
  }
  return false;
}

export type ConnectorIntentVerdict = { allowed: true } | { allowed: false; reason: string };

export function isCalendarMutationTool(toolName: string): boolean {
  return CALENDAR_MUTATION_TOOLS.has(toolName);
}

/**
 * True when a negation in the text refuses the change. With no order in the text every negation refuses. After an
 * order, "don't change anything else", "without changing the attendees" or "do not send invites" only limit it:
 * refusing those stopped the very change the person asked for.
 */
function negationRefuses(text: string, ordered: boolean, negations: readonly RegExp[], wholeChange: RegExp): boolean {
  for (const pattern of negations) {
    for (const m of text.matchAll(pattern)) {
      if (!ordered) return true;
      const object = (m[2] ?? '').trim();
      if (LIMITS_ONLY.test(object) || /^(?:send|invit)/i.test(m[1] ?? '')) continue;
      if (wholeChange.test(object)) return true;
    }
  }
  return false;
}

const plain = (text: string | null | undefined): string => String(text ?? '').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();

/** Decides, from the user's own request text, whether a calendar mutation tool may even ask for approval. */
export function judgeCalendarMutationIntent(toolName: string, requestText: string | null | undefined, args?: Record<string, unknown>): ConnectorIntentVerdict {
  if (!isCalendarMutationTool(toolName)) return { allowed: true };
  const text = plain(requestText);
  if (!text) return { allowed: true };
  const ordered = AFFIRMATIVE.test(text);
  const negated = READ_ONLY.test(text) || (!ordered && NO_EVENTS.test(text)) || negationRefuses(text, ordered, [NEGATION], WHOLE_CALENDAR_CHANGE);
  const advisoryOnly = !negated && ADVISORY.test(text) && !ordered;
  if (negated || advisoryOnly) {
    return {
      allowed: false,
      reason:
        `REFUSED, nothing was created or changed and no approval was requested: the user asked only for availability or suggestions `
        + `(or said not to create events), so ${toolName} was not allowed. Use calendar_check_availability or calendar_list_events `
        + 'and answer in text. Ask before creating anything.',
    };
  }
  // Google emails every attendee of an event it creates, so "do not send invites yet" is only kept by leaving the attendees off.
  // An event that already has guests is changed or deleted without mail (connectorDispatch passes notifyAttendees: false).
  const attendees = args?.attendees;
  if (Array.isArray(attendees) && attendees.length > 0 && toolName === 'calendar_create_event' && saysNobodyMailed(text)) {
    return {
      allowed: false,
      reason:
        `REFUSED, nothing was created or changed and no approval was requested: the user said not to send invites, and ${toolName} `
        + 'emails an invitation to every attendee. Call it again without "attendees", and tell the user the people were left off '
        + 'and can be added when the invites should go out.',
    };
  }
  return { allowed: true };
}

/** Inbox changes need the user to have asked for a change; an analysis or preview request never reaches an approval. */
export function judgeGmailMutationIntent(toolName: string, requestText: string | null | undefined): ConnectorIntentVerdict {
  if (!GMAIL_MUTATION_TOOLS.has(toolName)) return { allowed: true };
  const text = plain(requestText);
  if (!text) return { allowed: true };
  const ordered = GMAIL_AFFIRMATIVE.test(text);
  const negated = READ_ONLY.test(text) || (!ordered && NO_EVENTS.test(text)) || negationRefuses(text, ordered, [NEGATION, GMAIL_NEGATION], WHOLE_INBOX_CHANGE);
  const advisoryOnly = !negated && GMAIL_ADVISORY.test(text) && !ordered;
  if (!negated && !advisoryOnly) return { allowed: true };
  return {
    allowed: false,
    reason:
      `REFUSED, nothing in Gmail was changed and no approval was requested: the user asked only to look at or analyze mail `
      + `(or said not to change it), so ${toolName} was not allowed. Present the analysis or preview as text and ask before changing anything.`,
  };
}

/** One entry point for the dispatch boundary: every connector's mutation tools are judged against the user's own words. */
export function judgeConnectorMutationIntent(toolName: string, requestText: string | null | undefined, args?: Record<string, unknown>): ConnectorIntentVerdict {
  const calendar = judgeCalendarMutationIntent(toolName, requestText, args);
  if (!calendar.allowed) return calendar;
  return judgeGmailMutationIntent(toolName, requestText);
}
