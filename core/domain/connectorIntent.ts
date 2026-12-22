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

/**
 * Words that take something back or put it off, in English and German. Each one is read up to the next one, to "but" and to the end
 * of its clause. A comma ends it too, unless another verb of telling follows ("don't call, email or invite them").
 */
const TAKES_BACK = /\b(?:do\s+not|does\s+not|not|cannot|never|no|without|nobody|none|nor|skip|hold|avoid|refrain|omit|myself|ourselves|himself|herself|themselves|nicht|nichts|nie|kein\w*|ohne|niemand\w*|selbst|selber|nix|dont|doesnt|didnt|wont|cant|shouldnt|mustnt|neednt|isnt|arent)\b|\b\w+n't\b|\bw\/o\b/gi;
/** The verb or subject stands before these, so the whole clause counts: "I send it myself", "benachrichtige die Gäste nicht". */
const LOOKS_BACK = /^(?:myself|ourselves|himself|herself|themselves|nicht|nichts|nix|nie|niemand\w*|kein\w*|selbst|selber)$/i;
const CLAUSE_END = /[.!?;\n]+|,(?!\s*(?:or\s+)?(?:e-?mail|mail|tell|notify|inform|invite|message|ping)\b)|\b(?:but|sondern)\b/i;
/** Anything that can reach a guest. Wide on purpose: a word too many only leads to a card that says "no mail". */
const TELLS = new RegExp(
  '\\b(?:send\\w*|sent|e-?mail\\w*|mail\\w*|invit\\w*|notif\\w*|notices?|inform\\w*|tell\\w*|told|know|hear\\w*|announc\\w*|alert\\w*|ping\\w*|shar(?:e|ed|ing)|messag\\w*|contact\\w*|updates?|mention\\w*|reveal\\w*|forward\\w*|publish\\w*|bother\\w*|disturb\\w*|warn\\w*|aware|find\\s+out|cancell?ations?|write|reply|see|notice'
  + '|\\w*schick\\w*|rausgeh\\w*|merk\\w*|sags|versend\\w*|send\\w*|einlad\\w*|lade?\\b[^]*\\bein|einzuladen|benachrichtig\\w*|informier\\w*|bescheid|sagen|sag\\b(?![^]*\\bab\\b)|schreib\\w*|nachricht\\w*|absagen?|erfahr\\w*|erfährt|mitbekomm\\w*|mitteil\\w*|mitzuteilen|erzähl\\w*|melde\\w*|wissen)\\b',
  'i');
