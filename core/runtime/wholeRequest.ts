/**
 * An instant answer (no model) may be given only when it covers the WHOLE request. Two ways it did not (everyday round,
 * 2026-12-23): "What's the difference between a note and a reminder?" was answered with the list of reminders, and "How much
 * free disk space and RAM ...?" with the disks alone. Both checks only ever decline: the model then answers, as for anything else.
 */

/** A question about a thing itself (what it is, how one does it, how two differ), never an order to list or read it. English and German. */
const ABOUT_THE_THING = new RegExp([
  String.raw`\bdifferen(?:ce|t)\b|\bcompar(?:e|ed|ison)\b|\b(?:versus|vs)\b|\bbetter\b|\binstead\s+of\b|\bpros\s+and\s+cons\b|\bexplain\b|\bwhat\s+do(?:es)?\b[^.?!]{0,60}\bmean\b|\bmeaning\s+of\b`,
  String.raw`\bhow\s+(?:to\b|(?:do|does|can|could|should|would|did)\s+(?:i|you|we|one|people|an?|the|these|those|this|that|\w+s)\b)`,
  String.raw`\bwhat(?:'s|’s|\s+is)\s+an?\s|\bwhat\s+are\s+(?:\w+\s+)?\w+s\s*(?:for|good\s+for)?\s*\?*$|\bwhat(?:'s|\s+is)\s+the\s+(?:point|purpose|use|advantage)\b`,
  String.raw`\bunterschied\w*\b|\bunterscheide\w*\b|\bvergleich\w*\b|\bbesser\b|\banstatt\b|\berkl(?:ä|ae)r\w*|\bbedeute[tn]\b|\bwas\s+(?:ist|sind)\s+eine?\b|\bwozu\b|\bwie\s+(?:kann|k(?:ö|oe)nnen|mach\w*|geht|gehen|funktionier\w*|erstell\w*|leg\w*|stell\w*|setz\w*|richt\w*|f(?:ü|ue)g\w*|l(?:ö|oe)sch\w*)\b`,
].join('|'), 'i');

export function asksAboutTheThing(text: string): boolean {
  return ABOUT_THE_THING.test(String(text ?? ''));
}

const FILLER = new Set(('a an the my me i we you your is are was be do does did have has had got get there here any all some what whats which how much many show list tell give see check know '
  + 'please thanks thank can could would will want need let hey hi hello ok okay pandesh jarvis of for on in at to it its this that these those with and or but as well also plus both each every '
  + 'now right currently current moment still just left s re ve ll m d total overall about long exactly '
  + 'der die das den dem ein eine einen mein meine meinen meinem meiner mir ich du wir ist sind war habe hab hast haben hat gibt es noch wie viel viele was welche welcher welches zeig zeige bitte danke '
  + 'und oder auf in im am an zu von für fuer mit gerade jetzt aktuell alle dieser diesem diesen kannst könntest sag nenne').split(' '));

/** The words of a request an answer does not speak to: everything that is neither a filler word nor one of the answer's own words. */
export function wordsNotCovered(text: string, own: RegExp): string[] {
  const words = String(text ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.filter((w) => !FILLER.has(w) && !own.test(w));
}

/** Things people ask for that have an answer of their own. */
const SUBJECTS: Record<string, RegExp> = {
  reminders: /\breminders?\b|\berinnerung(?:en)?\b/i, notifications: /\bnotif\w*\b|\bbenachrichtigung\w*\b/i, tasks: /\b(?:tasks?|to-?dos?|jobs?|aufgaben?)\b/i, gmail: /\b(?:gmail|e-?mails?|mails?|inbox|posteingang)\b/i,
  calendar: /\b(?:calendar|appointments?|meetings?|events?|kalender|termine?)\b/i, notes: /\b(?:notes?|notizen?)\b/i, weather: /\b(?:weather|forecast|temperature|wetter)\b/i, news: /\b(?:news|nachrichten)\b/i,
  pc: /\b(?:ram|memory|cpu|gpu|disk|storage|arbeitsspeicher|speicherplatz|grafikkarte)\b/i, files: /\b(?:files?|folders?|dateien?|ordner)\b/i, time: /\b(?:time\s+is\s+it|date|uhrzeit|datum)\b/i,
};
const SECOND_PART = /(?:\b(?:and|plus|also|as\s+well\s+as|und|sowie|au(?:ß|ss)erdem)\b|[,;&]|[.?!]\s)([\s\S]*)$/i;

/** True when a second part of the request ("... and what's the weather?") asks for a thing the answer about `topics` does not hold. */
export function asksForAnotherThing(text: string, topics: readonly string[]): boolean {
  const rest = SECOND_PART.exec(String(text ?? ''))?.[1];
  return Boolean(rest && Object.entries(SUBJECTS).some(([name, re]) => !topics.includes(name) && re.test(rest)));
}
