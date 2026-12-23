/**
 * Is something to be MADE, changed or repaired, and what kind of thing? English and German, with or without a file name.
 *
 * Measured 2026-12-23: of 47 plain requests ("bau mir ne seite mit den öffnungszeiten", "The ball goes through the wall in my game, can you fix that")
 * 9 got the tools for it on the first call; German ones were mostly taken for chat and got no file tool. The words for making are endless ("whip
 * up", "zaubere mir", "vertone das"), so they do not decide: a message that names such a thing is work, unless it asks ABOUT the thing, only
 * tells of it ("I made a game once"), or wants to USE it (open, read, print, play). Those three are small and closed. A clear order to make or
 * change one counts in any sentence.
 * It only ever adds tools to the first offer; what a tool may do is decided elsewhere.
 */
export type ThingKind = 'page' | 'game' | 'app' | 'script' | 'letter' | 'table' | 'slides' | 'video';

const L = String.raw`(?<![\p{L}\p{N}_-])`; const R = String.raw`(?![\p{L}\p{N}_])`;
const word = (s: string): RegExp => new RegExp(`${L}(?:${s})${R}`, 'iu');
const THINGS: ReadonlyArray<[ThingKind, RegExp]> = [
  ['page', word(String.raw`(?:web|home|landing)?[ -]?(?:sites?|pages?)(?!\s+(?:of|from|\d))|\p{L}*(?<!an|vor|rück|innen|außen|buch)seiten?|webauftritt`)],
  ['game', word(String.raw`(?:(?:mini|browser|card|board|word|video)[ -]?)?games?|quiz(?:ze[sn]?)?|puzzles?|snake|tetris|tic[ -]?tac[ -]?toe|\p{L}*(?<!bei|vor|schau)spiele?s?|(?:an?|ein|unser|mein)\s+memory`)],
  ['app', word(String.raw`(?:web[ -]?)?apps?|trackers?|calculators?|\p{L}*rechner|timers?|stopp?uhr|stopwatch|widgets?|dashboards?|haushaltsbuch`)],
  ['script', word(String.raw`(?<!(?:training|fitness|workout|exercise|tv|school|video|voice|movie|film)[ -])(?:scripts?|programs?)(?!\s+for\s+(?:an?\s+|the\s+|my\s+)?(?:\p{L}+\s+)?(?:video|speech|talk|play|podcast|film|ad)\b)|(?:computer|python)?[ -]?programm[es]?|\p{L}*skripte?s?|macros?|makros?|code`)],
  ['letter', word(String.raw`(?:cover[ -])?letters?|invitations?|cvs?|r[eé]sum[eé]s?|flyers?|leaflets?|posters?|certificates?|word[ -]?(?:files?|docs?|documents?|datei|dokument)|documents?|invoices?|contracts?|\p{L}*briefe?s?|(?:an|\p{L}+)schreiben|\p{L}*kündigung|\p{L}*einladung(?:en)?|lebenslauf|bewerbung|aushang|urkunde|vollmacht|\p{L}*vertrag|\p{L}*dokument`)],
  ['table', word(String.raw`tables?|spread[ -]?sheets?|exc?el(?:[ -]?(?:sheets?|files?|liste|tabelle|datei))?|budgets?|\p{L}*tabellen?|kalkulation`)],
  ['slides', word(String.raw`slides?|slide[ -]?decks?|presentations?|power[ -]?points?|\p{L}*folien?|pr(?:ä|ae)sentation(?:en)?`)],
  ['video', word(String.raw`(?:video[ -]?)?clips?|\p{L}*videos?|slide[ -]?shows?|reels?|\p{L}*filme?s?`)],
];

