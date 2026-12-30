/**
 * A reply that names a weekday and a date that do not belong together (re-run C2: the reminder tool said "due Tue 10 Nov,
 * 14:00", the reply said "Tuesday, November 11th" — 11 November 2026 is a Wednesday) is corrected from the dates the
 * turn's tools actually reported. Only a confident correction is made: the tool results must contain exactly one date in
 * that month with the stated weekday.
 */

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = '(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?';
const WEEKDAY_RE = '(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
// "Tuesday, November 11th" / "Tuesday November 11" and "Tuesday, 11 November" / "Tuesday the 11th of November"
// Case-insensitive like the PAIRS below and the lookups in fix(): a reply that writes "tuesday, november 11th" carries the same C2 slip.
const WEEKDAY_MONTH_DAY = new RegExp(`\\b${WEEKDAY_RE},?\\s+${MONTH_RE}\\s+(\\d{1,2})(st|nd|rd|th)?\\b`, 'gi');
const WEEKDAY_DAY_MONTH = new RegExp(`\\b${WEEKDAY_RE},?\\s+(?:the\\s+)?(\\d{1,2})(st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b`, 'gi');

function monthIndex(name: string): number {
  const n = name.toLowerCase().replace('.', '');
  return MONTHS.findIndex((m) => m.startsWith(n.slice(0, 3)));
}

function ordinal(day: number): string {
  if (day % 100 >= 11 && day % 100 <= 13) return 'th';
  return ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[day % 10] ?? 'th';
}

/** Dates (year, month, day) the tools reported: ISO dates and "Tue 10 Nov" style. */
export function toolReportedDates(toolTexts: string[], fallbackYear: number): Array<{ y: number; m: number; d: number }> {
  const out: Array<{ y: number; m: number; d: number }> = [];
  const text = toolTexts.join('\n');
  for (const m of text.matchAll(/\b(20\d\d)-(\d\d)-(\d\d)\b/g)) out.push({ y: +m[1], m: +m[2] - 1, d: +m[3] });
  for (const m of text.matchAll(new RegExp(`\\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\\w*,?\\s+(\\d{1,2})\\s+${MONTH_RE}(?:\\s+(20\\d\\d))?`, 'g'))) {
    out.push({ y: m[3] ? +m[3] : fallbackYear, m: monthIndex(m[2]), d: +m[1] });
  }
  return out;
}

function weekdayOf(y: number, m: number, d: number): number {
  return new Date(Date.UTC(y, m, d, 12)).getUTCDay();
}

const DE_DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const DE_MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PAIRS: ReadonlyArray<{ re: RegExp; day: number; month: number; months: string[]; days: string[] }> = [
  { re: new RegExp(`\\b(${EN_DAYS.join('|')})(,?\\s+(?:the\\s+)?)(\\d{1,2})((?:st|nd|rd|th)?\\s+(?:of\\s+)?)(${MONTHS.join('|')})\\b(?:,?\\s+(20\\d\\d))?`, 'gi'), day: 3, month: 5, months: MONTHS, days: EN_DAYS },
  { re: new RegExp(`\\b(${EN_DAYS.join('|')})(,?\\s+)(${MONTHS.join('|')})(\\s+)(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d\\d))?`, 'gi'), day: 5, month: 3, months: MONTHS, days: EN_DAYS },
  { re: new RegExp(`(?<!\\p{L})(${DE_DAYS.join('|')}|Sonnabend)(,?\\s+(?:de[nmr]\\s+)?)(\\d{1,2})(\\.\\s*)(${DE_MONTHS.join('|')})(?!\\p{L})(?:\\s+(20\\d\\d))?`, 'giu'), day: 3, month: 5, months: DE_MONTHS, days: DE_DAYS },
];

/**
 * "The next open day would be Monday, 5 January": in January 2027 the 5th is a Tuesday; the model had the calendar of the year that is ending
 * (packaged app, 27 Dec 2026). A coming date gets its own weekday. Left alone: a date that is past, one the person or a source writes with
 * that weekday, and one whose weekday the person named while the date came from nobody: there the date may be the slip.
 */
