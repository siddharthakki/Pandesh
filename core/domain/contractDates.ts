/**
 * "By when do I have to cancel the gym?" The text said: begins on 1 October 2025, runs for 18 months, notice two months before it ends. The model
 * reckoned in its head, took April 2026 for the end and told the person that they were locked in (packaged app, 27 Dec 2026); with two other
 * contracts the last day came out one day late. When a text names one begin, one term and a notice, Pandesh works the days out itself.
 *
 * A term that begins on the 15th ends on the 14th; a notice of one month before that end has to be there on the 14th of the month before.
 */
import { addDaysYmd, weekdayOfYmd } from './timeResolution';

const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, mär: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12 };
const NAME = String.raw`(?:jan(?:uar[y]?)?|feb(?:ruar[y]?)?|mar(?:ch)?|märz|apr(?:il)?|may|mai|june?|juni|july?|juli|aug(?:ust)?|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?)`;
const DATE = String.raw`(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})\.(\d{1,2})\.(\d{4})|(\d{1,2})(?:st|nd|rd|th|\.)?\s+(?:of\s+)?(${NAME})\.?,?\s+(\d{4})|(${NAME})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}))`;
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, 'twenty-four': 24, twenty: 20, thirty: 30, ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, achtzehn: 18, vierundzwanzig: 24, zwanzig: 20, dreißig: 30 };
const COUNT = String.raw`(\d{1,3}|${Object.keys(WORDS).join('|')})[\s-]*(days?|weeks?|months?|years?|tag(?:e|en)?|wochen?|monat(?:e|en|s)?|jahr(?:e|en|es)?)`;
const BEGIN = new RegExp(String.raw`(?<!\p{L})(?:starts?|starting|begins?|beginning|commence(?:s|ment)?|effective|valid|vertragsbeginn|versicherungsbeginn|mietbeginn|beginn|beginnt|startet|gültig)(?!\p{L})[^.\n\d]{0,30}?${DATE}`, 'giu');
const TERM = new RegExp(String.raw`(?<!\p{L})(?:(?:minimum|initial|contract)?\s*(?:term|duration)|runs?(?:\s+for)?|lasts?|(?:mindest)?(?:vertrags)?laufzeit|läuft)(?!\p{L})[^.\n\d]{0,30}?(?<![\p{L}\d])${COUNT}|(?<![\p{L}\d])${COUNT}\s*(?:minimum\s+|initial\s+|contract\s+)?(?:term|contract|laufzeit)(?!\p{L})`, 'giu');
const NOTICE = new RegExp(String.raw`(?<![\p{L}\d])${COUNT}['’]?\s*(?:before|prior to|(?:of\s+)?notice|vor\s|zum\s+(?:ende|ablauf|vertragsende|laufzeitende))|(?<!\p{L})(?:notice(?:\s+period)?|kündigungsfrist)(?!\p{L})[^.\n\d]{0,25}?(?<![\p{L}\d])${COUNT}`, 'giu');
const LONGER = new RegExp(String.raw`(?<!\p{L})(?:extend\p{L}*|renew\p{L}*|prolong\p{L}*|verlänger\p{L}*)(?!\p{L})[^.\n\d]{0,40}?(?<![\p{L}\d])${COUNT}`, 'giu');

