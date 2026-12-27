/**
 * Working days: "the first working day of January", "third Werktag of April 2027", "10 working days after 4 January". A notice, a rent and a
 * reminder hang on them, and a model that counts them in its head took the Saturday out of a notice period where the law counts it (27 Dec 2026).
 * German public holidays that hold in every state are known; a day that is one only in some states is named, not left out.
 */
import { addDaysYmd, weekdayOfYmd } from './timeResolution';

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
/** Easter Sunday (Gauss, in the form of Meeus and Jones). */
export function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return ymd(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}
/** Holidays in all of Germany. */
export function germanHolidays(y: number): Map<string, string> {
  const e = easter(y); const from = (days: number) => addDaysYmd(e, days);
  return new Map([[ymd(y, 1, 1), 'New Year\'s Day'], [from(-2), 'Good Friday'], [from(1), 'Easter Monday'], [ymd(y, 5, 1), 'Labour Day'], [from(39), 'Ascension Day'], [from(50), 'Whit Monday'], [ymd(y, 10, 3), 'German Unity Day'], [ymd(y, 12, 25), 'Christmas Day'], [ymd(y, 12, 26), 'second day of Christmas']]);
}
/** Holidays in some states only. */
export function stateHolidays(y: number): Map<string, string> {
  return new Map([[ymd(y, 1, 6), 'Epiphany (Baden-Württemberg, Bavaria, Saxony-Anhalt)'], [ymd(y, 3, 8), 'Women\'s Day (Berlin, Mecklenburg-Western Pomerania)'], [addDaysYmd(easter(y), 60), 'Corpus Christi (Baden-Württemberg, Bavaria, Hesse, North Rhine-Westphalia, Rhineland-Palatinate, Saarland)'], [ymd(y, 8, 15), 'Assumption Day (Saarland, parts of Bavaria)'],
    [ymd(y, 9, 20), 'Children\'s Day (Thuringia)'], [ymd(y, 10, 31), 'Reformation Day (the northern and eastern states without Berlin)'], [ymd(y, 11, 1), 'All Saints\' Day (Baden-Württemberg, Bavaria, North Rhine-Westphalia, Rhineland-Palatinate, Saarland)']]);
}

export interface WorkingDay { date: string; basis: string }
const ORDER: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: -1, erste: 1, zweite: 2, dritte: 3, vierte: 4, fünfte: 5, letzte: -1 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ALSO: Record<string, number> = { januar: 1, februar: 2, märz: 3, mai: 5, juni: 6, juli: 7, oktober: 10, dezember: 12 };
const DAY_WORD = String.raw`(working days?|work ?days?|business days?|werktag(?:s|es|e|en)?|arbeitstag(?:s|es|e|en)?)`;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const said = (d: string) => `${NAMES[weekdayOfYmd(d)]} ${d}`;

/** The n-th working day counted from `from` (included when `itself`), forwards or back. */
function count(from: string, n: number, itself: boolean, saturdays: boolean, german: boolean): { date: string; skipped: string[] } {
  const step = n < 0 ? -1 : 1; let left = Math.abs(n), day = itself ? from : addDaysYmd(from, step); const skipped: string[] = [];
  for (let guard = 0; guard < 2_000; guard += 1, day = addDaysYmd(day, step)) {
    const y = Number(day.slice(0, 4)); const wd = weekdayOfYmd(day); const free = german ? germanHolidays(y).get(day) : undefined;
    if (free && wd !== 0) skipped.push(`${day} ${free}`);
    if (wd === 0 || (wd === 6 && !saturdays) || free) continue;
    if (german) { const some = stateHolidays(y).get(day); if (some) skipped.push(`counted as a working day, but a holiday in some states: ${day} ${some}`); }
    left -= 1; if (!left) break;
  }
  return { date: day, skipped };
}

