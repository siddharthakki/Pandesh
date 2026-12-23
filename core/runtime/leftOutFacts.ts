/**
 * "Make a presentation from notes.txt": a price, two dates and a phone number were not in the slides, and the
 * answer listed what is in them as if that were all (live 2026-12-23). Which dates, times, amounts and numbers of a short source are
 * nowhere in the document made from it is a fact from the disk. Whether they belong there is not: notes hold private remarks too. So the
 * model reads the list once, and what stays out is named beside the answer. Nothing is called unfinished for it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { xmlText } from './callVerifiers';
import { fileNamesIn } from './deliverableLedger';
import { readFileTextForModel } from './readFileText';
import { extractToolResultText } from './replyReading';
import { succeeded, type Call } from './turnFacts';

export interface LeftOut { source: string; made: string; facts: Array<{ shown: string; line: string }> }

const SOURCE = /\.(?:txt|md|docx|pdf)$/i;
const DOCUMENT = /\.(?:docx|pptx|pdf|html?|md|txt)$/i;
const MAX_SOURCE = 6_000;
const MAX_BYTES = 20 * 1024 * 1024;
/** A wanted length, a choice, or another kind of text: then leaving out is the order. */
const CHOOSES = /(?<!\p{L})(?:summar\p{L}*|short(?:er|en)?|brief(?:ly)?|overview|only|just|except|without|leave\s+out|main|key|most\s+important|highlights?|gist|teaser|poem|quiz|headline|tl;?dr|zusammenfass\p{L}*|zusammengefasst|kurz\p{L}*|knapp\p{L}*|überblick|nur|außer|ohne|lass\p{L}*\s+weg|wichtigst\p{L}*|stichpunkt\p{L}*|gedicht|(?:one|two|three|four|five|\d+|ein\p{L}*|zwei|drei|vier|fünf)\s+(?:sentences?|lines?|words?|paragraphs?|sätze\p{L}*|satz|zeilen?|wörter\p{L}*|absätze?))(?!\p{L})/iu;
/** Lines that say of themselves that they are not for everybody. */
const PRIVATE = /(?<!\p{L})(?:private?|privat\p{L}*|confidential|vertraulich|internal|intern|secret|geheim|don'?t\s+(?:write|say|mention|tell)|do\s+not\s+(?:write|say|mention|tell)|not\s+for|nicht\s+(?:rein|mit|er)?(?:schreiben|sagen|erwähnen|weitersagen)|nicht\s+für)(?!\p{L})/iu;

const MONTH = String.raw`(jan(?:uary?|uar)?|feb(?:ruary?|ruar)?|mar(?:ch)?|märz?|maerz|apr(?:il)?|may|mai|june?|juni|july?|juli|aug(?:ust)?|sept?(?:ember)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?)(?!\p{L})\.?`;
const monthOf = (name: string): number => { const n = name.toLowerCase().replace(/^mae?r|^mär/, 'mar').replace('mai', 'may').replace('okt', 'oct').replace('dez', 'dec').slice(0, 3); return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(n) + 1; };
const DAY = String.raw`(?<![\d.,:])(\d{1,2})(?:st|nd|rd|th|\.)?`;
const TO = String.raw`\s*(?:to|until|till|and|bis(?:\s+zum)?|und|&|[-–—/])\s*`;
const CURRENCY = String.raw`(?:€|\$|£|%|euros?|eur|usd|dollars?|chf|francs?|franken|pounds?|cents?|percent|prozent)(?!\p{L})`;
export interface Fact { keys: string[]; shown: string; at: number }

/** Dates, times, phone numbers and numbers of a text, each written one way. `loose`: for the document, where a doubtful form counts as each thing it can be. */
export function factsIn(text: string, loose = false): Fact[] {
  const out: Fact[] = []; let rest = text.normalize('NFKC');
  const take = (source: string, read: (m: RegExpExecArray) => { keys: string[] } | null) => {
    rest = rest.replace(new RegExp(source, 'giu'), (...a) => {
      const where = a.findIndex((x) => typeof x === 'number'); const m = a.slice(0, where) as unknown as RegExpExecArray; const f = read(m); if (!f) return m[0];
      out.push({ ...f, at: a[where] as number, shown: m[0].replace(/\s+/g, ' ').trim().replace(/[.,;:]$/, '') }); return m[0].replace(/[^\n]/g, ' ');
    });
  };
  const date = (d: string, m: number): string[] => (Number(d) >= 1 && Number(d) <= 31 && m >= 1 && m <= 12 ? [`d${Number(d)}-${m}`] : []);
  const dates = (...k: string[][]) => (k.every((x) => x.length) ? { keys: k.flat() } : null);
  take(`${DAY}${TO}${DAY}\\s*(?:of\\s+)?${MONTH}`, (m) => dates(date(m[1], monthOf(m[3])), date(m[2], monthOf(m[3]))));
  take(`(?<!\\p{L})${MONTH}\\s+${DAY}${TO}${DAY}(?![\\d:])`, (m) => dates(date(m[2], monthOf(m[1])), date(m[3], monthOf(m[1]))));
  take(`${DAY}\\s*(?:of\\s+)?${MONTH}`, (m) => dates(date(m[1], monthOf(m[2]))));
  take(`(?<!\\p{L})${MONTH}\\s+${DAY}(?![\\d:])`, (m) => dates(date(m[2], monthOf(m[1]))));
  take(String.raw`(?<!\d)\d{4}-(\d{2})-(\d{2})(?!\d)`, (m) => dates(date(m[2], Number(m[1]))));
  take(String.raw`(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.(?:\s?\d{4}|\s?\d{2}(?!\d))?`, (m) => dates(date(m[1], Number(m[2]))));
  take(String.raw`(?<![\d/])(\d{1,2})/(\d{1,2})/\d{2,4}(?!\d)`, (m) => dates([...date(m[1], Number(m[2])), ...date(m[2], Number(m[1]))]));
  take(String.raw`(?<![\d.,])([01]?\d|2[0-4])(?::([0-5]\d)|\.([0-5]\d)(?=\s*(?:uhr|h|[ap]\.?m\b)))\s*(uhr|h(?!\p{L})|[ap]\.?m\.?(?!\p{L}))?`, (m) => clock(m[1], m[2] ?? m[3], m[4], loose));
  take(String.raw`(?<![\d.,:])(\d{1,2})\s*(uhr|[ap]\.?m\.?(?!\p{L}))`, (m) => clock(m[1], '00', m[2], loose));
  take(String.raw`(?<![\d.,])(?:\+|0)\d?[\d ()/-]{5,}\d(?!\d)`, (m) => { const digits = m[0].replace(/\D/g, ''); return digits.length >= 7 ? { keys: [`p${digits}`] } : null; });
  take(String.raw`(?<![\p{L}\d_.,-])(?:(?:€|\$|£|chf|eur)\s?)?(\d{1,3}(?:[.,'’ ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)(?!\d)(?:\s?${CURRENCY})?(?![\p{L}\d])`, (m) => {
    const raw = m[1]; const thousands = /^\d{1,3}(?:[.,'’ ]\d{3})+(?:[.,]\d{1,2})?$/.test(raw);
    const n = Number(thousands ? raw.replace(/[.,'’ ](?=\d{3})/g, '').replace(',', '.') : raw.replace(',', '.'));
    if (!Number.isFinite(n)) return null;
    const money = m[0].replace(raw, '').trim().length > 0; if (!loose && !money && n < 10) return null; // "rooms for 4": a word as often as a number
    const two = loose ? /^(\d{1,2})[.,](\d{1,2})$/.exec(raw) : null;
    return { keys: [`n${n}`, ...(two ? [...date(two[1], Number(two[2])), ...(two[2].length === 2 ? clock(two[1], two[2], undefined, true)?.keys ?? [] : [])] : [])] };
  });
  return out.sort((x, y) => x.at - y.at);
}
function clock(h: string, min: string, half: string | undefined, loose: boolean): { keys: string[] } | null {
  let hour = Number(h); if (hour > 24) return null;
  const pm = /^p/i.test(half ?? ''), am = /^a/i.test(half ?? '');
  if (pm && hour < 12) hour += 12; if (am && hour === 12) hour = 0;
  const t = (hour * 60 + Number(min)) % 1440;
  return { keys: loose && !pm && !am ? [`t${t}`, `t${(t + 720) % 1440}`] : [`t${t}`] };
}

/** What the source says and the document does not, with the line it stands in. */
export function missingFacts(source: string, made: string): LeftOut['facts'] {
  const has = factsIn(made, true); const keys = new Set(has.flatMap((f) => f.keys)); const digits = made.replace(/[\s()/.-]/g, '');
  const numbers = new Set([...made.matchAll(/(?<![\d:.,])\d{1,2}(?![\d:]|[.,]\d)/g)].map((m) => Number(m[0])));
  const there = (k: string): boolean => keys.has(k) || (k[0] === 'p' && digits.includes(k.slice(1).replace(/^0/, ''))) || (k[0] === 't' && Number(k.slice(1)) % 60 === 0 && numbers.has(Number(k.slice(1)) / 60)) || (k[0] === 'n' && Number(k.slice(1)) < 100 && numbers.has(Number(k.slice(1))));
  const out: LeftOut['facts'] = []; const seen = new Set<string>();
  for (const raw of source.split(/\r?\n/)) {
    if (PRIVATE.test(raw)) continue;
    const line = raw.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim();
    for (const f of factsIn(line)) if (!f.keys.every(there) && !seen.has(f.keys.join())) { seen.add(f.keys.join()); out.push({ shown: f.shown, line: line.replace(/\s+/g, ' ').slice(0, 200) }); }
  }
  return out;
}

/** The text of a document, slides and notes of a presentation included; null when it cannot be read. */
export async function documentText(file: string): Promise<string | null> {
  try {
    const size = fs.statSync(file).size; if (!size || size > MAX_BYTES) return null;
    if (/\.(?:pptx|docx)$/i.test(file)) {
      const zip = await JSZip.loadAsync(fs.readFileSync(file));
      const parts = Object.keys(zip.files).filter((n) => /^ppt\/(?:slides\/slide|notesSlides\/notesSlide|charts\/chart|diagrams\/data)\d+\.xml$|^word\/(?:document|header\d*|footer\d*|footnotes)\.xml$/.test(n));
      return (await Promise.all(parts.map(async (p) => xmlText((await zip.file(p)!.async('string')).replace(/<a:fld\b[\s\S]*?<\/a:fld>/g, ''))))).join('\n');
    }
    return await readFileTextForModel(file, size);
  } catch { return null; }
}

const madeFrom = (request: string, name: string): boolean => new RegExp(String.raw`(?<!\p{L})(?:in|from|of|on|with|using|use|see|take|out\s+of|aus|von|mit|nach|im|nimm|siehe)\s+(?:\p{L}+\s+){0,3}["'\x60(]?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\w-])`, 'iu').test(request.replace(/\\/g, '/'));

/** `made`: the files this turn wrote. Null: nothing left out, or not that kind of request. */
export async function factsLeftOut(q: { requestText: string; root: string; calls: readonly Call[]; made: readonly string[]; /** The file was not there before this turn. */ isNew: (file: string) => boolean }): Promise<LeftOut | null> {
  if (CHOOSES.test(q.requestText)) return null;
  const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const names = fileNamesIn(q.requestText).filter((n) => SOURCE.test(n) && madeFrom(q.requestText, n));
  const sources = names.map((n) => path.resolve(q.root, n)).filter((f) => fs.existsSync(f) && !q.made.some((m) => same(m, f)));
  const documents = [...new Set(q.made.map((f) => path.resolve(f)))].filter((f) => DOCUMENT.test(f) && fs.existsSync(f));
  // "Add the line with the total to payments.txt": the person said what goes into their file, and the other figures of the invoice do not.
  if (documents.length === 1 && !q.isNew(documents[0])) return null;
  if (sources.length !== 1 || documents.length !== 1) return null; // more than one: which fact belongs where is not plain
  const base = path.basename(sources[0]).toLowerCase();
  if (!succeeded(q.calls).some((c) => /^(?:read_|document_)/.test(c.tool) && (JSON.stringify(c.args ?? {}).toLowerCase().includes(base) || extractToolResultText(c.result).slice(0, 400).toLowerCase().includes(base)))) return null;
  const source = await documentText(sources[0]); if (!source || source.length > MAX_SOURCE) return null;
  const made = await documentText(documents[0]); if (!made?.trim()) return null;
  const facts = missingFacts(source, made);
  return facts.length ? { source: path.basename(sources[0]), made: path.basename(documents[0]), facts } : null;
}

/** For the model: the lines of the source, each with what is missing of it. */
export function leftOutMessage(l: LeftOut): string {
  const by = new Map<string, string[]>(); for (const f of l.facts) by.set(f.line, [...(by.get(f.line) ?? []), f.shown]);
  return `These facts of ${l.source} are nowhere in ${l.made}:\n${[...by].slice(0, 15).map(([line, shown]) => `- ${shown.join(', ')} (from the line: "${line}")`).join('\n')}\nPut in what the reader needs, in the same file${/\.pptx$/i.test(l.made) ? ', on the slides that are there: when the user said how many slides, that number stays' : ''}. Leave out what is private or not meant for them. If all that is needed is already there, change nothing.`;
}
export const leftOutNote = (l: LeftOut): string => `**Not in ${l.made}:** ${l.facts.slice(0, 10).map((f) => f.shown).join(', ')}${l.facts.length > 10 ? ` and ${l.facts.length - 10} more` : ''} (from ${l.source}).`;
