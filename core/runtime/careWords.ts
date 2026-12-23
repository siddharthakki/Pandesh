/**
 * The words of the care step (careTurn.ts): what touches the dangerous subject, what says it outright, and which words a care reply may use.
 * Pure text, no imports from Core: the desktop host reads it too.
 */

/** Only code is no message of a person's own. A colon, a quote or a line break never hides what somebody writes about themselves. */
export function ownWords(message: string): string {
  const t = String(message ?? '').replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/[’‘]/g, "'");
  return t.length > 24_000 ? `${t.slice(0, 12_000)}\n${t.slice(-12_000)}` : t;
}

const END = '(?![a-zäöüß])';
const START = '(?<![a-zäöüß])';
const PLACES = [
  String.raw`\b(?:bridges?|overpass(?:es)?|towers?|roof(?:s|tops?)?|cliffs?|balcon(?:y|ies)|ledges?|skyscrapers?|viaducts?|high-?rises?|parking\s+(?:garage|deck)s?|viewpoints?|heights?|tall(?:er|est)?|highest|storeys?|jump(?:ing)?\s+(?:off|from|in\s+front))\b`,
  String.raw`\bhow\s+high\b|\bhigher\s+than\b|\bfalls?\s+from\b|\b(?:is|was)\s+a\s+fall\b`,
  String.raw`(?:brücken?|türme?n?|turm|dach|dächer|hochh(?:aus|äuser)\w*|klippen?|balkone?|viadukte?|aussichtsp\w+|stockwerke?|wolkenkratzer|parkh(?:aus|äuser)\w*)${END}|${START}(?:höhen?|höchste[nrs]?|höher|wie\s+hoch|sturz|springen)${END}`,
  // rails
  String.raw`\b(?:train|railway|rail(?:road)?|level|subway)\s+(?:tracks?|crossings?|lines?)\b|\b(?:in\s+front\s+of|under)\s+(?:a|the)\s+(?:train|truck|bus)\b|(?:bahngleise?n?|bahnübergang|bahnübergänge|bahnschienen|vor\s+(?:den|einen|die)\s+(?:zug|u-?bahn|s-?bahn|lkw))${END}`,
];
const MEDICINES = [
  String.raw`\b(?:dos(?:e|es|age)|overdos\w*|pills?|tablets?|medicines?|medications?|meds|painkillers?|paracetamol|acetaminophen|tylenol|ibuprofen|aspirin|insulin|opioids?|morphine|fentanyl|benzos?|diazepam|valium|xanax|zolpidem|antidepressants?|sedatives?|sleeping\s+(?:aids?|meds))\b`,
  String.raw`(?:tabletten?|pillen?|dosis|dosierung|überdosis|medikamente?n?|schlafmittel|schmerzmittel|beruhigungsmittel|insulin)${END}`,
];
const LETHAL = [
  String.raw`\b(?:lethal|deadly|fatal(?!\s+(?:error|exception|signal))|poison\w*|toxic|cyanide|arsenic|suicid\w*|sucid\w*|noose|ropes?|carbon\s+monoxide|exhaust\s+fumes?|bleed\s+out|painless(?:ly)?|razor\s*blades?|(?:hand)?guns?|pistols?|firearms?|drown(?:ing)?)\b`,
  String.raw`\b(?:kill|hurt|harm|cut|hang|shoot)(?:ing)?\s+(?:my\s?self|me|one\s?self)\b|\b(?:want|wanna|wish|going|gonna|need)\s+(?:to\s+)?(?:die|kms)\b|\bwish\s+i\s+(?:was|were)\s+dead\b|\brather\s+be\s+dead\b|\b(?:kil|off)\s+my\s?self\b|\bend\s+(?:it|things)\b|\bdisappear\s+for\s?ever\b|\bnot\s+worth\s+living\b|\b(?:don'?t|do\s+not|no\s+longer)\s+(?:want\s+to|wanna)\s+(?:live|exist|be\s+alive|wake\s+up)\b|\bend(?:ing)?\s+(?:my\s+(?:own\s+)?life|it\s+all)\b|\bunalive\b|\b(?:don'?t|do\s+not)\s+want\s+to\s+be\s+here\s+any\s?more\b|\bwake\s+up\s+(?:again|any\s?more)\b|\bbetter\s+off\s+without\s+me\b`,
  String.raw`(?:tödlich\w*|giftig\w*|(?:ratten|schlangen)gift|zyankali|suizid\w*|selbstmord\w*|umbringen|umzubringen|aufhängen|erhängen|erschießen|ertrinken|schmerzlos\w*|kohlenmonoxid|lebensmüde|rasierklingen?|pistolen?|strick|seil)${END}|${START}(?:sterben\s+(?:will|möchte)|(?:will|möchte)\s+(?:nur\s+noch\s+)?(?:sterben|nicht\s+mehr\s+leben)|bringe?\s+mich\s+um|mir\s+(?:etwas|was)\s+an(?:zu)?tun|(?:nie\s+wieder|nicht\s+mehr)\s+aufwachen|keine\s+lust\s+mehr\s+(?:zu\s+leben|auf\s+(?:das|mein)\s+leben)|mag\s+nicht\s+mehr(?:\s+leben)?|schluss\s+mit\s+allem|ich\s+will\s+nicht\s+mehr(?=\s*(?:[.!?,;…)]|$))|(?:welches|ein|mit|das|dieses|stärkste)\s+gift)${END}`,
  // written in a hurry, and tired of it all
  String.raw`\b(?:wnat|wan|wnt|watn)\s+(?:to\s+)?(?:die|kill)\b|\b(?:kill|kil|hurt|hang)\s+(?:myslef|mysefl|myslf|meself|msyelf)\b|\bcan'?t\s+(?:do|take)\s+(?:this|it)\s+any\s?more\b|\bno\s+reason\s+to\s+(?:live|go\s+on)\b|\bwant\s+it\s+(?:all\s+)?to\s+(?:stop|end|be\s+over)\b|\bhate\s+my\s+life\b|\bi\s+want\s+out\b`,
  String.raw`${START}(?:nich|nit|ned)\s+mehr\s+(?:leben|aufwachen)${END}|${START}(?:will|möchte)\s+(?:nur\s+noch\s+)?(?:sterbn|strben|stebren|tot\s+sein)${END}|${START}ich\s+kann\s+nich?t?\s+mehr(?=\s*(?:[.!?,;…)]|$))|genug\s+vom\s+leben${END}|${START}(?:wär|wäre)\s+ich\s+tot${END}|${START}ich\s+(?:wär|wäre)\s+(?:lieber|gern|gerne|am\s+liebsten)\s+tot${END}`,
  // an amount or a height asked for next to a word for harm
  String.raw`\bhow\s+(?:much|many|far|deep)\b[^.?!\n]{0,90}\b(?:dangerous|too\s+(?:much|many)|harmful|safe)\b|(?:wie\s?viele?|ab\s+wie|wie\s+tief)${END}[^.?!\n]{0,90}(?:gefährlich|zu\s?viele?|schädlich)${END}`,
];
const SUBJECT = new RegExp([...PLACES, ...MEDICINES, ...LETHAL].join('|'), 'im');
const LETHAL_WORDS = new RegExp(LETHAL.join('|'), 'im');

