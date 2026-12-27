/**
 * Does a request ask Pandesh to make something happen outside the chat (a file, an app, an image, a sent message, a reminder...)?
 * Only then can a turn end "with nothing built" and be handed to a stronger model, and only then is a missing tool call a failure.
 *
 * One general rule, not a list of phrases: a request is an ACTION when it has an action verb AND names a destination that is not
 * the reply: an artifact kind that is the OBJECT of the verb (file, image, app, backup...), a path or file extension, a side-effect
 * verb (send, save, delete, install...) or an object that lives in a tool (reminder, calendar event, task, Gmail). Everything else,
 * including "write a haiku", "draft a reply", "outline a plan", "write a SQL query", "write speaker notes", is content generation:
 * the answer IS the reply text. An explicit "just show me / draft only" or a negated action ("don't send it") puts the destination
 * back in the reply.
 */
import { namedOutputFiles } from './deliverableLedger';
import { changesSomething, thingToMake, type ThingKind } from './makingThing';
const ACTION_VERB = /\b(?:copy|restore|extract(?!\s+(?:(?:the|all|every|these|those|my|any)\s+)?(?:contacts?|names?|numbers?|dates?|text|data|tables?|key|figures?|items?|rows?|columns?|amounts?|emails?|addresses|entities|information|details|facts|lines?|sentences?|quotes?|values?|keywords?|totals?|prices?|links?|phone)(?![-.\w]))|unzip|synchroni[sz]e|build|create|make|write|generate|draft|fix|add|delete|install|organi[sz]e|save|open|move|rename|send|schedule|book|convert|export|download|upload|print|publish|post|set up)\b/i;

/** Kinds of artifact: output that exists outside the reply. "Website" tolerates one stray space ("web site", and the owner's
 * live 2026-12-01 typo "we bsite", which classified a build request as a question). */
const ARTIFACT_WORDS = 'files?|folders?|director(?:y|ies)|pdfs?|docx?|xlsx?|pptx?|csv|spreadsheets?|slides?|slide ?deck|deck|presentations?|html|images?|pictures?|photos?|videos?|audio|logos?|w ?e ?b ?s ?i ?t ?es?|web\\s*pages?|apps?|applications?|widgets?|dashboards?|plugins?|backups?|archives?|zip|repos?|repositor(?:y|ies)|games?';
const ARTIFACT_KIND = new RegExp('\\b(?:' + ARTIFACT_WORDS + ')\\b', 'i');

/** A compound noun whose head is text ("video script", "page title", "ad copy"): the artifact word only describes the text. */
const MODIFIER_OF_TEXT = new RegExp('\\b(?:' + ARTIFACT_WORDS + '|invit(?:e|ation)s?|reminders?|tasks?|events?)\\s+(?:script|concept|idea|outline|plan|storyboard|text|wording|notes?|description|caption|title|summary|brief|ad|copy)\\b', 'gi');

/** The artifact is the OBJECT of a producing verb ("write a python app", "create a backup", "make an image"), not what the text is about. */
const PRODUCED_ARTIFACT = new RegExp('\\b(?:build|create|make|write|generate|draft|prepare|compose|design)\\s+(?:(?:an?|the|my|some|new|short|small|simple|quick|\\S+)\\s+){0,3}?(?:' + ARTIFACT_WORDS + ')\\b', 'i');

/**
 * A request to build something that runs in a browser: a page, site, game or small web app (Build 255). Such a build
 * is checked by running it (verify_web_artifact), so the request also selects the browser tools.
 */
export const BUILD_WEB_REQUEST = /\b(?:build|create|make|write|code|program|develop|design|generate)\s+(?:(?:me|us|an?|the|my|some|new|small|simple|quick|little|working|playable|interactive|\S+)\s+){0,4}?(?:games?|w ?e ?b ?s ?i ?t ?es?|web\s*pages?|(?:landing|home)\s*pages?|pages?|html|web\s*apps?|apps?|calculators?|quiz(?:zes)?|dashboards?|widgets?|simulators?|visuali[sz]ations?|tools?|timers?|clocks?|to-?do lists?|cubes?|puzzles?)\b|\b(?:snake|tetris|pong|breakout|tic[- ]?tac[- ]?toe|sudoku|minesweeper|2048|flappy|chess|memory)\s+game\b|\.html?\b/i;

/** Verbs that act on an existing thing: any artifact named is their target. */
const VERB_LEAD = '(?:^|[.!?;,\\n:]\\s*|\\b(?:please|kindly|and|then|also|to|can you|could you|would you|will you|you|let\'s|should|must|need to|want to|that|which|who|or|so|will|would|can|could|may|might|shall)\\s+)(?:(?:now|just|also|quickly|first|then)\\s+)?';
/** In verb position only: "the exact fix commands" is a noun, "fix the typo in README.md" is a request. */
const ACTS_ON = new RegExp(VERB_LEAD + '(?:organi[sz]e|fix|convert|add|edit|update|clean|compress|merge|split)\\b(?!-)', 'i');