const THE_GUESTS = /\b(?:guests?|attendees?|participants?|invitees?|every(?:one|body)|any(?:one|body)|people|ppl|folks|team|group|class|family|friends|colleagues|board|members?|them|him|her|others|gäste\w*|teilnehmer\w*|eingeladene\w*|ihm|ihn|ihnen|alle|allen|leute\w*|kollegen)\b/i;
const EVENT_MAIL = /\b(?:invites|invitations?|notifications?|notices?|cancell?ations?|updates|e-?mails|mails|messages|einladung\w*|benachrichtigung\w*|absagen?|nachricht\w*)\b|\b(?:an?|the|any|no|his|her|their|calendar|meeting|without|eine?|keine?|ohne)\s+(?:calendar\s+|meeting\s+)?(?:invite|update|message|e-?mail|mail)\b/i;
const SENT_BARE = /\b(?:send\w*|share|forward)\s+(?:out\s+)?(?:it|this|that|anything|out|yet|now)\b|\bsend\w*\s*$|\b(?:verschick|schick|send)\w*\b[^]*\bnichts\b|\bnichts\s+(?:verschicken|schicken|senden)\b/i;
/** Things that are sent beside an event. Not sending them says nothing about the guests, unless the guests are named with them. */
const OTHER_THING = /\b(?:agenda|minutes|notes|invoices?|bills?|reminders?|cop(?:y|ies)|reports?|files?|links?|documents?|slides|presentations?|contracts?|offers?|quotes?|drafts?|attachments?|recordings?|newsletters?|protokoll\w*|rechnung\w*|folien|unterlagen|dateien?|präsentation\w*|vertrag|angebot\w*|erinnerung\w*|bericht\w*)\b/i;
const TO_MYSELF = /\b(?:send|e-?mail|mail|notify|inform|tell|invite|remind|message|update|ping|alert)\s+(?:me|us)\b|\b(?:to|for)\s+(?:me|us)\b|\b(?:on|to)\s+my\s+(?:phone|mobile|computer|pc|laptop)\b|\b(?:schick|send|sag|gib|benachrichtig|informier|erinner)\w*\s+(?:bitte\s+)?(?:mir|mich|uns)\b|\bauf\s+mein\w*\s+(?:handy|telefon|pc|computer)\b/i;
/** Negations that take nothing back: "don't forget to tell them", "I never send updates late", "no emails after 6pm is our rule". */
const NOT_AN_ORDER = /^(?:\S+\s+)?(?:not\s+)?(?:forget|hesitate|worry)\b|^no\s+(?:later|earlier|longer|problem|rush)\b|^no\s+\S+\s+(?:after|before)\s+\d|^(?:not|cannot)\s+only\b/i;
/** Said to be done unseen, or later: "quietly", "send the invites later", "die Einladung schicke ich erst morgen". */
const UNSEEN_OR_LATER = /\b(?:silently|quietly|discreetly|secretly|stillschweigend|heimlich|unauffällig)\b|\bout\s+of\s+the\s+loop\b|\b(?:tell|told|inform\w*|invit\w*|notif\w*)\b[^.!?;,]{0,30}\b(?:in\s+person|by\s+me)\b|\binvit\w*\s+(?:comes?|goes)\b[^.!?;,]{0,15}\blater\b|\bbehalt\w*\b[^.!?;,]{0,20}\bfür\s+dich\b|\bkeep\s+(?:it|this|that)\s+(?:to\s+yourself|secret|quiet|between\s+us)\b|\b(?:send|notify|invite|inform|tell|e-?mail|mail)\b[^.!?;]{0,40}\b(?:later(?:\s+on)?\s*(?:$|[.!?;,])|once\s+(?:i|we)\b|after\s+(?:i|we)\b|when\s+(?:i|we)\b)|\b(?:schick|verschick|informier|benachrichtig|schreib|sag)\w*\b[^.!?;]{0,40}\b(?:später|erst)\b|\b(?:später|erst)\b[^.!?;,]{0,40}\b(?:verschicken|schicken|informieren|benachrichtigen|einladen)\b/i;
/** The person orders that somebody is told: "and invite them", "notify everyone", "lade Sam und Ana ein". */
const TELL_THEM = /(?:^|[.!?;,:\n]\s*|\b(?:and|then|also|please|to)\s+)(?:notify|inform|tell|invite|e-?mail)\s+(?!me\b|us\b|my\b)\S|\blet\s+(?!me\b|us\b|my\b)[^.!?\n]{1,30}\bknow\b|\bso\s+(?:that\s+)?the\s+(?:guests|attendees|participants|team)\s+(?:get|know|are\s+told)\b|\bsend\s+(?:them|him|her|out|the|an?)?\s*(?:the\s+|an?\s+)?invit\w*|(?:^|[.!?;,:\n]\s*|\bund\s+)(?:lade?\b[^.!?\n]{1,50}\bein\b|(?:informiere|benachrichtige)\s+\S)/i;
/** A sentence of its own at the end that settles it: "… Notify them." Not "Tell them when the room is fixed". */
const TELL_THEM_LAST = /(?:^|[.!?;\n]\s*)(?:(?:and|please|then)\s+)*(?:notify|inform|tell|invite|e-?mail)\s+(?:them|him|her|everyone|everybody|all|the\s+(?:guests|attendees|participants|team))(?:\s+(?:now|too|please))?\s*[.!]*\s*$/i;
const SMALL_WORDS = new Set('about after again also and any anything before don does for from have just may meeting must need not now off one only out please should some something still that the their then there this until want when will with without would yet you your friday monday tuesday wednesday thursday saturday sunday today tomorrow aber auch bitte dem den der des die das ein eine einen mit noch oder schon und von zum zur send sent tell told notify email mail invite inform know let'.split(' '));
const wordsOf = (s: string): string[] => (s.toLowerCase().match(/[\p{L}]{3,}/gu) ?? []).filter((w) => !SMALL_WORDS.has(w));