const pad = (n: number) => String(n).padStart(2, '0');
interface Span { n: number; unit: 'day' | 'month' }
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const said = (d: string) => `${DAYS[weekdayOfYmd(d)]} ${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

function dateIn(g: Array<string | undefined>): string | null {
  const [iy, im, id, dd, dm, dy, wd, wm, wy, mm, md, my] = g; const m = wm ?? mm;
  const [y, mo, d] = iy ? [iy, im, id] : dd ? [dy, dm, dd] : [wy ?? my, String(MONTH[(m ?? '').toLowerCase().slice(0, 3)] ?? 0), wd ?? md];
  const ymd = `${y}-${pad(Number(mo))}-${pad(Number(d))}`; return !Number.isNaN(Date.parse(`${ymd}T00:00:00Z`)) && new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) === ymd ? ymd : null;
}
function spanIn(n: string | undefined, unit: string | undefined): Span | null {
  if (!n || !unit) return null; const c = WORDS[n.toLowerCase()] ?? Number(n); if (!(c > 0)) return null; const u = unit.toLowerCase();
  return /^[dt]/.test(u) ? { n: c, unit: 'day' } : /^w/.test(u) ? { n: c * 7, unit: 'day' } : /^m/.test(u) ? { n: c, unit: 'month' } : { n: c * 12, unit: 'month' };
}
function shift(from: string, s: Span, sign: 1 | -1): string {
  if (s.unit === 'day') return addDaysYmd(from, sign * s.n);
  const [y, m, d] = from.split('-').map(Number); const t = y * 12 + m - 1 + sign * s.n; const yy = Math.floor(t / 12); const mm = t - yy * 12 + 1;
  return `${yy}-${pad(mm)}-${pad(Math.min(d, new Date(Date.UTC(yy, mm, 0)).getUTCDate()))}`;
}
const only = <T>(all: T[]): T | null => { const kinds = [...new Map(all.map((x) => [JSON.stringify(x), x])).values()]; return kinds.length === 1 ? kinds[0] : null; };
const spans = (text: string, re: RegExp): Span[] => [...text.matchAll(re)].flatMap((m) => spanIn(m[1] ?? m[3], m[2] ?? m[4]) ?? []);
const plain = (s: Span) => (s.unit === 'day' ? (s.n % 7 ? `${s.n} days` : `${s.n / 7} week${s.n === 7 ? '' : 's'}`) : `${s.n} month${s.n === 1 ? '' : 's'}`);

export interface ContractDates { begin: string; term: Span; notice: Span | null; end: string; noticeBy: string | null; longer: Span | null; rounds: number }

/** The dates, when the text names exactly one begin and one term; several contracts in one text are left to the reader. */
export function contractDates(raw: string, today: string): ContractDates | null {
  const text = raw.slice(0, 200_000); const begin = only([...text.matchAll(BEGIN)].flatMap((m) => dateIn(m.slice(1)) ?? [])); const term = only(spans(text, TERM)); if (!begin || !term) return null;
  const notice = only(spans(text, NOTICE)); const longer = only(spans(text, LONGER)); let rounds = 0; let end = addDaysYmd(shift(begin, term, 1), -1); let by = notice && shift(end, notice, -1);
  // Past already and extended by itself: the round that runs now, and the next day that counts.
  while (longer && (by ?? end) < today && rounds < 60) { rounds += 1; end = addDaysYmd(shift(addDaysYmd(end, 1), longer, 1), -1); by = notice && shift(end, notice, -1); }
  return { begin, term, notice, end, noticeBy: by, longer, rounds };
}

const ASKED = /\b(?:cancel\p{L}*|notice|terminat\p{L}*|expir\p{L}*|ends?|ending|runs? out|get out|deadline|by when|until when|renew\p{L}*|extend\p{L}*|contract)\b|(?<!\p{L})(?:künd\p{L}*|gekünd\p{L}*|frist\p{L}*|bis wann|endet|läuft\s+(?:\S+\s+){0,6}(?:aus|ab)|verlänger\p{L}*|vertrag\p{L}*|laufzeit)(?!\p{L})/iu;
export const asksAboutTheEnd = (request: string): boolean => ASKED.test(request);

/** What the model is told beside the text; null when there is nothing certain to say. */
export function contractDatesNote(text: string, today: string): string | null {
  const c = contractDates(text, today); if (!c) return null; const past = (c.noticeBy ?? c.end) < today; const wd = c.noticeBy ? weekdayOfYmd(c.noticeBy) : 1;
  return `DATES WORKED OUT BY PANDESH from this text (begin ${said(c.begin)}, term ${plain(c.term)}${c.notice ? `, notice ${plain(c.notice)}` : ''}${c.longer ? `, then ${plain(c.longer)} more each time` : ''}). Tell these and do not reckon them anew: `
    + `${c.rounds ? `the first term and ${c.rounds - 1 ? `${c.rounds - 1} extension(s)` : 'its last day for a notice'} are past, so it now runs until ${said(c.end)}` : `the term ends on ${said(c.end)}`}.`
    + (c.noticeBy ? ` ${past ? 'The last day for a notice WAS' : 'A notice has to have arrived by'} ${said(c.noticeBy)}${!past && (wd === 0 || wd === 6) ? ' (a weekend: better some days before)' : ''}.` : '')
    + (c.longer && !past ? ` Without a notice it goes on until ${said(addDaysYmd(shift(addDaysYmd(c.end, 1), c.longer, 1), -1))}.` : '');
}