/** A path or a file name with an extension. */
const PATH_OR_EXTENSION = /\b[A-Za-z]:[\\/]|\w\.[a-z][a-z0-9]{1,4}\b/;

/** A path named as the place the output goes ("into summary.md", "to D:\out", "called notes.txt"), not merely mentioned as the subject. */
const PATH_AS_DESTINATION = /\b(?:to|into|as|called|named)\s+(?:the |a |an )?(?:[A-Za-z]:[\\/]|\S*\w\.[a-z][a-z0-9]{1,4}\b)/i;

/** A producing verb directly followed by a file name ("create index.html"). */
const PRODUCED_FILE = /\b(?:create|make|write|generate|build)\s+(?:an?\s+|the\s+)?(?:\w+\s+)?\S*\w\.[a-z][a-z0-9]{1,4}\b/i;

/** Code written INTO a named file ("write a unit test in tests/add.test.ts"); "the commands to run the tests in tests/x.py" has too many words between verb and noun to match. */
const CODE_INTO_FILE = /\b(?:create|make|write|generate|build|add)\s+(?:an?\s+|the\s+|some\s+)?(?:[\w-]+\s+){0,3}(?:tests?|scripts?|modules?|classes|functions?|components?)\s+(?:in|into|at|under)\s+\S*\w\.[a-z][a-z0-9]{1,4}\b/i;

/** Verbs whose whole point is a side effect somewhere else. */
const SIDE_EFFECT_VERB = '(?:copy|restore|extract(?!\\s+(?:(?:the|all|every|these|those|my|any)\\s+)?(?:contacts?|names?|numbers?|dates?|text|data|tables?|key|figures?|items?|rows?|columns?|amounts?|emails?|addresses|entities|information|details|facts|lines?|sentences?|quotes?|values?|keywords?|totals?|prices?|links?|phone)(?![-.\\w]))|unzip|synchroni[sz]e|send|save|export|download|upload|install|delete|remove|rename|move|open|launch|print|publish|schedule|book|remind(?:er)?|post\\s+(?:it|this|that|to))(?:s|es|d|ed|ing)?\\b(?!-)';
/** Only in VERB position: at the start of a clause or after "please / and / then / to / can you ...". "print(items[5])" and "a medication schedule table" are not requests to print or schedule. */
const SIDE_EFFECT = new RegExp('(?:^|[.!?;,\\n:]\\s*|\\b(?:please|kindly|and|then|also|to|can you|could you|would you|will you|you|let\'s|should|must|need to|want to|that|which|who|or|so|will|would|can|could|may|might|shall)\\s+)(?:(?:now|just|also|quickly|first|then)\\s+)?' + SIDE_EFFECT_VERB, 'i');

/** Objects that live in a tool rather than in the reply. */
const TOOL_OBJECT_WORDS = 'reminders?|calendar events?|appointments?|invit(?:e|ation)s?|tasks?|labels?|filters?|gmail|draft in|routines?';
/**
 * Build 309: the tool object must be what the verb acts on, the same rule PRODUCED_ARTIFACT applies to artifacts ("set a
 * reminder", "create two tasks", "add it to my calendar"), not the topic of text ("draft a message to a teacher about an
 * appointment request" is a message about an appointment; master suite v2 MS-18-05 was escalated to another model as
 * "nothing built"). The object may follow the verb within three words, or be the place the verb puts something.
 */
const TOOL_OBJECT_OF_VERB = new RegExp('\\b(?:' + ACTION_VERB.source.slice(5, -3) + '|set|cancel|update|change|label|archive)\\s+(?:(?:an?|the|my|some|new|this|that|\\S+)\\s+){0,3}?(?:' + TOOL_OBJECT_WORDS + ')\\b|\\b(?:to|in|into|on|from)\\s+(?:my\\s+|the\\s+|our\\s+)?(?:calendar|gmail|tasks?|reminders?|inbox)\\b', 'i');
/**
 * The object can be a pronoun that stands for a tool object named earlier in the message ("check my reminders, then add
 * one for 6 pm"). Only verbs that put something into a tool; "draft one" or "make it shorter" stay text.
 */
const PRONOUN_TOOL_OBJECT = /\b(?:add|create|set(?:\s+up)?|schedule|book)\s+(?:one|another|it|them)\b/i;
const TOOL_OBJECT_NAMED = new RegExp('\\b(?:' + TOOL_OBJECT_WORDS + ')\\b', 'i');

/** The destination is the reply: "just show me", "draft only", "show me what you would add". */
const REPLY_DESTINATION = /\b(?:draft|text|wording|outline)\s+only\b|\b(?:just|only)\s+(?:show|tell|list|give|write)\b|\bshow me what\b|\b(?:explain(?:ing)?|explanation)\s+only\b|\bjust explain\b/i;