export function correctComingWeekdays(reply: string, asked: readonly string[], sources: readonly string[], now: Date = new Date()): DateFix {
  const corrections: Array<{ from: string; to: string }> = []; const squeeze = (s: string) => s.replace(/[\s,]+/g, ' ').toLowerCase();
  const said = squeeze(asked.join('\n')); const all = squeeze([...asked, ...sources].join('\n')); let text = reply;
  for (const p of PAIRS) text = text.replace(p.re, (whole: string, ...g: string[]) => {
    const name = g[0]; const d = Number(g[p.day - 1]); const mi = p.months.findIndex((m) => m.toLowerCase() === g[p.month - 1].toLowerCase()); const stated = g[5];
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    let at = Date.UTC(stated ? Number(stated) : now.getUTCFullYear(), mi, d); if (!stated && at < today - 60 * 86_400_000) at = Date.UTC(now.getUTCFullYear() + 1, mi, d);
    const right = new Date(at); if (mi < 0 || right.getUTCDate() !== d || at < today || at > today + 300 * 86_400_000) return whole;
    const wd = name.toLowerCase() === 'sonnabend' ? 6 : p.days.findIndex((x) => x.toLowerCase() === name.toLowerCase());
    if (wd === right.getUTCDay() || all.includes(squeeze(whole))) return whole;
    const dateSaid = all.includes(squeeze(whole.slice(name.length).replace(/^[,\s]+(?:the|de[nmr])?\s*/i, ''))) || sources.some((s) => s.includes(right.toISOString().slice(0, 10)));
    if (said.includes(name.toLowerCase()) && !dateSaid) return whole;
    const to = p.days[right.getUTCDay()] + whole.slice(name.length); corrections.push({ from: whole, to }); return to;
  });
  return { text, corrections };
}

export interface DateFix { text: string; corrections: Array<{ from: string; to: string }> }

export function correctWeekdayDates(reply: string, toolTexts: string[], now: Date = new Date()): DateFix {
  const year = now.getUTCFullYear();
  const reported = toolReportedDates(toolTexts, year);
  if (reported.length === 0) return { text: reply, corrections: [] };
  const corrections: Array<{ from: string; to: string }> = [];
  const fix = (whole: string, weekdayName: string, monthName: string, dayText: string, style: 'md' | 'dm') => {
    const wd = WEEKDAYS.indexOf(weekdayName.toLowerCase());
    const mi = monthIndex(monthName);
    const day = Number(dayText);
    const candidatesYear = reported.filter((r) => r.m === mi).map((r) => r.y);
    const y = candidatesYear[0] ?? year;
    if (mi < 0 || day < 1 || day > 31 || weekdayOf(y, mi, day) === wd) return whole;
    const matches = [...new Map(reported.filter((r) => r.m === mi && weekdayOf(r.y, r.m, r.d) === wd).map((r) => [`${r.y}-${r.m}-${r.d}`, r])).values()];
    if (matches.length !== 1) return whole;
    const right = matches[0].d;
    const to = style === 'md'
      ? whole.replace(new RegExp(`\\b${dayText}(st|nd|rd|th)?\\b`), (_m, suf) => `${right}${suf ? ordinal(right) : ''}`)
      : whole.replace(new RegExp(`\\b${dayText}(st|nd|rd|th)?\\b`), (_m, suf) => `${right}${suf ? ordinal(right) : ''}`);
    corrections.push({ from: whole, to });
    return to;
  };
  let text = reply.replace(WEEKDAY_MONTH_DAY, (whole, wd, mon, day) => fix(whole, wd, mon, day, 'md'));
  text = text.replace(WEEKDAY_DAY_MONTH, (whole, wd, day, _suf, mon) => fix(whole, wd, mon, day, 'dm'));
  return { text, corrections };
}