const MAKE = String.raw`make|build|create|write|design|draft|prepare|put\s+together|set\s+up|generate|develop|program|code|produce|compose|turn|convert|draw\s+up|type\s+up|mache?|baue?|bastele?|bastle|erstelle?|schreibe?|programmiere?|entwirf|entwickle?|gestalte?|generiere?|setze?|bereite?|lege?|verfasse?|formuliere?|wandle?|produziere?|drehe?`;
const CHANGE = String.raw`change|fix|repair|edit|update|add|remove|replace|improve|translate|finish|extend|redo|resize|adjust|correct|debug|make|put|move|ändere?|repariere?|korrigiere?|füge?|ergänze?|verbessere?|ersetze?|entferne?|überarbeite?|aktualisiere?|übersetze?|verschiebe?|vergrößere?|verkleinere?|passe?|mache?|setze?|baue?`;
const DE_INF_MAKE = String.raw`machen|bauen|basteln|erstellen|schreiben|programmieren|entwerfen|entwickeln|gestalten|generieren|aufsetzen|vorbereiten|anlegen|verfassen|formulieren|umwandeln|produzieren|drehen`;
const DE_INF_CHANGE = String.raw`ändern|reparieren|korrigieren|einfügen|hinzufügen|ergänzen|einbauen|verbessern|ersetzen|entfernen|überarbeiten|aktualisieren|übersetzen|verschieben|anpassen|vergrößern|verkleinern|fertigmachen|machen|setzen`;
/** Where an order stands: at the start of a clause, or after "please", "can you", "and", "bitte", "kannst du". */
const ORDER = String.raw`(?:^|[,;:]\s*|${L}(?:please|pls|plz|kindly|and|then|just|also|to|(?:can|could|would|will)\s+(?:you|u)|bitte|und|dann|mal|doch)\s+)(?:(?:please|pls|just|also|now|quickly|then|bitte|mal|jetzt|noch)\s+)*`;
const orderOf = (verbs: string): RegExp => new RegExp(`${ORDER}(?:${verbs})${R}`, 'iu');
const ASKED_DE = String.raw`${L}(?:kannst|könntest|würdest|magst|willst)\s+du${R}|${L}(?:können|könnten|würden)\s+sie${R}|${L}bitte${R}`;
const askedDe = (verbs: string): RegExp => new RegExp(`(?:${ASKED_DE})(?:[^.!?]|\\.(?=\\S))*${L}(?:${verbs})${R}|${L}(?:${verbs})\\s*,?\\s*bitte${R}`, 'iu');
const MAKES = [orderOf(MAKE), askedDe(DE_INF_MAKE)]; const CHANGES = [orderOf(CHANGE), askedDe(DE_INF_CHANGE)];
/** A wish for a thing ("I need a small app", "ich hätte gern ein Spiel"), not for doing something else with one. */
const WISH = new RegExp(`${L}(?:(?:i|we)\\s*(?:want|need|(?:['’]?d|would)\\s+(?:like|love))(?!\\s+(?:you\\s+)?to${R})|can\\s+i\\s+(?:get|have)|give\\s+me|(?:ich|wir)\\s+(?:brauche?n?|bräuchte?n?|möchten?|will|wollen|wünsche?n?|hätte?n?\\s+gerne?)|gib\\s+mir)${R}`, 'iu');
const WISH_TO_USE = word(String.raw`buy|play|watch|find|download|install|kaufen|spielen|ansehen|anschauen|finden|lesen|herunterladen|installieren|nicht|kein\p{L}*`);
const WISH_TO_USE_ALL = new RegExp(`${WISH.source}[^.!?]*${WISH_TO_USE.source}`, 'iu');
/** What an order may write that is a text about a thing, not the thing: "write a mail about my website", "make a list of good games". */
const TEXT_FIRST = new RegExp(`(?:${MAKE})\\s+(?:me\\s+|us\\s+|mir\\s+|uns\\s+)?(?:[\\p{L}\\d'’-]+\\s+){0,3}?(?:e-?mails?|mails?|messages?|texts?|posts?|poems?|jokes?|story|stories|summary|summaries|lists?|reviews?|repl(?:y|ies)|captions?|titles?|slogans?|ideas?|questions?|notes?|reminders?|appointments?|nachricht(?:en)?|gedichte?|witze?|geschichten?|zusammenfassung|liste|bewertung|antwort|ideen|fragen|notiz|erinnerung|termine?)${R}`, 'iu');
/** "Turn my notes into a letter": what counts is what it becomes. */
const BECOMES = new RegExp(`${L}(?:turn|convert|wandle?|mache?)${R}[^.!?]*?${L}(?:into|in\\s+eine?n?|aus)${R}`, 'iu');
/** "Make it smaller", "mach die Gegner langsamer": something that is there. */
const REMAKE = new RegExp(`${ORDER}(?:make|mache?|setze?|put)\\s+(?:it|them|this|that|the|es|sie|ihn|die|der|den|das)${R}`, 'iu');
/** From here on it is what the thing is about. */
const TOPIC = new RegExp(`${L}(?:about|regarding|concerning|that\\s+explains?|über|wegen|zum\\s+thema|bezüglich)${R}[\\s\\S]*$`, 'iu');
const QUESTION = /^\W*(?:(?:so|and|but|hi|hey|hello|hallo|ok(?:ay)?|na|und|also)[,\s]+)*(?:what|how|why|which|who|whose|where|when|is|are|was|were|does|did|do|has|have|should|shall|(?:can|could|would)\s+(?!(?:you|u)\b|(?:i|we)\s+(?:get|have)\b)|wie|was|warum|wieso|weshalb|welche[rsnm]?|wer|wessen|wo|wann|ist|sind|war|hat|haben|gibt|lohnt|soll(?:te)?|kann\s+(?:ich|man)|brauch(?:e|t)?\s+(?:ich|man)|macht|tell\s+me|explain|erklär(?:e|en|t)?)(?![\p{L}])/iu;
/** Something of the person's own that does not work: said without a question, it asks for a repair. */
const FAULT = new RegExp(`${L}(?:crash(?:es|ed)?|(?:is|are)\\s+broken|(?:does|do)(?:n['’]?t|\\s+not)\\s+(?:work|run|load|open|start)|(?:stopped|quit)\\s+working|gives?\\s+an?\\s+error|kaputt|(?:läuft|geht|funktioniert|lädt|startet|öffnet)\\s+(?:\\p{L}+\\s+)?nicht|stürzt\\s+(?:\\p{L}+\\s+)?ab)${R}`, 'iu');
const VERBLESS = new RegExp(`^\\W*(?:[\\p{L}\\d-]+\\s+){0,3}?(?:${THINGS.map(([, re]) => re.source).join('|')})\\s*,?\\s+(?:zu[mr]?|über|für|about|on|for|with|mit|to|where|that|wo|die|der|das)${R}[^?]*$`, 'iu');
const HAS_VERB = word(String.raw`is|are|was|were|went|came|looks?|has|had|have|says?|said|loves?|likes?|likes|ist|sind|war|waren|lief|kam|kommt|hat|hatte|gibt|gefällt|sieht|läuft|arrived|works?|costs?|kostet|i|we|ich|wir|my|mein\p{L}*`);