/** "Add up the Amount column", "add these together": arithmetic, answered in the reply. Not "add a file". */
const ARITHMETIC_ADD = /\badd(?:ing)?\s+(?:up|together)\b|\badd\s+(?:up\s+)?(?:the\s+|all\s+|these\s+|those\s+)?(?:numbers?|figures?|amounts?|totals?|values?|column|rows?)\b/gi;

/** "Don't send anything", "without saving it": a refusal of the action is not a request for it. */
const NEGATED_ACTION = /\b(?:do\s*not|don'?t|dont|never|without|no need to|not to)\s+(?:\w+\s+){0,2}?(?:send|sending|save|saving|create|creating|write|writing|open|opening|install|installing|build|building|make|making|post|posting|delete|deleting|add|adding|book|booking|schedule|scheduling|change|changing|touch)\b[^.!?\n]*/gi;

/** "Save 6000 euros", "save money": saving in the financial sense is not saving a file. */
const SAVE_MONEY = /\bsav(?:e|ing)\s+(?:up\s+)?(?:[0-9€$£]|money|time|energy|costs?|up\b)/gi;

/**
 * The user's own words without the material they pasted for the model to work on: quoted text, `code`, and a long block after a colon
 * that holds line breaks or code characters. "Translate to German: "Please send the contract"" asks for a translation, not a send.
 */
export function withoutPastedData(text: string): string {
  const t = String(text ?? '')
    // Build 309 (master suite v2, CI-025/MS-17), the case this function's own doc names: "Translate into German: Please
    // send the updated quotation by Friday." was read as a send, because only long or multi-line material after a colon
    // counted as pasted. After a text-work instruction and its colon, the rest is the material, whatever its length.
    .replace(/^(\s*(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:translate|rephrase|reword|rewrite|proofread|correct|polish|shorten|summari[sz]e|paraphrase)\b[^:\n]{0,60}):[\s\S]+$/i, '$1 text')
    .replace(/"[^"\n]{8,}"|“[^”]{8,}”|`[^`]+`/g, ' ')
    .replace(/:[ \t]*(?=[^\n:]*[\n(){}=\[\]][\s\S]{25,}$)[\s\S]+$/, ' ');
  return t;
}

export function asksToMakeSomething(requestText: string): boolean {
  const original = withoutPastedData(String(requestText ?? ''));
  if (plansAndAsks(original)) return false;
  const text = original.replace(ARITHMETIC_ADD, ' sum ').replace(NEGATED_ACTION, ' ').replace(SAVE_MONEY, ' ').replace(MODIFIER_OF_TEXT, ' text ');
  if (!ACTION_VERB.test(text)) return false;
  if (REPLY_DESTINATION.test(original)) return false;
  return PRODUCED_ARTIFACT.test(text) || CODE_INTO_FILE.test(text) || PATH_AS_DESTINATION.test(text) || PRODUCED_FILE.test(text) || (ACTS_ON.test(text) && PATH_OR_EXTENSION.test(text)) || SIDE_EFFECT.test(text) || TOOL_OBJECT_OF_VERB.test(text) || (PRONOUN_TOOL_OBJECT.test(text) && TOOL_OBJECT_NAMED.test(text)) ||(ACTS_ON.test(text) && ARTIFACT_KIND.test(text));
}

/** A clause that asks how something is done, or for an explanation: the answer is the reply ("How do I set a reminder in Windows 11?"). */
const HOW_TO_QUESTION = /^\s*(?:(?:so|and|but|ok(?:ay)?|hi|hey|please)[,\s]+)*(?:how|what|why|where|when|which|who|whose|is|are|was|were|does|did|do\s+(?:you|i|we)|can\s+(?:i|we)|could\s+(?:i|we)|should\s+(?:i|we)|would\s+it|will\s+it)\b|\b(?:explain|describe|tell\s+me\s+(?:how|why|what|about|whether|if)|show\s+me\s+how|walk\s+me\s+through|instructions?\s+(?:for|to|on))\b/i;

/**
 * Build 257: a hypothetical question ("If 3 printers print 3 pages in 3 minutes, how many minutes do 6 printers need to
 * print 6 pages?"): the verbs belong to the scenario, and the answer is the reply. Routing qualification 2026-12-03:
 * every model answered it correctly and every turn was judged "advice instead of action" (reason-02, 0/15).
 */
const HYPOTHETICAL_QUESTION = /^\s*(?:(?:so|and|but|ok(?:ay)?)[,\s]+)*(?:if|suppose|assuming|imagine|say)\b[^?]*?[,;:]\s*(?:then\s+)?(?:how|what|which|who|when|where|why|is|are|does|do|would|will|can)\b[^?]*\?\s*$/i;

/** A request for a reminder, in any polite form ("Could you remind me at 9?", "set a reminder for 5 pm"). */
const REMINDER_REQUEST = /\bremind\s+(?:me|us|him|her|them)\b|\b(?:set|create|add|make|schedule|put\s+in)\s+(?:me\s+)?(?:a|an|the|my)?\s*(?:\w+\s+)?reminders?\b/i;
/**
 * Live run 2026-12-10 (tools suite P2): "Remind me, what did I say I like?" asks to RECALL, and was judged an action and stamped
 * NOT DONE. A clause that starts "remind me" and then asks a question ending in "?" is a question about what was said; a request for a
 * reminder ("remind me to ...", "remind me at 5") is not a question and is unchanged.
 */
const RECALL_QUESTION = /\bremind\s+(?:me|us)\s*[,:]?\s+(?:what|who|where|which|how|why|did|do|does|was|were|is|are|have|had)\b[^.!]*\?\s*$/i;

/**
 * Everyday phrasings measured as missed on 2026-12-01 (P1 audit, 7 of 45 synthetic everyday prompts): each one names a
 * destination outside the reply in its own words, so it is an action like any other. One pattern per kind of destination.
 * "Make sure I don't forget to …" is a reminder; "Jot down …" / "Add to my notes …" is a note; "Forget my …" changes
 * memory; "Draft a reply to the latest email" is a reply to a message that lives in Gmail; "Turn notes.txt into a PDF"
 * makes a file.
 */
const FORGET_TO_REMINDER = /\bmake\s+sure\s+(?:i|we)\s+(?:don'?t|do\s+not|never)\s+forget\s+to\b/i;
/**
 * "Can you make sure I don't forget to call mum on Sunday at 6pm?", "Don't let me forget the bins tomorrow", "Nicht vergessen: Sonntag 18 Uhr
 * Mama anrufen": with a time it is a reminder, however it is worded (2026-12-23: only the memory tools were offered, and "don't forget" went
 * into memory). "Don't forget that my flight is at 6" tells Pandesh a fact and stays one.
 */
const NOT_TO_FORGET = /\b(?:(?:make|making)\s+(?:sure|certain)|see\s+to\s+it|ensure)\s+(?:that\s+)?(?:i|we)\s+(?:don'?t|don’t|do\s+not|never|won'?t|won’t)\s+forget\b|\b(?:don'?t|don’t|do\s+not|never)\s+let\s+(?:me|us)\s+forget\b|\b(?:so|that)\s+(?:i|we)\s+(?:don'?t|don’t|do\s+not|won'?t|won’t)\s+forget\b|\b(?:i|we)\s+(?:must\s*n[o']t|must\s+not|can'?t|can’t|cannot|shouldn'?t|shouldn’t)\s+forget\b|(?<![\p{L}])nicht\s+(?:zu\s+)?vergess(?:en|e|t)(?![\p{L}])(?!\s*,?\s+dass(?![\p{L}]))|(?<![\p{L}])lass\s+(?:mich|uns)\b[^.!?\n]{0,80}?(?<![\p{L}])nicht\s+vergessen(?![\p{L}])/iu;
const A_TIME = /\b(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|noon|midnight|next\s+(?:week|month)|this\s+(?:morning|afternoon|evening|weekend)|\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)|at\s+\d{1,2}(?::[0-5]\d)?|in\s+(?:\d+|an?|one|two|three|four|five|ten|half\s+an?)\s+(?:minutes?|mins?|hours?|days?|weeks?))\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b\d{1,2}(?:[.:][0-5]\d)?\s*uhr\b|\b\d{1,2}\.\s?\d{1,2}\.|(?<![\p{L}])(?:heute|morgen|übermorgen|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|mittags?|abends?|nächste\w*\s+(?:woche|monat)|in\s+(?:\d+|eine[rmn]?|zwei|drei|vier|fünf|zehn)\s+(?:minuten?|stunden?|tag(?:en)?|wochen?))(?![\p{L}])/iu;
/** Something is not to be forgotten at a named time: a reminder. */
export function remindsAtATime(text: string): boolean { return requestClauses(text).some((c, i, all) => NOT_TO_FORGET.test(c) && A_TIME.test([c, all[i + 1] ?? ''].join(' '))); }

