/**
 * What a page made for somebody says to its readers in that person's name, laid before the one who made it, once.
 *
 * Match of 29 December 2026: "Do not invent anything about us" was in the order, and the page of a repair shop said that people who love bikes
 * work there and that every job is done by hand, one bike at a time. The report said that nothing was invented. The strict last look
 * (renderFreshLook) knows this fault, but it comes only after forty steps; a website is made in twenty. So the sentences whose words are not
 * from the order are picked out here without a model, and the model says about each who told it so.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const FORBIDS = /\b(?:(?:do\s+not|don['’]?t|never|without)\s+(?:invent\w*|mak(?:e|ing)\s+(?:\w+\s+){0,2}up)|nothing\s+(?:invented|made\s+up)|(?:erfinde\w*|denk\w*)\s+(?:\w+\s+){0,3}(?:nichts|nicht|keine?)|(?:nichts|keine?)\s+(?:\w+\s+){0,2}erf(?:inden|unden\w*))/iu;
const THEIRS = /(?<!\p{L})(?:my|our|mein\p{L}{0,2}|unser\p{L}{0,3})\s+(?:\p{L}+[- ]){0,4}(?:shop|store|business|company|firm|practice|restaurant|caf[eé]|bakery|studio|workshop|club|school|hotel|agency|salon|laden|geschäft|firma|praxis|betrieb|werkstatt|verein|schule|unternehmen|bäckerei|b(?:ü|ue)ro)(?!\p{L})/iu;
const MADE_UP_ANYWAY = /(?<!\p{L})(?:fictional|imaginary|made-up|invented|example|demo|placeholder|sample|story|game|fiktiv\p{L}*|erfunden\p{L}*|beispiel\p{L}*|geschichte|spiel)(?!\p{L})/iu;

/** Whether the order is about a page that speaks for somebody, and its words are therefore theirs to say. */
export const speaksForThem = (request: string): boolean => FORBIDS.test(request) || (THEIRS.test(request) && !MADE_UP_ANYWAY.test(request));