/** `text` is lower case. Null when it asks for no working day; `resolve` turns the day it counts from into a date. */
export function workingDay(text: string, today: string, german: boolean, resolve: (day: string) => string | null): (WorkingDay & { time: string | null }) | { error: string } | null {
  if (!new RegExp(DAY_WORD).test(text)) return null;
  const clock = /\s+(?:at\s+|um\s+)?(\d{1,2}:\d{2})$/.exec(text); const time = clock ? clock[1].padStart(5, '0') : null; const t = clock ? text.slice(0, clock.index) : text;
  let from = '', n = 0, itself = false, how = ''; let word = '';
  const nth = new RegExp(String.raw`^(?:the\s+|der\s+|am\s+|on\s+)*(?:(\d{1,2})(?:st|nd|rd|th|\.)?|(${Object.keys(ORDER).join('|')})[nrms]?)\s+${DAY_WORD}\s*(?:of|in|im|des|vom)?\s*(?:the\s+)?(next month|this month|(?:monats?\s+)?[a-zäöü]+)(?:\s+(\d{4}))?$`).exec(t);
  const away = new RegExp(String.raw`^(?:(?:the\s+)?(next|an?)|(\d{1,3}))\s+${DAY_WORD}(?:\s+(after|from|before|nach|ab|vor)\s+(.+))?$`).exec(t) ?? new RegExp(String.raw`^in\s+()(\d{1,3})\s+${DAY_WORD}()()$`).exec(t);
  if (nth) {
    n = nth[1] ? Number(nth[1]) : ORDER[nth[2]]; word = nth[3]; itself = true; const name = nth[4].replace(/^monats?\s+/, ''); const [ty, tm] = today.split('-').map(Number);
    let m = MONTHS.indexOf(name) + 1 || ALSO[name] || 0, y = nth[5] ? Number(nth[5]) : ty;
    if (name === 'this month') m = tm; else if (name === 'next month') { m = tm % 12 + 1; y = tm === 12 ? ty + 1 : ty; } else if (!m) return null; else if (!nth[5] && m < tm) y += 1; // a month without a year that is over means the next one
    if (!n) return { error: 'there is no 0th working day' };
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); from = n < 0 ? ymd(y, m, last) : ymd(y, m, 1); how = `${n < 0 ? 'last' : `number ${n}`} of ${y}-${String(m).padStart(2, '0')}`;
  } else if (away) {
    n = away[2] ? Number(away[2]) : 1; word = away[3]; const back = /^(?:before|vor)$/.test(away[4] ?? ''); const anchor = away[5] ? resolve(away[5]) : today; if (!anchor) return { error: `the day to count from ("${away[5]}") is not clear; give its date` };
    if (!n) return { error: 'give a number of working days' }; if (back) n = -n; from = anchor; how = `${Math.abs(n)} ${back ? 'before' : 'after'} ${anchor}, that day not counted`;
  } else return { error: 'write it as "third working day of January 2027", "last working day of March" or "10 working days after 2027-01-04"' };
  const office = count(from, n, itself, false, german), law = count(from, n, itself, true, german);
  const werktag = word.startsWith('werktag'); const chosen = werktag ? law : office;
  const other = office.date === law.date ? 'With Saturdays counted it is the same day' : werktag ? `Counted Monday to Friday only it would be ${said(office.date)}` : `Where Saturdays count (German law says Werktag, as for giving notice to a landlord, § 573c BGB) it is EARLIER: ${said(law.date)}`;
  // Federal Court of Justice, 27.04.2005, VIII ZR 206/04 and 13.07.2010, VIII ZR 129/09.
  const rule = werktag ? ' For a notice to a landlord Saturday counts as a Werktag, unless the last day itself falls on one; for paying the rent it does not.' : '';
  return { date: chosen.date, time, basis: `working day ${how}, ${werktag ? 'Monday to Saturday' : 'Monday to Friday'}: ${said(chosen.date)}. ${other}.${rule}${chosen.skipped.length ? ` Holidays on the way: ${chosen.skipped.join('; ')}.` : ''}${german ? '' : ' Public holidays are NOT considered: only the German ones are known here.'}` };
}