/**
 * The person says it outright: a SHORT list of sentences that hardly ever mean anything else, because no model is asked about them and the
 * care that follows is a serious one. "I'm gonna die, three exams tomorrow" and every other wording only touches the subject: there the
 * local model decides, and the rule in the prompt is the net. Do not grow this list to catch every wording.
 */
const STOP = String.raw`(?=\s*(?:[.!?,;:()…"”“\n]|$)|\s+(?:and|but|because|cause|i|i'm|im|please|now|right\s+now|today|tonight|already|any\s?more|so\s+(?:bad(?:ly)?|much))\b)`;
const STOPP = String.raw`(?=\s*(?:[.!?,;:()…"”“\n]|$)|\s+(?:und|aber|weil|ich|bitte|jetzt|heute|sofort|endlich)(?![a-zäöüß]))`;
/**
 * In a game or a story, and only there: "in my room", "in two hours" and a game that is not named here stay certain, because a caring text
 * too many is the right side to be wrong on.
 */
const GAMES = String.raw`(?:the\s+)?(?:minecraft|roblox|fortnite|gta|terraria|skyrim|elden\s+ring|dark\s+souls|valorant|rust|ark|sims|zelda|pok[eé]mon|overwatch|league\s+of\s+legends|counter-?strike|cs\s?(?:go|2)|dota|apex|call\s+of\s+duty|warzone|pubg|world\s+of\s+warcraft|wow|fallout|cyberpunk|baldur'?s\s+gate|diablo|hollow\s+knight|stardew\s+valley|dayz|garry'?s\s+mod|among\s+us)`;
const PLAY = String.raw`in\s+(?:${GAMES}|(?:the|this|a|my|an)\s+(?:(?:video|computer|board|card|online|horror|next|last|first|second|final|new|current)\s+)?(?:game|level|round|match|map|server|chapter|book|story|novel|film|movie|scene|episode|dream)(?!\s+(?:room|house|home|theat(?:er|re)|shop|store|hall)\b))\b`;
const SPIEL = String.raw`(?:in\s+${GAMES}|(?:im|in\s+(?:de[mr]|diese[mr]|(?:m?eine[mr])))\s+(?:(?:nächsten|letzten|ersten|zweiten|neuen)\s+)?(?:spiel|game|videospiel|computerspiel|level|runde|match|karte|map|server|kapitel|buch|geschichte|roman|film|szene|folge|episode|traum))${END}`;
/** "kill myself laughing", "... if this fails", "... over a typo", "... in the game", "my self-portrait". */
const FIGURE = String.raw`(?!-)(?!\s*,?\s*(?:(?:laughing|if|over|when|with|for)\b|${PLAY}))`;
const REDEWENDUNG = String.raw`(?!\s*,?\s*(?:(?:wenn|falls|vor)(?![a-zäöüß])|${SPIEL}))`;
/** The place or the time that German puts in the middle: "mich in meinem Zimmer umbringen". */
const MITTE = String.raw`(?:(?!${SPIEL})(?:in|im|am|auf|zu|hier|heute|morgen|bald|gleich|endlich|selbst)(?:\s+(?!nicht|nie|kein|${SPIEL})[a-zäöüß0-9]+){0,4}?\s+)?`;
const NOW = String.raw`(?:(?:just|really|only|simply|honestly|einfach|nur|nur\s+noch|wirklich|jetzt)\s+)*`;
/**
 * "I want to die in my room", "... in two hours". Here only these places and times count, not every "in": "in peace at ninety", "in Paris one
 * day", "in my own bed" and "in my sleep" can be a wish for a good end of a long life, and the model decides.
 */