/** What one does with a thing that stays as it is. In an order, English and German. */
const USE_EN = String.raw`open|show|read|find|search|look\s+(?:for|at|up)|send|share|print|play|watch|tell|explain|describe|summari[sz]e|compare|check|count|list|give|delete|copy|download|upload|close|start|launch|run|install|recommend|suggest|remember|remind|save|rename|buy|order|visit|click|scroll|fill|log|sign`;
const USE_DE = String.raw`öffne|zeige?|lies|suche?|finde?|schau|sende|schicke?|teile?|drucke?|spiele?|sage?|erkläre?|beschreibe?|fasse?|vergleiche?|prüfe?|zähle?|liste?|gib|lösche?|kopiere?|lade?|schließe?|starte?|installiere?|empfiehl|merke?|erinnere?|speichere?|kaufe?|bestelle?|besuche?|klicke?|fülle?`;
const USE_INF = String.raw`öffnen|zeigen|lesen|vorlesen|suchen|finden|anschauen|ansehen|senden|schicken|teilen|drucken|ausdrucken|spielen|sagen|erklären|beschreiben|zusammenfassen|vergleichen|prüfen|zählen|löschen|kopieren|herunterladen|schließen|starten|installieren|empfehlen|merken|erinnern|speichern|kaufen|bestellen|besuchen|klicken|ausfüllen`;
const USES = [orderOf(`${USE_EN}|${USE_DE}`), askedDe(USE_INF)];
/** Something told, not asked for: it is over, somebody else does it, it is an opinion, or somebody likes it. */
const REMARK = new RegExp([
  String.raw`${L}(?:yesterday|last\s+(?:week|night|month|year)|once|long\s+ago|gestern|vorgestern|neulich|damals|letzte[ns]?\s+(?:woche|nacht|monat|jahr|mal))${R}`,
  String.raw`${L}(?:i|we|he|she|they|you|it|(?:my|our|his|her|their|the|this|that)\s+[\p{L}-]+)\s+(?:\p{L}+ly\s+|just\s+|already\s+)?(?:was|were|went|got|came|had|made|said|saw|bought|sent|wrote|played|won|lost|found|took|felt|\p{L}{2,}ed)${R}`,
  String.raw`(?<!(?:would|['’]?d)\s)${L}(?:loves?|likes?|enjoys?|hates?|mag|mögen|liebt?|gefällt|gefallen|thanks|thank\s+you|danke)${R}`,
  String.raw`${L}(?:is|are|ist|sind)\s+(?:so\s+|really\s+|very\s+|sehr\s+|echt\s+|wirklich\s+)?(?:great|nice|fun|cool|good|lovely|beautiful|ready|done|finished|toll|schön|super|gut|klasse|fertig|da)${R}`,
  String.raw`${L}(?:i\s+(?:think|find|believe|feel)|in\s+my\s+opinion|wants?\s+to\s+(?:be|become|learn|study)|(?:ich|wir)\s+(?:finden?|glauben?|denken?|meinen?))${R}`,
  String.raw`${L}(?:war|waren|lief|liefen|kam|kamen|hatten?|gab|wurden?)${R}`, String.raw`${L}(?:ist|sind|hat|habe|haben|hast)${R}[^.!?]*${L}\p{L}*ge\p{L}+(?:t|en)${R}`,
  String.raw`${L}(?:mein|unser|sein|ihr)e?\s+\p{L}+\s+(?:programmiert|baut|macht|schreibt|bastelt|dreht|arbeitet|spielt)${R}|${L}(?:is|are|am)\s+(?:making|building|writing|playing|reading|watching|working)${R}`,
].join('|'), 'iu');
/** Words for such a thing that are as often something else ("lay the table", "the code word"): alone they are no sign of work. */
const WEAK = word(String.raw`tables?|code|programs?|documents?|sites?|contracts?|invoices?|seiten?|\p{L}*(?:vertrag|dokument)`);
const POLITE = new RegExp(`${L}(?:please|pls|plz|bitte|(?:can|could|would|will)\\s+(?:you|u|we)|\\p{L}+st\\s+du(?:\\s+(?:mir|uns))?|(?:würden|könnten|können)\\s+sie|(?:need|needs|wants?|would\\s+love|would\\s+like|braucht?|brauchen|möchte|hätte)|(?<=^[\\p{L}]{3,}\\s)(?:me|us|mir|uns)|(?:as|into|als)\\s+(?:an?|eine?n?))${R}`, 'iu');
const SHORT_WORDS = 45;