/**
 * True when the guests of an event are not to be mailed. Core then adds a new event without them, or changes the event without mail,
 * and the card says so before the person approves.
 *
 * It does not try to know every way to say "don't tell them": each word that takes something back ("not", "without", "myself", "nicht")
 * counts when its clause is about telling or sending anything, unless that is clearly something else. A wrong "no mail" stands on the
 * card and is put right with one sentence; a mail that went out cannot be called back.
 */
export function saysNobodyMailed(requestText: string | null | undefined): boolean {
  // The name of an event is no order: name it "Quietly brilliant ideas".
  const text = plain(requestText).replace(/"[^"]*"|“[^”]*”|„[^“”]*[“”]/g, ' ');
  if (TELL_THEM_LAST.test(text) && !/^\s*(?:notify|inform|tell|invite|e-?mail)/i.test(text)) return false;
  if (UNSEEN_OR_LATER.test(text)) return true;
  const parts: Array<{ part: string; from: number; to: number }> = [];
  const found = [...text.matchAll(TAKES_BACK)];
  for (const [i, m] of found.entries()) {
    const rest = text.slice(m.index, found[i + 1]?.index ?? text.length);
    const end = m.index + (rest.slice(m[0].length).search(CLAUSE_END) + 1 ? m[0].length + rest.slice(m[0].length).search(CLAUSE_END) : rest.length);
    let from = m.index;
    if (LOOKS_BACK.test(m[0])) {
      const before = text.slice(0, m.index); let start = 0;
      for (const e of before.matchAll(new RegExp(CLAUSE_END.source, 'gi'))) start = e.index + e[0].length;
      from = Math.max(start, 0);
    }
    parts.push({ part: text.slice(from, end).trim(), from, to: end });
  }
  let others = text;
  for (const p of parts) others = others.slice(0, p.from) + ' '.repeat(p.to - p.from) + others.slice(p.to);
  const told = TELL_THEM.test(others);
  return parts.some(({ part, from }) => {
    if (!TELLS.test(part) || NOT_AN_ORDER.test(part)) return false;
    const lead = text.slice(Math.max(0, from - 12), from);
    if (/\b(?:i|we)\s+$/i.test(lead) && /^(?:never|(?:do\s+not|don't)\s+know)\b/i.test(part)) return false;
    if (/\bich\s+(?:will|möchte)\s+keine?n?\b/i.test(part) && /\bbekommen\b/i.test(part)) return false;
    // "He doesn't know the address, so put it in": about what somebody knows, not about telling.
    if (/^(?:doesn'?t|does\s+not|don'?t|do\s+not|didn'?t|hasn'?t|haven'?t|not)\s+(?:know|heard?)\s+(?:the|how|where|which|what|who|his|her|their|my|our)\b/i.test(part)) return false;
    const guests = THE_GUESTS.test(part);
    if (TO_MYSELF.test(part) && !guests) return false;
    // The same person or group as in the rest of the message: "my 1:1 with my boss … don't notify my boss".
    const rest = new Set(wordsOf(others)); const known = wordsOf(part.replace(/\p{L}+'s\b/gu, ' ')).some((w) => rest.has(w));
    if (told && /\b(?:my|mein\w*)\s+\p{L}/iu.test(part) && !guests && !known) return false;
    const mail = EVENT_MAIL.test(part);
    if (OTHER_THING.test(part) && !guests && !mail) return false;
    if (!told) return true;
    // Somebody is to be told, so a negation about one other person ("don't invite Tom") leaves the guests alone.
    if (/\bit\s+(?:tomorrow|later|twice|again)\b/i.test(part)) return false;
    return guests || mail || known || SENT_BARE.test(part) || /\p{Lu}\p{L}+\s+(?:and|or|und|oder)\s+\p{Lu}/u.test(part);
  });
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
export function judgeCalendarMutationIntent(toolName: string, requestText: string | null | undefined): ConnectorIntentVerdict {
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
export function judgeConnectorMutationIntent(toolName: string, requestText: string | null | undefined): ConnectorIntentVerdict {
  const calendar = judgeCalendarMutationIntent(toolName, requestText);
  if (!calendar.allowed) return calendar;
  return judgeGmailMutationIntent(toolName, requestText);
}