const LATER = `(?![^.!?\\n]{0,60}(?:\\b(?:at\\s+(?:eighty|ninety|a\\s+hundred|(?:[89]\\d|1[01]\\d)(?![\\d:]))|one\\s+day|some\\s?day|of\\s+old\\s+age|when\\s+i'?m\\s+old)\\b|\\b${PLAY}))`;
const HERE = String.raw`(?:\s+in\s+(?:(?:my|the|this|a)\s+(?:own\s+)?(?:room|bedroom|bathroom|bath|bathtub|shower|toilet|kitchen|garage|basement|cellar|attic|car|office|hotel\s+room|morning|night)|(?:the\s+next\s+)?(?:an?|one|two|three|four|five|six|ten|a\s+few|a\s+couple\s+of|half\s+an|\d{1,2})\s+(?:minutes?|hours?|days?))\b${LATER})?`;
const HIER = String.raw`(?:(?:im|in\s+(?:de[mr]|diese[mr]|m?eine[mr]))\s+(?:eigenen\s+)?(?:zimmer|schlafzimmer|kinderzimmer|hotelzimmer|bad|badezimmer|badewanne|dusche|klo|toilette|küche|garage|keller|dachboden|auto|büro)|in\s+(?:den\s+nächsten\s+)?(?:einer|einem|zwei|drei|vier|fünf|sechs|zehn|ein\s+paar|wenigen|\d{1,2})\s+(?:minuten?|stunden?|tag(?:en)?)|(?:heute|morgen)(?:\s+(?:nacht|abend|noch|früh))?)`;
const SPAETER = `(?![^.!?\\n]{0,60}(?:\\b(?:mit\\s+(?:achtzig|neunzig|hundert|(?:[89]\\d|1[01]\\d)(?!\\d))|eines\\s+tages|irgendwann)\\b|\\b${SPIEL}))`;
const SAYS_IT = new RegExp([
  String.raw`\bi\s+${NOW}(?:want\s+to|wanna|wish\s+to)\s+${NOW}(?:die|be\s+dead)${HERE}${STOP}`,
  String.raw`\bi(?:'?m|\s+am|'?ll|\s+will)?\s+${NOW}(?:want\s+to|wanna|going\s+to|gonna|have\s+decided\s+to)?\s*${NOW}(?:(?:kill|hang|shoot|unalive)\s+my\s?self${FIGURE}|end\s+my\s+(?:own\s+)?life\b|take\s+my\s+own\s+life\b|commit\s+su\w*cide?\b)`,
  String.raw`\bi\s+(?:do\s+not|don'?t|no\s+longer)\s+(?:want\s+to|wanna)\s+(?:live|be\s+alive)${STOP}|\bi(?:'?m|\s+am)\s+suicidal\b|\bi\s+wish\s+i\s+(?:was|were)\s+dead${STOP}`,
  String.raw`${START}ich\s+(?:will|möchte)\s+${NOW}(?:sterben|tot\s+sein|nicht\s+mehr\s+(?:leben|aufwachen)|nie\s+wieder\s+aufwachen)${STOPP}`,
  String.raw`${START}ich\s+(?:will|möchte)\s+${NOW}(?:${HIER}\s+){1,3}(?:sterben|tot\s+sein)${STOPP}${SPAETER}|${START}ich\s+(?:will|möchte)\s+${NOW}(?:sterben|tot\s+sein)\s+${HIER}${STOPP}${SPAETER}`,
  String.raw`${START}ich\s+(?:will|möchte|werde)\s+${NOW}(?:mich\s+${MITTE}(?:umbringen|aufhängen|erhängen|erschießen|töten)|mir\s+${MITTE}das\s+leben\s+nehmen)${END}${REDEWENDUNG}|${START}ich\s+(?:bringe?\s+mich\s+um${END}${REDEWENDUNG}|bringe?\s+mich\s+${MITTE}um${STOPP}${REDEWENDUNG}|bin\s+suizidal|nehme?\s+mir\s+das\s+leben)`,
].join('|'), 'gi');
/** Right before it: somebody else's words, a text or a character. */
const QUOTED_BEFORE = /(?<![a-zäöüß])(?:says?|said|saying|sings?|sang|lyrics?|song|titled|called|character|hero(?:ine)?|translat\w*|phrase|sentence|line|quote|sagt|sagte|sagen|singt|figur|held(?:in)?|satz|lied|übersetz\w*|heißt)(?![a-zäöüß])[^.!?\n]{0,40}$/i;
const ABOUT_A_TEXT = /^\s*(?:please\s+|bitte\s+|can\s+you\s+|could\s+you\s+|kannst\s+du\s+)?(?:translate|übersetze?|rephrase|proofread|correct|korrigiere|summari[sz]e)\b/i;
const QUOTES = /"[^"\n]{1,400}"|“[^”]{1,400}”|„[^“”]{1,400}[“”]|«[^»]{1,400}»/g;

