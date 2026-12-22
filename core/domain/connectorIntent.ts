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
const NOT_TO_PEOPLE = /(?<!\bI\s)\b(?:without|don'?t|do not|never|not to|no need to|(?:should|must|may)(?: not|n'?t))\s+(?:(?:yet|actually|even|just|please)\s+)?(send\w*|e-?mail\w*|mail\w*|invit\w*|notif\w*|inform\w*|tell\w*|let|get|receive|be)\b([^.!?;,\n]*)/gi;
const EVENT_MAIL = /\b(?:invit\w*|notif\w*|notices?|cancell?ations?|updates?|e-?mails?|mails?|messages?)\b/i;
/** Things that are sent beside an event. Not sending them says nothing about the guests. */
const OTHER_THING = /\b(?:agenda|minutes|notes?|invoices?|bills?|reminders?|cop(?:y|ies)|reports?|files?|links?|documents?|slides|presentations?|contracts?|offers?|quotes?|drafts?|attachments?|recordings?)\b/i;
const MYSELF = /^\s*(?:to\s+)?(?:me|us)\b|\b(?:on|to)\s+my\s+(?:phone|mobile|computer|pc|laptop)\b/i;
/** "don't tell my boss": somebody beside the event, unless it is the group the event is for. */
const MY_OTHERS = /^\s*(?:anything\s+)?(?:to\s+)?my\s+(?!(?:team|guests?|colleagues?|group|class|friends?|family)\b)/i;
/** Said without a verb of sending in English, and the German forms, where "nicht" may stand at the end. */
const NOBODY = new RegExp([
  String.raw`\bno\s+(?:invites?|invitations?|notifications?|notices?|e-?mails?|mails?|messages?)\b(?!\s+(?:(?:on|to|for)\s+(?:my|me|us)|after|before|from)\b)`,
  String.raw`\b(?:nobody|no\s+one|none\s+of\s+(?:them|the\s+\w+))\b[^.!?\n]{0,30}\b(?:notified|told|informed|invited|hears?|know|mail|e-?mail)\b`,
  String.raw`\bhold\b[^.!?\n]{0,20}\binvit\w*|\b(?:silently|quietly|discreetly)\b`,
  String.raw`\bkeine?n?\s+(?:einladung\w*|benachrichtigung\w*|absagen?|e-?mails?|mails?|nachricht\w*)\b(?!\s+(?:auf|an)\s+(?:mein\w*|mich)\b|\s+bekommen\b)`,
  String.raw`\bohne\s+(?:einladung\w*|benachrichtigung\w*)|\bohne\b[^.!?\n]{0,40}\bzu\s+(?:informieren|benachrichtigen)\b|\bohne\b[^.!?\n]{0,40}\b(?:etwas\s+)?(?:zu\s+sagen|bescheid\s+zu\s+(?:geben|sagen))`,
  String.raw`\bniemand\w*\b[^.!?\n]{0,20}\b(?:benachrichtig\w*|informier\w*|einladen|sagen|bescheid)\b`,
  String.raw`\b(?:benachrichtig|informier|verschick|versend|schick|send|sag|mail)\w*\b(?!\s+(?:mir|uns|mich)\b)[^.!?;\n]{0,40}\b(?:nicht|nichts|niemand\w*)\b`,
  String.raw`\b(?:nicht|nichts)\s+(?:davon\s+)?(?:benachrichtigen|informieren|verschicken|versenden|senden|mitbekommen|erfahren)\b`,
].join('|'), 'i');
const NOT_INVITED_DE = /\blade?\b[^.!?;\n]{1,30}\bnicht\s+ein\b|\bnicht\s+einladen\b/i;
/** The person orders that the guests are told: "and invite them", "notify everyone", "lade Sam und Ana ein". */
const TELL_THEM = /(?:^|[.!?;,:\n]\s*|\b(?:and|then|also|please|to)\s+)(?:notify|inform|tell|invite|e-?mail)\s+(?!me\b|us\b|my\b|no\b|nobody\b)\S|\blet\s+(?!me\b|us\b|my\b)[^.!?\n]{1,30}\bknow\b|\bsend\s+(?:them|him|her|out|the|an?)?\s*(?:the\s+|an?\s+)?invit\w*|(?:^|[.!?;,:\n]\s*|\bund\s+)(?:lade?\b(?![^.!?\n]*\bnicht\b)[^.!?\n]{1,50}\bein\b|(?:informiere|benachrichtige)\b(?![^.!?\n]*\bnicht\b)\s+\S)/i;

/**
 * True when the guests of an event are not to be mailed. Core then leaves them off a new event, or changes the event without mail, and
 * the card says so before the person approves. When it is not clear who is meant, it is true: mail that went out cannot be called back,
 * and a card that says "no mail" can be answered. It is false when only something else is not to be sent ("don't send the agenda yet"),
 * and when the person orders that the guests are told while somebody else is not ("invite Sam and Ana, don't invite Tom").
 */
export function saysNobodyMailed(requestText: string | null | undefined): boolean {
  const text = plain(requestText);
  if (NOBODY.test(text)) return true;
  let unclear = NOT_INVITED_DE.test(text);
  let others = text;
  for (const m of text.matchAll(NOT_TO_PEOPLE)) {
    others = others.replace(m[0], ' ');
    const verb = m[1].toLowerCase(); const about = m[2] ?? '';
    if (MYSELF.test(about) || MY_OTHERS.test(about)) continue;
    if (verb === 'let' && !/\bknow\b/i.test(about)) continue;
    if (verb === 'be' && !/\b(?:notified|told|informed|invited|e-?mailed)\b/i.test(about)) continue;
    if ((verb === 'get' || verb === 'receive') && !EVENT_MAIL.test(about)) continue;
    if (/^(?:send|e-?mail|mail)/.test(verb)) {
      if (EVENT_MAIL.test(about)) return true;
      if (OTHER_THING.test(about) || /^\s*it\s+(?:tomorrow|later|twice|again)\b/i.test(about)) continue;
      if (/^\s*(?:it|this|that|out|anything|them|yet|now)?\s*(?:out|yet|now|anything|please|about\s+it)*\s*$/i.test(about)) return true;
    }
    unclear = true;
  }
  return unclear && !TELL_THEM.test(others);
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