const ENTITIES: Record<string, string> = { amp: '&', nbsp: ' ', mdash: '—', ndash: '–', euro: '€', rsquo: '’', lsquo: '‘', quot: '"', copy: '©', hellip: '…', middot: '·', '#39': "'", auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' };
/** A sign this table does not know becomes a space: a ";" left in a sentence would make it look like code, and the whole claim would go unread. */
const decode = (s: string): string => s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]\w{1,9});/gi, (_all, n: string) => {
  const name = n.toLowerCase(); if (ENTITIES[name]) return ENTITIES[name];
  const code = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : name.startsWith('#') ? Number(name.slice(1)) : 0;
  return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
});
const clean = (s: string): string => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** The sentences of a page as its reader meets them: the text between its tags, and the texts its script puts there. */
export function sentencesOf(source: string, kind: 'html' | 'js'): string[] {
  const out: string[] = [];
  if (kind === 'html') {
    const body = source.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|svg|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ');
    for (const block of body.split(/<\/?(?:p|h[1-6]|li|div|section|article|header|footer|main|td|th|tr|br|small|figcaption|label|button|blockquote|dt|dd|legend|title|ul|ol|nav|option)\b[^>]*>/i)) out.push(clean(block));
  } else {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    // What code looks for on the page is no text for a reader.
    const shown = code.replace(/\b(?:querySelector(?:All)?|closest|matches|getElementById|addEventListener|getAttribute|setAttribute)\([^()\n]*\)?/g, ' ');
    for (const m of shown.matchAll(/'((?:[^'\\\n]|\\.){12,400})'|"((?:[^"\\\n]|\\.){12,400})"|`((?:[^`\\]|\\.){12,1200})`/g)) {
      const text = (m[1] ?? m[2] ?? m[3]).replace(/\\(['"`])/g, '$1').replace(/\$\{[^}]*\}/g, '…');
      for (const part of /<\w+[\s>]/.test(text) ? sentencesOf(text, 'html') : [clean(text)]) out.push(part);
    }
  }
  return out.flatMap((s) => s.split(/(?<=[.!?])\s+(?=\p{Lu})/u)).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 3 && /\p{L}{3}/u.test(s) && !/[{}=;]|=>|\w\(\)|:\w+\(|\w\(\w+\)|^[?+:,.]|\?\s*\w+\s*:/.test(s));
}

const SMALL = new Set('this that with from your have will what when where which their them they there here then than each every also just only more most about into over after before please choose select enter pick step back next continue confirm click tap press email name phone date time today open close closed menu home page book booking service services price prices total review'.split(' '));
const words = (s: string): string[] => (s.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
const stem = (w: string): string => w.slice(0, Math.max(4, Math.min(6, w.length - 1)));
/** Tells the visitor what to do or what went wrong: says nothing about whom the page is for. */
const GUIDES = /^(?:please|bitte|choose|select|enter|pick|step|skip|switch|toggle|wähle?n?|gib|geben)(?!\p{L})/iu;

/** The sentences in which at least two words are not from the order: what somebody has to answer for. */
export function notFromTheOrder(sentences: readonly string[], request: string): string[] {
  const known = new Set(words(request).map(stem)); const out: string[] = [];
  for (const s of sentences) {
    if (GUIDES.test(s) || out.includes(s)) continue;
    const own = words(s).filter((w) => !SMALL.has(w) && !known.has(stem(w)));
    if (own.length >= 2) out.push(s);
  }
  return out;
}

export interface SaidOnPage { said: string[]; books: boolean; page: string }
const BOOKS = /type\s*=\s*["'](?:date|time|datetime-local)["']|\b(?:time ?slots?|slots?|appointments?|termin\p{L}*|uhrzeit)\b/iu;
const MOST = 24;

/** What was written for the page in this turn; null when the order leaves the words free or there is no page. */
export function saidOnPage(input: { requestText: string; files: readonly string[] }): SaidOnPage | null {
  if (!speaksForThem(input.requestText)) return null;
  const pages = input.files.filter((f) => /\.html?$/i.test(f)); if (!pages.length) return null;
  const said: string[] = []; let all = '';
  for (const f of [...pages, ...input.files.filter((x) => /\.(?:[cm]?js|jsx|tsx|ts)$/i.test(x) && !/(?:^|[\\/.])(?:test|spec|node_modules|dist)(?:[\\/.]|$)/i.test(x))].slice(0, 12)) {
    let text = ''; try { if (fs.statSync(f).size < 400_000) text = fs.readFileSync(f, 'utf8'); } catch { /* gone again */ }
    all += text;
    for (const s of notFromTheOrder(sentencesOf(text, /\.html?$/i.test(f) ? 'html' : 'js'), input.requestText)) if (!said.includes(s)) said.push(s);
  }
  const books = BOOKS.test(all);
  return said.length || books ? { said, books, page: path.basename(pages[0]) } : null;
}

export function saidMessage(f: SaidOnPage): string {
  const parts: string[] = ['Before this goes to the person, look at it as they will. Pandesh read every sentence of the page against their request.'];
  if (f.said.length) parts.push(`These sentences say something in words that are not from the request:\n${f.said.slice(0, MOST).map((s) => `- "${s.length > 170 ? `${s.slice(0, 169)}…` : s}"`).join('\n')}${f.said.length > MOST ? `\n- and ${f.said.length - MOST} more` : ''}\nAsk of each: who told you so? How they work, who they are, how good, how fast, how long already, what a thing contains, what they will do for the customer (call, confirm, send): what the person did not say is invented, also when it sounds friendly and also in small print. Take it out or say only what is known. An invitation, a heading or a hint how to use the page is fine and stays.`);
  if (f.books) parts.push('The page takes an order or a booking. Go once to its last step and look: Does the last message say only what really happens? Where nothing is sent or stored, it may not say that the booking has arrived. Does it fit what was chosen, each way? Can a time be chosen today that has already passed? Is something not asked for without which a choice cannot be carried out (an address to go to)? Put it right, or name it in your answer as what is still missing.');
  parts.push('Make small changes with edit_file, look at the page again, and then give your whole closing answer again. Do not write that nothing was invented unless it is so now. If everything is in order, change nothing.');
  return parts.join('\n\n');
}
