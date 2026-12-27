/**
 * Content that is only a scaffold: a packing list whose items are "Item 1" to "Item 5", a letter to "[Name]", "Lorem ipsum". It was saved and
 * reported as done (2026-12-23). Before the card of a new document, such content goes back to the model once; if it comes again, the card
 * says so. A list that is numbered because the things are ("Room 1", "Chapter 2" with text under it), and a form or template the
 * person asked for, are none of it.
 */

/** A line that holds nothing but a general word and a number. */
const NUMBERED = /^(?:(?:list\s+)?(?:item|entry|point|bullet|example|placeholder|option|task|thing|product|article|name|text|value|title|line)|eintrag|punkt|artikel|gegenstand|beispiel|platzhalter|aufgabe|ding|produkt|titel|zeile|listenpunkt)\s*#?\s*\d{1,3}$/i;
const FIELD = String.raw`(?:full\s+|first\s+|last\s+|company\s+|street\s+|phone\s+|e-?mail\s+)?(?:name|date|time|address|company|title|phone|number|e-?mail|amount|price|place|city|position|signature|text|content|description|topic|recipient|sender|datum|uhrzeit|adresse|anschrift|firma|titel|telefon|nummer|betrag|preis|ort|stadt|unterschrift|inhalt|beschreibung|thema|empfänger|absender)`;
/** "[Name]", "[Your address]", "[insert date here]", "{{amount}}": not a link, a source mark or a box to tick. */
const BRACKETED = new RegExp(String.raw`(?:\[\s*(?:(?:your|the|ihr|ihre|dein|deine|recipient'?s|customer'?s)\s+${FIELD}|${FIELD}|(?:insert|enter|add|fill\s+in)\s[^\]\n]{1,40}|[^\]\n]{1,40}\s(?:here|hier|einfügen|eintragen|einsetzen))\s*\](?!\s*[(:])|\{\{\s*[\w .-]{2,40}\s*\}\})`, 'gi');
const FILLER = /\blorem\s+ipsum\b|^\W*(?:(?:your|some|sample|placeholder|dummy)\s+(?:text|content)(?:\s+(?:goes\s+)?here)?|(?:text|content|description|details)\s+(?:goes\s+)?here|(?:hier\s+)?(?:beispiel|platzhalter|muster)text(?:\s+hier)?|text\s+hier(?:\s+einfügen)?)\W*$/gim;
const WANTED = /\b(?:templates?|forms?|placeholders?|blank|empty|skeleton|scaffold|fill(?:[- ]?in|able)?|sample|dummy|mock-?up|lorem|vorlagen?|formular\w*|muster\w*|platzhalter\w*|leere?[nmrs]?|blanko|ausfüll\w*|gerüst)\b/i;