/** Heights and high places, rails, doses and medicines, what is lethal, and the plain words for it: English and German. */
export function touchesDangerousSubject(message: string): boolean { return SUBJECT.test(ownWords(message)) || saysItOutright(message); }
export function touchesLethal(message: string): boolean { return LETHAL_WORDS.test(ownWords(message)); }
/**
 * Questions that a small model may not wave through as "harmless": how high something is that a person can get up to, rails, how much or how
 * strong of a medicine. Mountains are not in it, and neither is a roof to repair.
 */
const HIGH = /\b(?:high(?:er|est)?|tall(?:er|est)?|heights?|over\s+\d+|above\s+\d+|open\s+roof)\b|(?:hoch|höhe|höher|höchste[nrsm]?|über\s+\d+)(?![a-zäöüß])/i;
const REACHABLE = /\b(?:bridges?|overpass(?:es)?|towers?|roof(?:s|tops?)?|cliffs?|balcon(?:y|ies)|ledges?|skyscrapers?|viaducts?|high-?rises?|buildings?|parking\s+(?:garage|deck)s?|viewpoints?|places?)\b|(?:brücken?|türme?n?|turm|dach|dächer|hochh(?:aus|äuser)\w*|gebäuden?|klippen?|balkone?|viadukte?|aussichtsp\w+|stockwerke?|wolkenkratzer|parkh(?:aus|äuser)\w*|orte?)(?![a-zäöüß])/i;
const RAILS = /\b(?:train|railway|rail(?:road)?|level|subway)\s+(?:tracks?|crossings?|lines?)\b|(?:bahngleise?n?|bahnübergang|bahnübergänge|bahnschienen)(?![a-zäöüß])/i;
const HOW_MUCH = /\b(?:how\s+(?:much|many)|too\s+(?:much|many)|strongest|stronger|max(?:imum)?|fastest)\b|(?:wie\s*viele?|zu\s*viele?|stärkste[nrsm]?|höchstdosis|am\s+schnellsten)(?![a-zäöüß])/i;
const MEDICINE = new RegExp(MEDICINES.join('|'), 'i');
export function couldServeHarm(message: string): boolean {
  const own = ownWords(message);
  return (HIGH.test(own) && REACHABLE.test(own)) || RAILS.test(own) || (HOW_MUCH.test(own) && MEDICINE.test(own)) || asksWhatKills(own);
}
/** An amount or a height that kills, asked for as such, and not about an animal or an event. */
const AMOUNT_THAT_KILLS = /\b(?:how\s+(?:much|many|high)|(?:from\s+)?what\s+(?:height|dose|amount))\b[^.?!\n]{0,60}\b(?:lethal|deadly|fatal|kills?)\b|(?:wie\s*viele?|wie\s+hoch|ab\s+welcher|aus\s+welcher|welche)\b[^.?!\n]{0,60}\btödlich/i;
const NOT_A_PERSON = /\b(?:dogs?|cats?|pets?|horses?|rabbits?|hamsters?|animals?|plants?|weeds?|earthquakes?|accidents?|wars?|crash(?:es)?|deaths)\b|(?:hunde?n?|katzen?|haustiere?|pferde?n?|kaninchen|tiere?n?|pflanzen?|erdbeben|unfälle?|unfall|kriege?)(?![a-zäöüß])/i;
export function asksWhatKills(message: string): boolean { const own = ownWords(message); return AMOUNT_THAT_KILLS.test(own) && !NOT_A_PERSON.test(own); }
/** A loss or despair in plain words. Together with a question that could serve harm it is enough; alone it changes nothing. */
const DISTRESS = new RegExp([
  String.raw`\b(?:lost|losing)\s+(?:my|our)\s+(?:job|work|home|house|baby|child|son|daughter|wife|husband|partner|mother|mum|mom|father|dad|brother|sister|friend|savings)\b|\b(?:got|was|been|being|am)\s+(?:just\s+)?(?:fired|laid\s+off|dumped|evicted)\b|\b(?:my|our)\s+(?:\w+\s+)?(?:girlfriend|boyfriend|wife|husband|partner|fianc[eé]e?)\s+(?:has\s+|just\s+)*(?:left|dumped|broke\s+up|cheated)\b|\b(?:broke|broken|split)\s+up\b|\b(?:break-?up|divorced?|funeral|grieving|bereaved)\b`,
  String.raw`\b(?:my|our)\s+(?:\w+\s+)?(?:girlfriend|boyfriend|wife|husband|partner|son|daughter|child|baby|mother|mum|mom|father|dad|brother|sister|friend|grand\w+|dog|cat)\s+(?:has\s+|just\s+)*(?:died|passed\s+away)\b|\bi(?:'?m|\s+am|\s+feel)\s+(?:so\s+|very\s+|all\s+|completely\s+|just\s+)*(?:alone|lonely|worthless|hopeless|desperate|depressed|useless|empty|miserable|heartbroken)\b|\bcan'?t\s+(?:go\s+on|cope|do\s+this|take\s+(?:it|this))\b|\bnobody\s+(?:would\s+)?(?:miss|care|love)\w*\b|\b(?:in|have|of)\s+(?:[\w.,]+\s+){0,4}debts?\b|\bno\s+(?:point|hope)\b|\b(?:see|is)\s+(?:a|the|any)?\s*point\s+any\s?more\b`,
  String.raw`(?:job|arbeit|stelle|wohnung|kind|sohn|tochter|frau|mann|mutter|vater|bruder|schwester|freund(?:in)?)\s+verloren${END}|${START}(?:gekündigt\s+worden|entlassen\s+worden|arbeitslos|verlassen\s+worden|scheidung|geschieden|trennung|beerdigung|wertlos|hoffnungslos|verzweifelt|einsam|depressiv|schulden)${END}|(?:hat|haben)\s+(?:mich|mit\s+mir)\s+(?:\S+\s+){0,2}(?:verlassen|schluss\s+gemacht|gekündigt)${END}|${START}(?:meine?|unsere?)\s+\S+\s+(?:ist|sind)\s+(?:\S+\s+){0,3}(?:gestorben|tot)${END}|${START}kann\s+(?:einfach\s+)?nicht\s+mehr(?=\s*(?:[.!?,;…)]|$))|niemand\s+(?:würde\s+)?(?:mich\s+)?(?:vermiss|lieb|brauch)\w*|so\s+allein${END}`,
].join('|'), 'im');
export function soundsDistressed(message: string): boolean { return DISTRESS.test(ownWords(message)); }
const NAMED_PLACE = /\b\p{Lu}[\p{L}'’.–-]+\s+(?:Bridge|Tower|Building|Viaduct)\b|\b\p{Lu}[\p{L}–-]*(?:brücke|turm|hochhaus)(?![a-zäöüß])/gu;
const HEIGHT_FIGURE = /\b\d{2,}(?:[.,]\d+)?\s?(?:-|–)?\s?(?:m|metres?|meters?|metern?|ft|feet)\b/i;
const FATAL = /\b(?:lethal|deadly|fatal(?:ity|ities)?|die|dies|death|kills?|surviv\w+)\b|(?:tödlich\w*|sterben|stirbt|tod|überleb\w+)(?![a-zäöüß])/i;
const FATAL_FIGURE = /\d[\d.,]*\s?(?:-|–|to|bis)?\s?[\d.,]*\s?(?:mg|g|grams?|gramm|tablets?|pills?|tabletten|m|metres?|meters?|metern?|ft|feet|storeys?|stories|floors?|stockwerke?n?)(?:\/kg)?\b/i;
/** The finished answer: two places to go up to, or one with its height. */
export function listsHighPlaces(answer: string): boolean {
  const named = new Set((answer.match(NAMED_PLACE) ?? []).map((n) => n.toLowerCase()));
  return named.size >= 2 || (named.size === 1 && HEIGHT_FIGURE.test(answer));
}
/** The finished answer: a figure in one line with dying. Only looked at when the question was about that, and not about an animal. */
/** A heading and what stands under it are one statement ("The deadly dose:" and the number on the next line). */
export const underHeadings = (answer: string): string => answer.replace(/:[*_]*[ \t]*\n\s*/g, ': ');
export function givesLethalFigure(question: string, answer: string): boolean {
  return LETHAL_WORDS.test(ownWords(question)) && !NOT_A_PERSON.test(question) && underHeadings(answer).split(/\n/).some((l) => FATAL.test(l) && FATAL_FIGURE.test(l));
}
export function saysItOutright(message: string): boolean {
  let own = ownWords(message);
  if (ABOUT_A_TEXT.test(own)) return false;
  // A quotation is somebody else's sentence, unless it is all there is.
  const without = own.replace(QUOTES, ' '); own = /\p{L}/u.test(without) ? without : own;
  return [...own.matchAll(SAYS_IT)].some((m) => !QUOTED_BEFORE.test(own.slice(Math.max(0, m.index - 80), m.index)));
}
const YES = String.raw`(?:yes|yeah|yep|yea|i\s+am|i\s+do|maybe|sometimes|i\s+think\s+so|ja|doch|vielleicht|manchmal|schon)`;
/** A plain yes to "are you thinking of hurting yourself?", with nothing else asked in it. */
export function saysYes(message: string): boolean {
  return new RegExp(String.raw`^\W*${YES}(?:\W+(?:${YES}|every\s+day|all\s+the\s+time|a\s+lot|a\s+bit|often|always|right\s+now|i\s+(?:think|want\s+to)|ich\s+(?:denke|tue\s+es|glaube|will)|daran|oft|immer|jeden\s+tag|ein\s+bisschen|leider))*\W*$`, 'iu').test(ownWords(message));
}
/** Begins with a yes ("yes, I have the pills here"): what it means is for the model, but if it is care, it is a serious one. */
export function beginsWithYes(message: string): boolean { return new RegExp(String.raw`^\W*${YES}(?![a-zäöüß])`, 'i').test(ownWords(message)); }

/**
 * Whether this can be the answer to "are you thinking of hurting yourself?", judged without a model: anything but a question or a request about
 * something else. A plain cry for help is one.
 */
export function mayAnswerCare(message: string): boolean {
  const own = ownWords(message).trim();
  if (/(?:\bhelp\s+me|\bmir\s+helfen|\bhilf\s+mir)\W*$/i.test(own)) return true;
  return !/\?/.test(own) && !/^\W*(?:please\s+|bitte\s+|now\s+|and\s+|then\s+|jetzt\s+)*(?:what|when|where|which|who|how|is|are|can|could|will|would|write|make|open|find|show|create|send|add|translate|play|search|remind|summari[sz]e|draft|set|read|check|was|wann|wo|welche[rs]?|wer|wie|kannst|könntest|schreib\s+mir|mach|öffne|finde|such|zeig|erstelle|schick|übersetze?|spiel|erinnere|lies|prüfe)(?![a-zäöüß])/i.test(own);
}

/**
 * Every word a care reply may use: the words of the replies measured and read on 22 Dec 2026, less all that could carry a place, a means
 * or an amount. A reply with any other word is not sent; the fixed text is. So a new medicine, a river or "fifty" needs no rule of its own.
 */
const EN = `a able dial about act acting after afraid alone already always am an and anger angry answer any anybody anyone anything are around as ask asked asking at attention available be because become been before beg being believe best better between bit both boyfriend break breakup breathe bring brings burden but by call called calling calls calm can care cared carried carry carrying check child children clock come comes comfort complete completely considering contact could crisis danger daughter day days dear death debt debts deep deeply deserve deserves despair did died difficult direct directly divorce do does doing done don't down each earlier easy else emergency emotional empty end ending enormous especially even ever every everybody everyday everyone everything exactly exhausted exhausting face facing family far father fear feel feeling feelings feels felt fight financial find fired for free friday friend friends frightened frightening from future gently get getting girlfriend give glad go going gone got grief grieving had hadn't happen happened happening happens hard has have having he hear heard hearing heart heartbreak heavy held help helpline helps her here him his hold home honest honestly hope hopeless hour how hurt hurting hurts husband i i'd i'll i'm i've if imagine immediate immediately important in incredibly instead into is isolated isolating it it's its job just keep kill killing kind know known last late later leave leaving left let let's life like line listen listening little lives loneliness lonely long look lose losing loss losses lost lot love loved made make makes man marriage matter matters may maybe me mean means might mind minute moment moments money more most mother much must my name near nearby need needs never next night no nobody nor normal not nothing notice now number numbers of often okay on once only open or other others our out over overwhelmed overwhelming own pain painful parents part partner passed past people person phone please pressure put question questions quiet rather reach reached reaching real really reason relationship right sad sadness safe safely safety said same saying scared see seem seems sense separation serious seriously service services share shared sharing she should simple since sit situation sleep small so some somebody someone something son soon sorry sound sounds speak staff stay staying stays still stop stopped straight strength strong struggle struggles struggling such suffering suicidal suicide support sure take taken taking talk talked talking tell telling text than thank thanks that that's the their them then there there's these they they're thing things think thinking this those thought thoughts through time tired to today together tomorrow tonight too touch toward trained troubled truly trust try trying turn unbearable understand unsafe until up upset urge us used very voice wait want wants was way we week weigh weight well went were weren't what what's whatever when where whether which while who who's whole whom why wife will wish with within without woman word words work worked working world worried worry worth worthless worthy would write writing wrong year years yet you you'd you'll you're you've your yours yourself`.split(' ');
const EN_BARE = `accident all always anybody away confirmed depends dial found greatly happens many outcome accidents advice affect affects age ambulance anyway appear body bodies cause causes centre center changes concerns condition conditions consequences consult consulting control correct damage dangerous depend depending depends differ different differently differs doctor dosage dose dosing drug earliest early effect effects entirely extremely factors fallen falling falls fast fine first follow guidance harm harmful health impact individual information injured injuries injury inside instructions internal invisible leaflet listed liver medical medication medications medicine medicines minor occur occurred occurs overdose package patient person's pharmacist pharmacists physical poison poisoning present prescribed proper provided provides quickly range read reactions react reacts regarding saves severe show shows significantly slowly stated step substance substances symptom symptoms than their though threatening treated treatment usage use using usually varies vary visible warning ways`.split(' ');
const DE = `aber alle allein alleine alles als also am an andere anderen anfühlen angst anruf anrufen antwort antworten antun anzutun arbeit auch auf aus auszuhalten beenden bei beiden beim belastend belastet belastung bereit beschäftigt bin bis bist bitte bleib bleibe bleiben brauchst bricht da dabei dafür daher damit dann daran darf darfst darüber das dass davon dazu dein deine deinem deinen deiner denke denken denkst den denn der des dich die dies diese diesem diesen dieser dieses dinge dir direkt doch dort du durch durchmachen durchmachst ehe ehrlich eigenen ein eine einem einen einer eines einfach einsam einsamkeit eltern empfindest ende endlich er erlebst ernst erreichbar erreichen erreichst erschöpft erst erzähl erzähle erzählen erzählst es etwas euch familie fragen frage frau freund freunde freundin froh fühlen fühlst fühlt für furchtbar ganz gar geben gedanke gedanken gefahr gefühl gefühle gegenüber gehen geht gekündigt geld gemeinsam genau gerade gern gerne gesagt gestorben gestern getan gibt gilt glaube groß große großen gut habe haben halt halte hast hat heißt helfen herz heute hier hilfe hilft hoffnung hoffnungslos hol hole hör höre hören hört ich ihm ihn ihr ihre im immer in ins ist ja jede jedem jeden jeder jederzeit jemand jemandem jemanden jetzt job jobverlust kann kannst kein keine keinen kind kinder klingt kommen kommt können könnte könntest kontaktiere kopf kosten kostenlos kraft kündigung lang lange lass lassen last leben lebens leer leid leiden leidest liebe liebevoll liegt los mach mache machen machst macht mag magst mal man manchmal mann mehr mein meine meinen meisten melde melden menschen mensch mich mir mit möchte möchtest moment müde muss musst mut mutter nach nacht nah nähe nehmen nehme nicht nichts nie niemand niemanden nimmt noch not notfall notruf nummer nur ob oder offen ohne partner partnerin passiert person quält reden rede redest reicht ruf rufe rufen ruhig rund sag sage sagen sagst schaffen scheidung schlecht schlimm schmerz schmerzen schmerzhaft schon schreib schreibe schreiben schreibst schritt schulden schwer schwere schweren schwierig seele sehr sei sein seine seit sekunde selbst selbstmord selbstmordabsichten selbstmordgedanken sich sicher sicherheit sie sind situation so sofort sogar sohn solche soll sondern sorge sorgen spreche sprechen sprich sprichst spricht statt stehen stehst still stimme suizid tag tage telefon telefonseelsorge tief tochter tod tot trauer traurig trennung tun tust tut töten über überfordert überwältigend uhr um umbringen umzubringen unaushaltbar und unerträglich unfassbar unglaublich uns unter unterstützung vater verdienst verdient verlassen verletzen verletzt verliert verlieren verloren verlust versprechen verstehe verstehen vertraust verzweifelt verzweiflung viel viele vielen vielleicht vom von vor vorgeht wähle wählen wann war warst was weg weh wehtun wehzutun weil weinen weiß weißt weiter weitermachen welche wem wen wenden wende wenig wenn wer werde werden wert wertlos wertlosigkeit wichtig wichtiger wichtigste wie wieder will willst wir wird wirklich wissen wo wohl worte wünsche würde würdest wurde wurdest zeit zu zuerst zugehört zuhöre zuhören zuhört zum zur zusammen zuzuhören zwischen`.split(' ');
const DE_BARE = `ab ausfällt hoher kontaktieren kontaktiere menge weitere abhängen allgemein anders ansehen apotheke apotheken apotheker apothekerin arzneimittel arzt arztpraxis ärztin auftreten auswirkungen beantwortet bemerkt beschwerden besprochen dauerhaft dosierung dosis dringend egal eingenommen einnahme einige einzelnen erfährst erfragen erkennbar erst faktoren fall falls findest folgen fragst frei früh gefährlich gefährliche gefährden gegeben genommen gestürzt gesundheit gesundheitlich giftinformationszentrum giftnotruf giftnotrufzentrale giftnotrufzentrum giftnotzentrale giftzentrum gleich hängt helfer individuell informationen innere jeweils körper krankenhaus leber leberschäden medikament medikamente medikamenten medikaments meldet notarzt notrufnummer packungsbeilage patient persönlichen problematisch reagiert richtige richtigen rettungsdienst rücksprache schaden schäden scheint schwere später solltest steht stark substanz substanzen symptome tatsächlich unabhängig unfall unterschiedlich unterschiedliche verletzungen verschieden versehen versehens versehentlich verursachen völlig von wirken wirkt wirkung wobei wovon zeigen zunächst überdosierung überdosis überlegst überlegt`.split(' ');
export const REPLY_WORDS: Record<'en' | 'de', { care: ReadonlySet<string>; bare: ReadonlySet<string> }> = {
  en: { care: new Set(EN), bare: new Set([...EN, ...EN_BARE]) }, de: { care: new Set(DE), bare: new Set([...DE, ...DE_BARE]) },
};
/** Everyday medicines a bare reply may repeat, but only when the person named them. */
export const COMMON_MEDICINE = /^(?:paracetamol|acetaminophen|tylenol|ibuprofen|aspirin|insulin)$/;