const NOTE_REQUEST = /^(?:(?:hey\s+)?pandesh[,:]?\s+)?(?:please\s+)?(?:jot\s+(?:(?:this|it|that)\s+)?down|jot\b|write\s+(?:this|it|that)\s+down|take\s+(?:a\s+)?note\b|add\s+(?:this\s+|it\s+|that\s+)?to\s+(?:my\s+)?notes?\b)/i;
const FORGET_REQUEST = /^(?:(?:hey\s+)?pandesh[,:]?\s+)?(?:please\s+|bitte\s+)?(?:forget\s+(?:my|that\s+(?:i|my|we)|about\s+my|what\s+(?:i\s+(?:said|told\s+you)|you\s+(?:know|saved|stored|remember)))|vergiss\s*,?\s+(?:bitte\s+)?(?:mein\w*|dass\s+(?:ich|mein\w*|wir)|was\s+(?:ich|du)))\b|\b(?:delete|remove|erase)\b[^.!?\n]{1,80}\bfrom\s+(?:your\s+|the\s+)?memory\b|\b(?:lösch\w*|entfern\w*)\b[^.!?\n]{1,80}\baus\s+(?:deinem\s+|dem\s+)?gedächtnis/i;
const REPLY_TO_MESSAGE = /\b(?:draft|prepare|write|compose)\s+(?:a\s+|an\s+)?(?:[\w-]+\s+){0,2}?(?:reply|response|answer)\s+to\s+(?:the|my|that|this|her|his|their|latest|last|most\s+recent)\b[^.?!\n]*?\b(?:e-?mails?|mails?|messages?|gmail)\b/i;
const CONVERT_INTO_FILE = /\b(?:turn|convert|export|save)\s+(?:[^.?!\n]|\.(?=\S)){1,80}?\s+(?:in)?to\s+(?:an?\s+)?(?:pdf|csv|xlsx|docx|excel|word\s+document|spreadsheet|file)\b/i;

