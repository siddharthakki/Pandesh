/**
 * After a turn Core sometimes asks the model once more to carry out what its reply announced. In a measured run (Build 343,
 * 22 Dec 2026) that made files and ran commands nobody had asked for: "I have only one worker" about a plan ended in three
 * executed commands, and a finished shopping note was written to a file and opened, because its last line offered to draft
 * another one. So after a message that is clearly talk, the push may only look things up.
 *
 * The doubt goes the other way: orders come in every form ("I need a spreadsheet of my expenses", "The tests are failing, get them
 * green"), and no list of verbs holds them. A message that is not clearly talk is pushed as before, and the usual cards and rules
 * decide.
 */

const AGREES = /^\s*(?:yes|yep|yeah|sure|ok(?:ay)?|alright|please\s+do|go\s+(?:ahead|on)|do\s+(?:it|that|this|so|them)|continue|proceed|carry\s+on|ja|klar|gerne|mach|weiter|los)\b/i;
/** "Can you explain ...?" asks for what follows, so the question mark says nothing. */
const POLITE = /^(?:(?:hey|hi|hello|bro|pandesh|please|now|so|and|then|ok(?:ay)?|bitte)[\s,]+)*(?:(?:can|could|would|will)\s+you|(?:kannst|könntest|würdest)\s+du(?:\s+mir)?)\s+(?:please\s+|bitte\s+)?/i;
const QUESTION = /^(?:(?:and|but|so|or|then|und|aber)\s+)?(?:what|which|who|whose|when|where|why|how|is|are|was|were|does|did|should|shall|has|have|had|can\s+(?:i|we|it|this|that|any|these|those)|could\s+(?:i|we|it|this|that|any)|would\s+(?:it|this|that|more|a|an|the)|will\s+(?:i|we|it|this|that|the)|do\s+(?:i|we|they|these|those)|do\s+you\s+(?:know|think|remember|like)|was|welche\w*|wer|wann|wo|warum|wieso|wie|ist|sind|soll|sollte|darf|muss|gibt)\b/i;
/** A question that is really a wish: "Is there a way you could rename these?", "Why don't you open it?" */
const WISH_AS_QUESTION = /\b(?:you\s+(?:can|could|would|will)|(?:don'?t|can'?t|couldn'?t)\s+you|for\s+me|please|bitte|für\s+mich)\b/i;
/** The person tells about themselves; a wish, or a second part that may be an order, is not that. */
const ABOUT_THEMSELVES = /^(?:actually\s+|but\s+|and\s+|well\s+)?(?:i|i'm|i've|we|my|our|ich|wir|mein\w*|unser\w*)\b/i;
const MAY_BE_A_WISH = /\b(?:want\w*|need\w*|wish|(?:would|'d)\s+(?:like|love|prefer)|hoping|expect|please|you|brauche\w*|möchte\w*|will|hätte\w*|bitte|du)\b|[,;:]|\b(?:and|so|then|und)\b/i;
/** Asks for words in the chat ... */
const TELL = /^(?:please\s+|bitte\s+|now\s+|just\s+)?(?:give|tell|show)\s+(?:me|us)\b|^(?:please\s+|bitte\s+|now\s+|just\s+)?(?:explain|describe|summari[sz]e|suggest|recommend|compare|define|brainstorm|list|plan|translate|erklär\w*|beschreib\w*|nenn\w*|übersetz\w*|vergleich\w*)\b/i;
/** ... unless they are to end up somewhere else, to come at a time of their own, or the thing asked for is no text. */
const SOMEWHERE_ELSE = /\b(?:save|store|send|open|file\s+it|speicher\w*|schick\w*|öffne\w*)\b|\b(?:every\s+\w+|daily|weekly|monthly|tomorrow|tonight|at\s+\d|jede\w*|täglich|morgen)\b|\.[a-z][a-z0-9]{1,4}\b|\b(?:in(?:to)?|to|as|on|als|auf)\s+(?:(?:an?|the|my|this|our|ein\w*|mein\w*)\s+)?(?:\w+\s+)?(?:files?|folders?|spreadsheets?|excel|word|pdf|documents?|zip|desktop|usb|calendar|e-?mail|datei|ordner|kalender)\b|\b(?:an?|the|my|this|another|ein\w*)\s+(?:\w+\s+){0,2}(?:files?|folders?|spreadsheets?|documents?|pdf|zip|presentation|reminder|task|appointment|app|website|picture|image|video|datei|ordner|termin)\b/i;

function talks(sentence: string): boolean {
  if (AGREES.test(sentence)) return false;
  const polite = POLITE.test(sentence); const text = sentence.replace(POLITE, '').trim();
  if (TELL.test(text)) return !SOMEWHERE_ELSE.test(text);
  if (polite) return false;
  if (QUESTION.test(text)) return !WISH_AS_QUESTION.test(text);
  return ABOUT_THEMSELVES.test(text) && !MAY_BE_A_WISH.test(text);
}

/** Every sentence of the message is a question, a statement of the person about themselves, or a request for text in the chat. */
export function clearlyTalk(message: string): boolean {
  const sentences = String(message ?? '').trim().split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  return sentences.length > 0 && sentences.every(talks);
}

const ANNOUNCES = /\b(?:let me|i'll|i will|now i(?:'ll| will)|next,? i(?:'ll| will)|i am going to|i'm going to)\s+(?:now\s+|then\s+|go ahead and\s+)?(?:build|create|write|generate|make|run|verify|open|fix|update|save|put|assemble|render|draft|correct|change|replace|adjust|edit|rewrite|re-?write|apply|finish|complete|add)\b/i;
/** "I am now appending the line and saving the file": said, and the turn ended there. */
const DOING_NOW = /\bi(?:'m| am) (?:now |currently |just )(?:build|creat|writ|generat|mak|runn|verify|open|fix|updat|sav|putt|chang|replac|adjust|edit|apply|add|append|insert|mov|renam|copy|typ)ing\b|(?<!\p{L})ich (?:werde|füge|schreibe|ändere|speichere|erstelle|öffne|kopiere|verschiebe|ersetze|trage)\s[^.?!]{0,80}(?<!\p{L})(?:jetzt|nun)(?!\p{L})|(?<!\p{L})(?:jetzt|nun) (?:füge|schreibe|ändere|speichere|erstelle|öffne|kopiere|verschiebe|ersetze|trage|werde) ich(?!\p{L})/iu;
/** "Tell me the wording and I'll draft that": it waits for the person, so there is nothing to carry out yet. */
const OFFER = /\b(?:if|once|when|as soon as)\s+you\b|\b(?:tell|give|send|show)\s+me\b|\blet me know\b|\bwould you like\b|\bjust say\b|\bsay the word\b|\bshould you\b/i;

/** The last paragraph of a reply says that the model does something next, and does not make it depend on the person. */
export function announcesNextStep(tail: string): boolean {
  if (/\?\s*$/.test(tail)) return false;
  return tail.split(/(?<=[.!?])\s+|\n/).some((sentence) => (ANNOUNCES.test(sentence) || DOING_NOW.test(sentence)) && !OFFER.test(sentence));
}

/** Asking these specialists is looking something up: they only read and report. */
export const asksAReader = (tool: string, args: unknown): boolean => tool === 'delegate_to_agent' && /^(?:research|reviewer)$/.test(String((args as { agent?: unknown } | null)?.agent ?? ''));

export const NOT_ASKED_REFUSAL = 'NOT DONE (refused by Pandesh Core): the message of the person reads as a question or a remark, not as an order to create, change, run, open or send something. Answer it in the chat; you may offer this as a question.';