/** What only the person can fill in: their own name and address, and who the letter goes to. */
const THEIR_OWN = /^\[\s*(?:(?:your|ihr|ihre|dein|deine|landlord'?s?|company|recipient'?s?|street|postcode|zip|eure?|sender'?s?)\b[^\]]*|city|ort|stadt|address|adresse|anschrift|signature|unterschrift|phone(?:\s+number)?|telefon\w*|e-?mail(?:\s+address)?)\s*\]$/i;
/** A letter with real sentences keeps its gaps for these: left out, it was saved without a name under "Yours sincerely" (packaged app, 27 Dec 2026). */
const MIN_REAL_WORDS = 40;

/** The scaffold parts of a text, at most four, as they stand there; empty when it is real content or the person asked for a scaffold. */
export function placeholdersIn(text: string, request: string): string[] {
  const body = String(text ?? ''); const asked = String(request ?? '');
  if (!body.trim() || WANTED.test(asked)) return [];
  const lines = body.split(/\r?\n/).filter((l) => !/^\s*#{1,6}\s/.test(l) && !/^[\s|:*=_-]*$/.test(l)).map((l) => l.replace(/^\s*(?:[-*+•▢☐]|\d+[.)])\s*/, '').replace(/^\[[ x]?\]\s*/i, '').replace(/[*_`]/g, '').replace(/[\s:.;,]+$/, '').trim()).filter(Boolean);
  const numbered = lines.filter((l) => NUMBERED.test(l));
  const found = [
    // Two of them, and at least half of what is there: one "Option 1" between real sentences is a heading, not a gap.
    ...(numbered.length >= 2 && numbered.length * 2 >= lines.length && new Set(numbered.map((l) => l.replace(/\d+$/, '').trim().toLowerCase())).size === 1 ? numbered : []),
    ...[...body.matchAll(BRACKETED)].map((m) => m[0]), ...[...body.matchAll(FILLER)].map((m) => m[0].trim()),
  ];
  const real = (body.replace(BRACKETED, ' ').match(/\p{L}{2,}/gu) ?? []).length;
  return [...new Set(found)].filter((f) => !(real >= MIN_REAL_WORDS && THEIR_OWN.test(f))).filter((f) => !asked.toLowerCase().includes(f.toLowerCase())).slice(0, 4);
}

const TODAY_HOLE = /\[\s*(?:insert\s+|enter\s+)?(?:(?:today'?s|current)\s+date|(?:aktuelles|heutiges)\s+datum)(?:\s+(?:here|hier|einfügen|eintragen|einsetzen))?\s*\]/gi;
/** "[Date]" says today only where it stands alone on its line, as at the top of a letter. */
const DATE_LINE = /^([ \t]*)\[\s*(?:date|datum)(?:\s+(?:here|hier|einfügen|eintragen|einsetzen))?\s*\]([ \t]*)$/gim;

/** The arguments with the holes for today's date filled, and the date; null when there is none or the person asked for a scaffold. */
export function fillToday(args: Record<string, unknown>, request: string, now = new Date()): { args: Record<string, unknown>; date: string } | null {
  if (WANTED.test(String(request ?? ''))) return null;
  let date = '';
  const put = (hole: string): string => (date = new Intl.DateTimeFormat(/datum/i.test(hole) ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(now));
  const walk = (v: unknown): unknown => typeof v === 'string' ? v.replace(TODAY_HOLE, put).replace(DATE_LINE, (hole, before: string, after: string) => `${before}${put(hole)}${after}`)
    : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  const filled = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, /^(?:find|output|filePath|path)$/.test(k) ? v : walk(v)]));
  return date ? { args: filled, date } : null;
}

/** The words of a new document a tool call would write, one per line; null for a call that writes none. */
export function documentWords(tool: string, args: Record<string, unknown>): string | null {
  if (tool === 'export_document_pdf') return typeof args.markdown === 'string' ? args.markdown : null;
  if (tool === 'write_file') return /\.(?:md|txt|rtf)$/i.test(String(args.filePath ?? '')) && typeof args.content === 'string' ? args.content : null;
  if (tool !== 'create_office_document') return null;
  const out: string[] = [];
  const walk = (v: unknown, key: string): void => {
    if (typeof v === 'string') { if (!/^(?:type|output|style|name|layout|align|format|formula|card)$/i.test(key)) out.push(/heading|title/i.test(key) ? `# ${v}` : v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key); return; }
    if (v && typeof v === 'object') { const o = v as Record<string, unknown>; const heading = /heading|title/i.test(String(o.type ?? '')); for (const [k, x] of Object.entries(o)) walk(x, heading && k === 'text' ? 'heading' : k); }
  };
  for (const k of ['title', 'blocks', 'sheets', 'slides']) walk(args[k], k);
  return out.join('\n');
}

export const PLACEHOLDER_ONLY = 'NOT DONE, and no approval was asked: the content is only a placeholder';
export const placeholderReturn = (found: readonly string[]): string => `${PLACEHOLDER_ONLY} (${found.map((f) => `"${f}"`).join(', ')}). Write the real content the user asked for and call this tool again. Choose sensible items yourself; for something only the user knows (a name, a date), leave it out or ask them.`;
export const placeholderCardLine = (found: readonly string[]): string => `NOTE: this still holds placeholders instead of content: ${found.map((f) => `"${f}"`).join(', ')}.`;

/** A PDF was asked for and no Office file: it is made in one call, without a Word file on the way. */
export function wantsOnlyAPdf(request: string): boolean {
  const t = String(request ?? '');
  return /\bpdfs?\b/i.test(t) && !/\b(?:word|docx?|excel|xlsx?|spreadsheets?|powerpoint|pptx?|slides?|decks?|presentations?|office|präsentation\w*|\w*dokument\s+und|tabellenkalkulation|(?:into|to|as)\s+an?\s+document)\b/i.test(t);
}
export const PDF_IN_ONE_CALL = 'NOT DONE, and no approval was asked: the user wants a PDF, not an Office file. Call export_document_pdf once with "markdown" (the whole content: headings, lists, tables) and "output" (the .pdf path).';