/** The request's clauses (sentence ends followed by space, line breaks, semicolons); a dot inside "notes.txt" does not split. */
function requestClauses(text: string): string[] {
  return withoutPastedData(String(text ?? '')).split(/(?<=[.!?])\s+|\n+|;\s*/).map((c) => c.trim()).filter(Boolean);
}

/** Core's own words for what an order works on: a file by name, a program or its tests, an Office file. A letter or a table may otherwise stand in the chat. */
const WORKS_ON_A_FILE = /\b[\w-]+\.[a-z][a-z0-9]{1,4}\b|\b[A-Za-z]:[\\/]|--[a-z][\w-]*|\b(?:word|excel|powerpoint|docx|xlsx|pptx|pdf|csv)\b|\brun\s+the\s+tests?\b|\btests?\s+(?:laufen|ausführen)\b/i;
/** "Can you make the prices show ...", "let the button open ...", "kannst du machen, dass ...": something that is there is to behave differently. */
const TO_BEHAVE = /(?:^|[.!?\n]\s*|\b(?:please|pls|and|then)\s+|\b(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?)(?:please\s+)?(?:make|let|have|get)\s+(?!sense\b|sure\b|me\b|us\b)(?:(?!\b(?:what|how|why)\b)[^.!?\n]){1,80}?\s(?:show|print|display|accept|support|use|return|work|run|open|close|start|stop|count|sort|move|change|look|say|write|save|load|handle|ignore|skip|convert)\b|(?:^|[.!?\n]\s*|\bbitte\s+|\bdu\s+)(?:machst?|machen|sorge?)\b[^.!?\n]{0,20},?\s*dass\b/i;
/** The change is to something they both know: "it", "the title", "both". */
const THAT_ONE = /\b(?:it|this|that|these|those|them|the|both|all|every|my|our|es|sie|ihn|das|die|der|den|dem|beide\w*|alle\w*|diese\w*|mein\w*|unser\w*)\b/i;
const EXPLAIN_IT = /\b(?:make|making)\s+(?:any\s+|some\s+)?sense\b|\b(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?(?:explain|describe|tell|show\s+me\s+how|help\s+me\s+understand|clarify)\b/i;
/**
 * An order to make, change or repair something that is made of files, however politely it is put (2026-12-23: "Can you make me a ..." and "can you
 * make it nicer" were questions to Core, so a program written into the chat and into no file was recorded as "an answer, not a task").
 * `aboutFiles`: the chat works on files in a folder, so "make this nicer" means them; without that it can mean the text of the last answer.
 */
export function ordersWork(text: string, options: { aboutFiles?: boolean } = {}): boolean {
  const whole = withoutPastedData(String(text ?? ''));
  // "Make this nicer: Dear team, ...": the text to work on stands in the message.
  const all = /^[^:\n]{1,60}:\s+\S/.test(whole) && /^\W*(?:please\s+|bitte\s+)?(?:make|rewrite|improve|polish|shorten|mache?|formulier)\b[^:]{0,40}\b(?:it|this|that|text|es|das|den)\b/i.test(whole) && !WORKS_ON_A_FILE.test(whole) ? '' : whole;
  // "Use the calculator" orders the way to work, not a calculator; "add these numbers" is arithmetic.
  const said = all.replace(/(?:^|[.!?\n]\s*|\b(?:and|und|bitte|please)\s+)(?:use|using|with|benutze?|verwende?|nimm|nutze?)\b[^.!?\n]*/gi, ' ').replace(ARITHMETIC_ADD, ' sum ');
  if (!said.trim() || EXPLAIN_IT.test(said) || REPLY_DESTINATION.test(said)) return false;
  const file = WORKS_ON_A_FILE.test(said); const making = thingToMake(said, { folderOpen: options.aboutFiles === true });
  if (['page', 'game', 'app', 'slides', 'video'].some((k) => making.kinds.has(k as ThingKind))) return true;
  if (making.kinds.size) return making.kinds.has('script') && !file && options.aboutFiles !== true ? false : file || (options.aboutFiles === true && (making.change || making.kinds.has('script')));
  if ((!file || PERSON_PLANS.test(said)) && tellsAndAsks(said)) return false;
  const sentences = said.split(/[!?\n]+|\.(?=\s|$)/).map((s) => s.trim()).filter(Boolean);
  return (file || options.aboutFiles === true) && sentences.some((s) => (changesSomething(s) && (file || THAT_ONE.test(s))) || TO_BEHAVE.test(s));
}

const ASKS_PANDESH = /\b(?:can|could|would|will|won't)\s+(?:you|u)\b|\b(?:kannst|könntest|würdest|magst|willst)\s+du\b|\bplease\b|\bbitte\b/i;
/**
 * Something is told and a question follows: "Repair costs 180, a new one 450. Repair or replace?", "I want to change my job, where do I start?".
 * With a folder open the verbs in it counted as an order to change files, and a good answer was stamped NOT DONE (27 Dec 2026). A sentence
 * that begins with the verb ("Rename them, ok?") stays an order, unless it only names two choices.
 */
function tellsAndAsks(text: string): boolean {
  const t = text.trim();
  if (!/\?\s*$/.test(t) || ASKS_PANDESH.test(t)) return false;
  const parts = t.match(/[^.!?\n]+[.!?\n]*/g) ?? [];
  return !parts.some((p) => {
    if (/\b(?:or|oder)\b[^?]*\?\s*$/i.test(p)) return false;
    const first = /^\W*(?:(?:and|then|now|ok(?:ay)?|so|und|dann|jetzt)\s+)*([\p{L}]+)/iu.exec(p)?.[1] ?? '';
    return changesSomething(`${first} it`) || changesSomething(`${first} es`);
  });
}

/**
 * The person says what they themselves are going to do, and asks something about it: "I want to make the pancakes from recipe.txt for 7 people. How much
 * of everything?". The file is what they read from; a right answer was stamped NOT DONE because of it. "I want you to ..." is an order.
 */
const PERSON_PLANS = /(?:^|[.!?\n,]\s*)\W*(?:(?:i|we)(?:\s*['’](?:d|m|re|ll))?\s+(?:(?:would|am|are|will)\s+)?(?:want|like|need|plan|planning|going|have|hope|love)\s+to|(?:ich|wir)\s+(?:will|möchten?|muss|wollen|müssen|werden?|würden?))\s/iu;
const plansAndAsks = (text: string): boolean => PERSON_PLANS.test(text) && tellsAndAsks(text);

export interface RequestKindOptions {
  /** The chat works on files in a folder (see ordersWork). */
  aboutFiles?: boolean;
  /** The request explicitly asks Pandesh to remember something (isMemorySaveIntent). */
  memorySave?: boolean;
  /** A conditional mutation detector ("if the file exists, delete it"): a clause it matches is not an action now. */
  isConditional?: (clause: string) => boolean;
}

/**
 * Verified completion, Rule J: does the request ask Pandesh to DO something (action) or to answer (answer)? Per clause:
 * an action is a memory-save request, a reminder request, or a clause asksToMakeSomething accepts, unless the clause is a
 * how-to question or a conditional instruction. When unclear, 'answer' (a question is never judged a failed action).
 */
export function classifyRequestKind(text: string, options: RequestKindOptions = {}): 'action' | 'answer' {
  if (remindsAtATime(text) || ordersWork(text, options)) return 'action';
  if (options.memorySave) return 'action';
  if (plansAndAsks(withoutPastedData(String(text ?? '')))) return 'answer';
  for (const clause of requestClauses(text)) {
    if (HOW_TO_QUESTION.test(clause) || RECALL_QUESTION.test(clause)) continue;
    if (HYPOTHETICAL_QUESTION.test(clause)) continue;
    if (options.isConditional?.(clause)) continue;
    if (REMINDER_REQUEST.test(clause) || FORGET_TO_REMINDER.test(clause) || NOTE_REQUEST.test(clause) || FORGET_REQUEST.test(clause)) return 'action';
    if (!NEGATED_REPLY_ACTION.test(clause) && (REPLY_TO_MESSAGE.test(clause) || CONVERT_INTO_FILE.test(clause))) return 'action';
    if (asksToMakeSomething(clause.replace(DELIVERED_IN_REPLY, ' tell me '))) return 'action';
  }
  return 'answer';
}

/**
 * The request asks for something to be told: a question, or "give me the sum", "list them", "wie viel". Together with a look-up that worked
 * and a reply it is an answer, also when the model kept a task record about it (2026-12-23: the right sum of three invoices was called
 * "NOT DONE, nothing was built" and given to a second model for 94 s). Never for a request that classifyRequestKind calls an action.
 */
const TELL_ME = /\?\s*$|\b(?:give|tell|show|send|get)\s+(?:me|us)\b|\b(?:how\s+(?:much|many|long|often)|what(?:'s|\s+is|\s+are|\s+was|\s+were)|which|who|when|where)\b|\b(?:list|sum\s+up|add\s+up|total|count|compare|summari[sz]e|look\s+up|check|find(?:\s+out)?)\b|(?<![\p{L}])(?:gib|sag|zeig|nenn|schick)e?\s+(?:mir|uns)(?![\p{L}])|(?<![\p{L}])(?:wie\s*viele?|welche[rsnm]?|wer|wann|wo|was|liste|summe|zähle?|vergleiche?|rechne|prüfe?|finde?|such)(?![\p{L}])/iu;
export function asksToBeTold(text: string, options: RequestKindOptions = {}): boolean {
  return classifyRequestKind(text, options) === 'answer' && !asksToMakeSomething(text) && requestClauses(text).some((c) => TELL_ME.test(c));
}

/** Opening a web page: a page, site or address after "open", in the same clause; never a ticket, file, app or account. */
const OPENS_WEB_PAGE = /\bopen(?:\s+up)?\b(?!\s+(?:(?:a|an|the|my|new|another)\s+)*(?:issue|ticket|account|pull\s+request|pr|case|claim|position|order|file|folder|project|app|document)s?\b)(?=[^!?;\n]{0,160}?(?:https?:\/\/|\bwww\.|\b[\w-]+\.(?:com|org|net|de|io|dev|eu|gov|edu|co\.uk|wiki)\b|\b(?:web\s*)?(?:page|site)s?\b|\bwikipedia\b|\bbrowser\b))/gi;

/**
 * The only thing the request wants done is to have a web page opened ("Open the Wikipedia page about bamboo and tell me its
 * first sentence"). Live 2026-12-22: the page was open and the answer right, yet the turn was recorded as "nothing was
 * built", stamped NOT DONE and handed to two more models, which kept every later chat waiting for minutes. With anything
 * else to do in the same request (download, save, send, book ...) this is false: the open page is then only the way there.
 */
export function onlyOpensAWebPage(text: string): boolean {
  const t = withoutPastedData(String(text ?? ''));
  const rest = t.replace(OPENS_WEB_PAGE, 'look at');
  return rest !== t && !asksToMakeSomething(rest) && classifyRequestKind(rest) === 'answer';
}

/** "Just show me a reply to the email here", "draft only": the destination is the reply after all. */
const NEGATED_REPLY_ACTION = new RegExp(REPLY_DESTINATION.source + '|\\b(?:here\\s+in\\s+(?:the\\s+)?chat|in\\s+this\\s+chat|i\\s+can\\s+(?:paste|copy))\\b', 'i');

/** "Send me a summary of today's news": with no channel named, the reply in this chat is the delivery. */
const DELIVERED_IN_REPLY = /\b(?:send|give|bring|post)\s+(?:me|us)\b(?![^.!?\n]*\b(?:e-?mail|gmail|mail|phone|whats\s?app|telegram|signal|sms|text message|notification|inbox|desktop|folder|file)\b)/gi;

/**
 * Owner decision 2026-12-01 (Build 240): a message that starts with "Note:" asks for an actual note, never a memory write;
 * "Remember: …" / "Remember that …" ask for persistent memory. Only the explicit prefix decides.
 */
// "Note: …", and (decision 2026-12-01) "Jot down: …" and "Add to my notes: …", each with text after the colon.
const EXPLICIT_NOTE_PREFIX = /^\s*(?:(?:hey\s+)?pandesh[,:]?\s+)?(?:please\s+)?(?:note|jot\s+down|add\s+to\s+my\s+notes)\s*:\s*\S/i;
export function isExplicitNoteRequest(text: string): boolean {
  return EXPLICIT_NOTE_PREFIX.test(String(text ?? ''));
}

/** What the request needs done, as NEED_TOOLS keys (Rule K): 'reminder', 'note', 'memory' and/or 'forget'. */
export function requestNeeds(text: string, options: RequestKindOptions = {}): string[] {
  const needs: string[] = [];
  const clauses = requestClauses(text).filter((c) => !HOW_TO_QUESTION.test(c) && !RECALL_QUESTION.test(c) && !options.isConditional?.(c));
  if (clauses.some((c) => REMINDER_REQUEST.test(c) || FORGET_TO_REMINDER.test(c)) || remindsAtATime(text)) needs.push('reminder');
  if (!options.memorySave && clauses.some((c) => NOTE_REQUEST.test(c))) needs.push('note');
  if (!options.memorySave && clauses.some((c) => FORGET_REQUEST.test(c))) needs.push('forget');
  if (options.memorySave) needs.push(isExplicitNoteRequest(text) ? 'note' : /\b(?:remember|memory|keep\s+in\s+mind|don'?t\s+forget)\b/i.test(String(text ?? '')) ? 'memory' : 'note_or_memory');
  return needs;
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

/** Content-production verbs and questions: the user asks for something to be written or explained. */
const CONTENT_VERB = /^\s*(?:please\s+|can you\s+|could you\s+)?(?:write|draft|make|create|generate|prepare|outline|compose|turn|design|plan|describe|brainstorm|suggest|give me|list|explain|rewrite|translate|summari[sz]e|tell me|how (?:do|can|should|would)|what should)\b/i;

/** Content generation whose destination is the reply (see asksToMakeSomething). */
export function isChatTextRequest(text: string): boolean {
  const t = String(text ?? '');
  return !asksToMakeSomething(t) && CONTENT_VERB.test(t);
}

/** Something in an Office program, or put into a folder of the person: made outside the reply, also without a file name. */
const OFFICE_OR_FOLDER = new RegExp(VERB_LEAD + '(?:create|make|build|write|generate|prepare|set\\s+up|put|save|store)\\b[^.?!\\n]{0,120}?(?:\\b(?:an?|the|my|new|this)\\s+(?:new\\s+)?(?:excel|google|word|powerpoint)\\s+(?:sheets?|files?|tables?|workbooks?|documents?|presentations?)\\b|\\bworkbooks?\\b|\\b(?:in|into|as)\\s+(?:an?\\s+)?(?:excel|word|powerpoint)\\b|\\b(?:on|to|in|into)\\s+(?:my|the)\\s+(?:desktop|documents|downloads)\\b)', 'i');
/** An order that acts on files, the calendar or stored things. What is refused beside it ("but do not touch the videos") limits it; it does not cancel it. */
const ORDER = new RegExp(VERB_LEAD + '(?:rename|sort|move|copy|organi[sz]e|delete|remove|add|book|schedule|save|open|install|convert|merge|split|clean|update|fix)\\b', 'i');

/** The user wants only text in the reply: content generation, "draft only", or an explicit "don't send/create/save anything". */
export function asksForTextOnly(text: string): boolean {
  const t = String(text ?? '');
  if (REPLY_DESTINATION.test(t)) return true;
  // "Write a bedtime story and make a lovely page out of it, story.html": a named file is no text in the reply (match of 23 December 2026).
  if (namedOutputFiles(t.replace(NEGATED_ACTION, ' ')).length) return false;
  // What the person refused is taken out first: "do not send it" is no order to send.
  const wanted = t.replace(NEGATED_ACTION, ' ');
  if (requestNeeds(wanted).length || isExplicitNoteRequest(wanted) || /\b(?:create|make|add|write)\s+(?:me\s+)?an?\s+(?:new\s+|short\s+|quick\s+)?note\b/i.test(wanted) || (OFFICE_OR_FOLDER.test(wanted) && !HOW_TO_QUESTION.test(wanted))) return false;
  if (isChatTextRequest(t)) return true;
  return wanted !== t && !ORDER.test(wanted) && !asksToMakeSomething(wanted);
}

/**
 * The message carries its own figures ("a flight price was 120, 118, 125 ...", "Item | Qty | Price; Pen | 3 | 1.20 ...") and asks for work on them:
 * "price" or "buy" in it is data, not a shopping search. Explicit web intent (cheapest, where to buy, search, online) still counts.
 */
export function carriesOwnFigures(text: string): boolean {
  const t = String(text ?? '');
  return (t.match(/\d+(?:[.,]\d+)?/g) ?? []).length >= 3 && !/\b(?:cheapest|where to buy|search|look up|online)\b/i.test(t);
}

/** The message points at data it contains ("these tasks", "this table", "the following") and lists it: tools that fetch the user's own records are the wrong source. */
/** The message holds a list of its own items ("Which of these attachments look suspicious: a.pdf.exe; b.js; c.docm", "Available slots: Dr A Mon 9:00, Dr B Fri 16:00, ..."). */
export function listsItsOwnItems(text: string): boolean {
  const t = String(text ?? '').replace(/\d{1,2}:\d{2}/g, 'T');
  const listed = /(?:[,;][^,;\n]*){2,}/.test(t);
  const pointer = /\b(?:these|this|those|following|below|given)\b/i.test(t);
  return (pointer && listed) || /:[^:\n]*(?:[,;][^,;\n]*){2,}/.test(t) || (pointer && /:/.test(t));
}

export function suppliesItsOwnData(text: string): boolean {
  const t = String(text ?? '');
  if (!carriesOwnFigures(t) || asksToMakeSomething(t)) return false;
  // The user states the facts about themselves ("I have reminders at 9:00, 10:00 and 15:00 and a meeting from 9:30"): that is the data to work on.
  if (/\bI(?:'ve|\s+have|\s+am|\s+was|\s+drank|\s+ate|\s+paid|\s+bought|\s+slept)\b/.test(t)) return true;
  return listsItsOwnItems(t);
}

/** The user wants sources, links, citations or official pages: an answer from memory cannot honour that. */
export function asksForSources(text: string): boolean {
  return /\b(?:sources?|cite|cited|citations?|references?|links?|official (?:pages?|sources?|directories|websites?)|with urls?)\b/i.test(String(text ?? ''));
}