const thingsIn = (text: string): ThingKind[] => THINGS.filter(([, re]) => re.test(text)).map(([k]) => k);
/** Quoted text, addresses and paths are mentioned, not asked for. */
const plain = (text: string): string => text.normalize('NFC').replace(/"[^"\n]{3,}"|“[^”]{3,}”|„[^“”]{3,}[“”]|`[^`]+`|\b[a-z]+:\/\/\S+/gi, ' ');

const ONE_OF_THEIRS = new RegExp(`${L}(?:my|our|this|that|these|those|the|your|mein\\p{L}*|unser\\p{L}*|dies\\p{L}*|der|die|das|den|dem)\\s+(?:[\\p{L}-]+\\s+){0,2}?(?:${THINGS.map(([, re]) => re.source).join('|')})`, 'iu');
const IS_THERE = new RegExp(`${L}(?:there(?:\\s+is|['’]s)|i\\s+have|we\\s+have|here\\s+is|hier\\s+(?:ist|liegt)|es\\s+gibt|(?:ich|wir)\\s+haben?)${R}`, 'iu');

export interface Making { kinds: ReadonlySet<ThingKind>; /** Something that is there is changed or repaired. */ change: boolean }

export function thingToMake(message: string, options: { /** A folder is open: what is said about a thing is about work in it. */ folderOpen?: boolean } = {}): Making {
  const none: Making = { kinds: new Set(), change: false }; const text = plain(String(message ?? '')).trim();
  if (!text || text.length > 4_000) return none;
  const all = thingsIn(text); const kinds = new Set<ThingKind>(); let change = false;
  if (!all.length && !/programmier/iu.test(text)) return none;
  // A full stop inside a file name or number ends nothing.
  for (const raw of text.split(/[!?\n]+|\.(?=\s|$)/)) {
    const sentence = raw.trim(); if (!sentence) continue;
    // "Why is my page blank, please fix it": the order after the question still counts.
    const asks = QUESTION.test(sentence); const said = asks ? sentence.replace(/^[^,;]*(?:[,;]|$)/, '').trim() : sentence;
    if (!said) continue;
    const object = said.replace(TOPIC, ''); const aText = TEXT_FIRST.test(object) && !BECOMES.test(object);
    if (MAKES.some((re) => re.test(said)) && !aText) {
      for (const k of thingsIn(object)) kinds.add(k);
      if (kinds.size && REMAKE.test(said) && !BECOMES.test(said)) change = true;
      if (!kinds.size && /programmier/iu.test(said)) kinds.add('script');
    }
    if (!asks && WISH.test(object) && !WISH_TO_USE.test(said)) for (const k of thingsIn(object)) kinds.add(k);
    if (!asks && VERBLESS.test(sentence) && !HAS_VERB.test(sentence) && !USES.some((re) => re.test(sentence))) for (const k of thingsIn(object)) kinds.add(k);
    // Named, and neither asked about nor told of nor to be used as it is: work.
    if (!kinds.size && !asks && text.split(/\s+/).length <= SHORT_WORDS && (options.folderOpen || POLITE.test(said)) && !aText && !REMARK.test(said) && !USES.some((re) => re.test(said)) && !WISH_TO_USE_ALL.test(said)) {
      const strong = thingsIn(object.replace(new RegExp(WEAK.source, 'giu'), ' '));
      for (const k of strong.length ? strong : POLITE.test(said) ? thingsIn(object) : []) kinds.add(k);
      // A state is described ("the text on my page is too small"), or it is "mine": it is there already.
      if (kinds.size && /(?<![\p{L}])(?:my|our|the|mein\p{L}*|unser\p{L}*|die|das|der|dem)(?![\p{L}])/iu.test(object)) change = true;
    }
    // A change names what is changed anywhere in the message: "The ball goes through the wall in my game, can you fix that".
    if ((CHANGES.some((re) => re.test(said)) && !aText) || (!asks && FAULT.test(said) && all.some((k) => k === 'page' || k === 'game' || k === 'app' || k === 'script'))) {
      if (!kinds.size) { for (const k of all) kinds.add(k); change = kinds.size > 0; }
    }
  }
  // One sentence says what is there, the next what is wrong or wanted: "Unsere Seite nennt noch den alten Vorstand. Trag bitte Frau Lenz ein."
  if (!kinds.size && options.folderOpen && text.split(/\s+/).length <= SHORT_WORDS && (ONE_OF_THEIRS.test(text) || IS_THERE.test(text))) {
    const parts = text.split(/[!?\n]+|\.(?=\s|$)/).map((s) => s.trim()).filter(Boolean); const plainOnes = parts.filter((s) => !QUESTION.test(s) && !REMARK.test(s) && !USES.some((re) => re.test(s)) && !TEXT_FIRST.test(s));
    if (parts.length >= 2 && plainOnes.length === parts.length) return { kinds: new Set(all), change: true };
  }
  return kinds.size ? { kinds, change } : none;
}

/** Asks for an answer in words although it is worded as a wish: "can you tell me what an app is". */
const TELL_ME = new RegExp(`^\\W*(?:(?:can|could|would)\\s+(?:you|u)\\s+(?:please\\s+)?(?:tell|explain)|(?:kannst|könntest)\\s+du\\s+(?:mir|uns)\\s+(?:bitte\\s+)?(?:sagen|erklären))${R}`, 'iu');
/**
 * A question about such things in general ("what makes a good website?"), not about one that is there ("what does my page say?"). Returns the
 * message without the words for the things, so that they bring no tools along; null for anything else.
 */
export function asksAboutThings(message: string): string | null {
  const text = plain(String(message ?? '')).trim();
  if (!text || text.length > 300 || /[\\/]|\b[\w-]+\.[a-z0-9]{2,5}\b/i.test(text) || !thingsIn(text).length || ONE_OF_THEIRS.test(text)) return null;
  if (!text.split(/[.!?\n]+/).filter((s) => s.trim()).every((s) => QUESTION.test(s.trim()) || TELL_ME.test(s.trim()))) return null;
  return THINGS.reduce((t, [, re]) => t.replace(new RegExp(re.source, 'giu'), ' '), text);
}

/** An order to change something without saying what ("mach es größer"): the thing of the message before is meant. */
export function changesSomething(message: string): boolean {
  const text = plain(String(message ?? '')).trim();
  return text.length > 0 && text.length <= 300 && !QUESTION.test(text) && CHANGES.some((re) => re.test(text)) && !TEXT_FIRST.test(text);
}

/** What makes, runs and checks each kind: single tools, not whole groups, so that a request carries only what it can use. */
const TOOLS: Record<ThingKind, readonly string[]> = {
  page: ['create_design', 'verify_web_artifact'], game: ['run_checks', 'verify_web_artifact'], app: ['create_personal_app', 'run_checks', 'verify_web_artifact'], script: ['run_checks'],
  letter: ['create_office_document', 'export_document_pdf', 'document_read'], table: ['create_office_document'], slides: ['create_office_document'],
  // A narrated video is the Studio agent's work; the slideshow of given pictures is not.
  video: ['delegate_to_agent', 'create_video'],
};
const TO_CHANGE: Partial<Record<ThingKind, readonly string[]>> = { page: ['workshop_edit', 'workshop_status', 'run_checks'], letter: ['office_app_edit'], table: ['office_app_edit', 'document_read'], slides: ['office_app_edit', 'document_read'], video: ['workshop_edit', 'workshop_status'] };
export function toolsForMaking(making: Making): string[] {
  return [...new Set([...making.kinds].flatMap((k) => [...TOOLS[k], ...(making.change ? TO_CHANGE[k] ?? [] : [])]))];
}
/** Things that are files of their own: with no folder open they still have to be written somewhere. A letter or a table can stand in the chat. */
export const isMadeOfFiles = (making: Making): boolean => ['page', 'game', 'app', 'script'].some((k) => making.kinds.has(k as ThingKind));
