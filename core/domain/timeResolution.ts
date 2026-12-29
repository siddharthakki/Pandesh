/**
 * Deterministic time resolution. The model never computes dates: relative
 * expressions ("tomorrow", "next Friday", "in 8 days") and wall-clock times are
 * resolved here against the real clock and an IANA zone, DST-correct.
 */

import { easter, workingDay } from './workingDays';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** Default clock times for a part of the day when the user gives no time ("tomorrow morning"). */
const DAY_PART_TIMES = { morning: '09:00', afternoon: '14:00', evening: '18:00', night: '20:00' } as const;
const WEEKDAY_SHORT: Record<string, number> = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A full or standard abbreviated English month name (not an arbitrary word that merely starts with one). */
const MONTH_NAME = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;

export interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number }

export function isValidTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export function hostTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function zonedParts(ms: number, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const year = n('year'), month = n('month'), day = n('day');
  return { year, month, day, hour: n('hour') % 24, minute: n('minute'), second: n('second'), weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

function offsetMs(utcMs: number, timeZone: string): number {
  const p = zonedParts(utcMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function addDaysYmd(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function weekdayOfYmd(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay();
}

/** Instant (ms) for a wall-clock date+time in `timeZone`. A time skipped by a spring-forward gap lands just after the gap. */
export function zonedWallToMs(date: string, time: string, timeZone: string): number {
  const asUtc = Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}Z`);
  if (!Number.isFinite(asUtc)) throw new Error(`invalid date/time ${date} ${time}`);
  let ms = asUtc - offsetMs(asUtc, timeZone);
  ms = asUtc - offsetMs(ms, timeZone);
  return ms;
}

/** Strict local wall time to ISO instant. Accepts YYYY-MM-DD and H:MM / HH:MM. */
export function localWallTimeToIso(date: string, time: string, timeZone: string): string {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!d || !t) throw new Error('date must be YYYY-MM-DD and time HH:MM');
  const hh = Number(t[1]), mm = Number(t[2]);
  if (hh > 23 || mm > 59) throw new Error('time must be a valid 24-hour HH:MM');
  const ymd = `${d[1]}-${d[2]}-${d[3]}`;
  if (new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) !== ymd) throw new Error(`${ymd} is not a real calendar date`);
  return new Date(zonedWallToMs(ymd, `${pad(hh)}:${pad(mm)}`, timeZone)).toISOString();
}

export function utcOffsetLabel(ms: number, timeZone: string): string {
  const m = Math.round(offsetMs(ms, timeZone) / 60_000);
  const sign = m >= 0 ? '+' : '-';
  const a = Math.abs(m);
  return `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export function formatZoned(ms: number, timeZone: string): string {
  return new Date(ms).toLocaleString('en-GB', { timeZone, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export interface ResolvedTime {
  /** Local calendar date in `timeZone`. */
  date: string;
  weekday: string;
  /** Local HH:MM, or null when the expression named a day only. */
  time: string | null;
  timeZone: string;
  /** ISO 8601 with the zone's real UTC offset at that instant, e.g. 2026-10-20T15:00:00-07:00 (only when a time is known). */
  iso: string | null;
  utc: string | null;
  utcOffset: string;
  /** How the answer was derived, for the model to quote. */
  basis: string;
}

export function parseClock(text: string): { time: string | null; rest: string } | { error: string } {
  let rest = text;
  let time: string | null = null;
  const m = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/.exec(rest)
    ?? /\bat\s+(\d{1,2}):(\d{2})\b/.exec(rest)
    ?? /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(rest);
  if (m) {
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const mer = (m[3] ?? '').replace(/\./g, '');
    if (mer) {
      if (h < 1 || h > 12) return { error: `"${m[0]}" is not a valid 12-hour time` };
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
    }
    if (h > 23 || min > 59) return { error: `"${m[0]}" is not a valid time` };
    time = `${pad(h)}:${pad(min)}`;
    rest = rest.replace(m[0], ' ');
  } else if (/\bnoon\b/.test(rest)) { time = '12:00'; rest = rest.replace(/\bnoon\b/, ' '); }
  else if (/\bmidnight\b/.test(rest)) { time = '00:00'; rest = rest.replace(/\bmidnight\b/, ' '); }
  return { time, rest: rest.replace(/\bat\b/g, ' ').replace(/\s+/g, ' ').trim() };
}

/** "utc", "europe/berlin", "berlin" -> the IANA zone, when exactly one is meant. */
function zoneNamed(name: string): string | null {
  const n = name.trim().replace(/ /g, '_').toLowerCase();
  if (/^(?:utc|gmt|z)$/.test(n)) return 'UTC';
  const all = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  const hits = all.filter((z) => z.toLowerCase() === n || z.toLowerCase().split('/').pop() === n);
  return hits.length === 1 ? hits[0] : null;
}

/** The moment `ms` as a result in `timeZone`. */
function resolvedAt(ms: number, timeZone: string, basis: string): ResolvedTime {
  const p = zonedParts(ms, timeZone); const date = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`; const time = `${pad(p.hour)}:${pad(p.minute)}`;
  return { date, weekday: WEEKDAYS[p.weekday], time, timeZone, iso: `${date}T${time}:00${utcOffsetLabel(ms, timeZone)}`, utc: new Date(ms).toISOString(), utcOffset: utcOffsetLabel(ms, timeZone), basis };
}

const FIXED_DAYS: Record<string, string> = { 'new years day': '1 january', 'new year': '1 january', 'new years eve': '31 december', 'christmas eve': '24 december', christmas: '25 december', 'christmas day': '25 december' };

const MONTH_WORDS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** "24 months from 15 March" and "one month before the end": the end was taken as the 15th and the last day for the notice came out one day late, twice (27 Dec 2026). */
const termNote = (from: string, sign: string): string => (/^(?:-|minus)$/.test(sign)
  ? `. For a notice before the end of a contract count from its LAST day: a term that began on the ${Number(from.slice(8))}. of a month ends the day before the ${Number(from.slice(8))}., so the last safe day may be one day earlier`
  : `. A contract that begins on ${from} and lasts that long ends the day BEFORE this date`);
/** Days counted from Easter Sunday, or a fixed MM-DD. */
const MOVING_DAYS: ReadonlyArray<[RegExp, number | string]> = [
  [/^(?:easter|easter sunday|ostern|ostersonntag)$/, 0], [/^(?:good friday|karfreitag)$/, -2], [/^(?:easter monday|ostermontag)$/, 1], [/^(?:ascension(?: day)?|christi himmelfahrt|himmelfahrt|vatertag)$/, 39], [/^(?:pentecost|whit sunday|pfingsten|pfingstsonntag)$/, 49],
  [/^(?:whit monday|pfingstmontag)$/, 50], [/^(?:corpus christi|fronleichnam)$/, 60], [/^(?:ash wednesday|aschermittwoch)$/, -46], [/^(?:rosenmontag|carnival monday)$/, -48],
  [/^(?:weihnachten)$/, '12-25'], [/^(?:heiligabend|heiliger abend)$/, '12-24'], [/^(?:silvester)$/, '12-31'], [/^(?:neujahr)$/, '01-01'], [/^(?:tag der (?:deutschen )?einheit|german unity day)$/, '10-03'],
];

/** The everyday German words for days and times; a model that speaks German with the person asks in German too ("Donnerstag 31.12.2026", 27 Dec 2026). */
const GERMAN: ReadonlyArray<[RegExp, string]> = [
  [/(?<!\p{L})übermorgen(?!\p{L})/gu, 'day after tomorrow'], [/(?<!\p{L})vorgestern(?!\p{L})/gu, 'day before yesterday'], [/(?<!\p{L})heute morgen(?!\p{L})/gu, 'this morning'], [/(?<!\p{L})heute(?!\p{L})/gu, 'today'], [/(?<!\p{L})gestern(?!\p{L})/gu, 'yesterday'],
  [/(?<!\p{L})morgen(?!\p{L})/gu, 'tomorrow'], [/(?<!\p{L})jetzt(?!\p{L})/gu, 'now'],
  ...(['sonntag', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag'] as const).map((d, i): [RegExp, string] => [new RegExp(`(?<!\\p{L})${d}(?!\\p{L})`, 'gu'), WEEKDAYS[i]]), [/(?<!\p{L})sonnabend(?!\p{L})/gu, 'saturday'],
  [/(?<!\p{L})nächste[nrms]?(?!\p{L})/gu, 'next'], [/(?<!\p{L})(?:letzte|vorige)[nrms]?(?!\p{L})/gu, 'last'], [/(?<![\p{L}]|\d\s?)(?:am|den|der)(?!\p{L})(?=\s+(?:\d|(?:sun|mon|tues|wednes|thurs|fri|satur)day))/gu, 'on'],
  ...(['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'] as const).map((m, i): [RegExp, string] => [new RegExp(`(\\d)\\.\\s*${m}(?!\\p{L})|(?<!\\p{L})${m}(?!\\p{L})`, 'gu'), `$1 ${MONTH_WORDS[i]}`]),
  [/(?<!\p{L})ende(?!\p{L})/gu, 'end of'], [/(?<!\p{L})anfang(?!\p{L})/gu, 'beginning of'], [/(?<!\p{L})mitte(?!\p{L})/gu, 'middle of'],
  [/(?<!\p{L})(?:tagen|tage)(?!\p{L})/gu, 'days'], [/(?<!\p{L})tag(?!\p{L})/gu, 'day'], [/(?<!\p{L})wochen(?!\p{L})/gu, 'weeks'], [/(?<!\p{L})woche(?!\p{L})/gu, 'week'], [/(?<!\p{L})monaten?(?!\p{L})/gu, 'months'], [/(?<!\p{L})stunden(?!\p{L})/gu, 'hours'], [/(?<!\p{L})stunde(?!\p{L})/gu, 'hour'], [/(?<!\p{L})minuten(?!\p{L})/gu, 'minutes'],
  [/\b(\d{1,2})[:.](\d{2})\s*uhr(?!\p{L})/gu, '$1:$2'], [/\b(\d{1,2})\s*uhr(?!\p{L})/gu, '$1:00'], [/(?<!\p{L})um(?=\s+\d)/gu, 'at'],
];
const COUNT_WORDS: Record<string, string> = { a: '1', an: '1', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', ten: '10', einem: '1', einer: '1', zwei: '2', drei: '3', vier: '4', fünf: '5', sechs: '6', acht: '8', zehn: '10' };
const inEnglish = (text: string): string => GERMAN.reduce((t, [from, to]) => t.replace(from, to), text).replace(/\s+/g, ' ').trim()
  .replace(/^(.*?)\s*\bin ([a-zäöü]+) (days?|weeks?|months?|hours?|minutes?)$/u, (m, before: string, n: string, unit: string) => (COUNT_WORDS[n] ? `${before ? `${before} + ` : 'in '}${COUNT_WORDS[n]} ${unit}` : m));

/**
 * Resolve a natural relative date/time expression against `nowMs` in `timeZone`.
 * Returns an error string for anything it cannot resolve unambiguously, so the
 * caller can ask the user instead of guessing. What a longer expression adds to a plain day or time (another zone, "+ 35 minutes",
 * "first Monday of", a date with no year) is worked out here and handed on; `basis` says how it was read.
 */
export function resolveTimeExpression(expression: string, nowMs: number, timeZone: string): ResolvedTime | { error: string } {
  if (!isValidTimeZone(timeZone)) return { error: `unknown time zone '${timeZone}'` };
  const text = inEnglish(expression.toLowerCase().replace(/[’']/g, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim());
  const again = (e: string, zone = timeZone) => resolveTimeExpression(e, nowMs, zone);
  const because = (r: ResolvedTime | { error: string }, how: string) => ('error' in r ? r : { ...r, basis: `${how}; ${r.basis}` });

  // "third working day of January", "last Werktag of March", "10 working days after 4 January" (workingDays.ts).
  const nowDay = zonedParts(nowMs, timeZone); const work = workingDay(text, `${pad(nowDay.year, 4)}-${pad(nowDay.month)}-${pad(nowDay.day)}`, /^Europe\/(?:Berlin|Busingen)$/.test(timeZone), (d) => { const r = again(d); return 'error' in r ? null : r.date; });
  if (work) return 'error' in work ? work : because(again(`${work.date}${work.time ? ` ${work.time}` : ''}`), work.basis);

  // A full timestamp: 2026-12-28T12:00:00, with or without an offset.
  const stamp = /^(\d{4}-\d{2}-\d{2})t(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (stamp) {
    if (!stamp[3]) return again(`${stamp[1]} ${stamp[2]}`);
    const ms = Date.parse(expression.trim());
    return Number.isFinite(ms) ? resolvedAt(ms, timeZone, `the moment ${expression.trim()} shown in ${timeZone}`) : { error: `${expression.trim()} is not a real date and time` };
  }

  // "the first Friday after 2026-11-24", "Monday before Christmas", "the Friday after next (from 2026-11-17)": a weekday counted from a day.
  // "two Fridays after" is the second one.
  const DAY_NAME = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
  const several = new RegExp(`^(two|three|four|2|3|4)\\s+${DAY_NAME}s\\s+(after|following|before)\\s+(.+)$`).exec(text);
  if (several) return again(`${{ two: 'second', three: 'third', four: 'fourth', 2: 'second', 3: 'third', 4: 'fourth' }[several[1]]} ${several[2]} ${several[3]} ${several[4]}`);
  const afterNext = new RegExp(`^(?:the\\s+)?${DAY_NAME}\\s+after\\s+next(?:\\s+(?:seen\\s+|counted\\s+|starting\\s+)?(?:from|after)\\s+(.+))?$`).exec(text);
  const beside = afterNext ? null : new RegExp(`^(?:the\\s+)?(?:(first|second|third|fourth|next|last)\\s+)?${DAY_NAME}\\s+(after|following|before)\\s+(?!next\\b)(.+)$`).exec(text);
  if (afterNext || beside) {
    const base = again(afterNext ? afterNext[2] ?? 'today' : beside![4]); const wd = WEEKDAYS.indexOf(afterNext?.[1] ?? beside![2]);
    // "Friday after 18:00" is a time of that Friday, and "after next week" counts from its end.
    if (!('error' in base) && !base.time && !/\b(?:week|month|year)\b/.test(afterNext?.[2] ?? beside?.[4] ?? '')) {
      const at = weekdayOfYmd(base.date); const nth = afterNext ? 1 : Math.max(0, ['first', 'second', 'third', 'fourth'].indexOf(beside![1] ?? 'first'));
      const days = beside?.[3] === 'before' ? -(((at - wd + 6) % 7) + 1 + 7 * nth) : ((wd - at + 6) % 7) + 1 + 7 * nth;
      return because(again(addDaysYmd(base.date, days)), `${text}, counted from ${base.weekday} ${base.date}`);
    }
  }

  // "45 days after 2026-03-03", "2 weeks before Christmas", "3 days from Friday": counted from that day, never that day itself.
  const counted = /^(?:the\s+)?(?:date\s+)?(?:exactly\s+)?(an?|\d{1,5})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\s+(after|before|from|past|prior to)\s+(.+)$/.exec(text);
  if (counted && !(counted[3] === 'from' && /^(?:now|today)$/.test(counted[4]))) {
    return again(`${counted[4]} ${/^(?:before|prior to)$/.test(counted[3]) ? 'minus' : 'plus'} ${counted[1].startsWith('a') ? 1 : counted[1]} ${counted[2]}`);
  }

  // "days between 2026-03-03 and 2026-04-17", "days until Christmas": the last day, and the number of days in `basis`.
  const between = /^(?:how many\s+)?(?:number of\s+)?days\s+(?:(?:between|from)\s+(.+?)\s+(?:and|to|until|till)\s+(.+)|(?:until|till|to)\s+(.+))$/.exec(text);
  if (between) {
    const from = again(between[1] ?? 'today'); const to = again(between[2] ?? between[3]);
    if ('error' in from) return from; if ('error' in to) return to;
    const n = Math.round((Date.parse(`${to.date}T00:00:00Z`) - Date.parse(`${from.date}T00:00:00Z`)) / 86_400_000);
    return because(to, `${n} day(s) from ${from.date} to ${to.date}`);
  }

  // "14:00 - 35 minutes", "now + 2 hours", "tomorrow + 3 days", "2026-01-31 + 1 month".
  const shift = /^(.+?)\s+([+-]|plus|minus)\s*(\d{1,5})\s*(minutes?|mins?|hours?|hrs?|h|days?|weeks?|months?|years?)$/.exec(text.replace(/(\S)\+/g, '$1 +'));
  if (shift) {
    const base = again(shift[1]); if ('error' in base) return base;
    const n = Number(shift[3]) * (/^(?:-|minus)$/.test(shift[2]) ? -1 : 1); const how = `${shift[1]} ${n < 0 ? '-' : '+'} ${Math.abs(n)} ${shift[4]}`;
    if (/^(?:mo|y)/.test(shift[4])) {
      const [y, m, d] = base.date.split('-').map(Number); const total = y * 12 + m - 1 + n * (shift[4].startsWith('y') ? 12 : 1);
      const yy = Math.floor(total / 12); const mm = total - yy * 12 + 1; const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      return because(again(`${pad(yy, 4)}-${pad(mm)}-${pad(Math.min(d, last))}${base.time ? ` ${base.time}` : ''}`), `${how}${d > last ? ` (that month has ${last} days)` : ''}${termNote(base.date, shift[2])}`);
    }
    if (/^[dw]/.test(shift[4])) return because(again(`${addDaysYmd(base.date, n * (shift[4].startsWith('w') ? 7 : 1))}${base.time ? ` ${base.time}` : ''}`), how);
    if (!base.utc) return { error: `"${shift[1]}" has no time to count from; give one, for example "${shift[1]} 14:00"` };
    return resolvedAt(Date.parse(base.utc) + n * (shift[4].startsWith('h') ? 3_600_000 : 60_000), timeZone, how);
  }

  // A time in another zone, shown in the person's own: "18:00 UTC", "9:00 today in Berlin".
  const away = /^(.*?)\s+(?:in\s+)?(utc|gmt|[a-z_]+\/[a-z_/]+)$/.exec(text) ?? /^(.*\d.*?)\s+in\s+([a-z][a-z ]+)$/.exec(text);
  const zone = away ? zoneNamed(away[2]) : null;
  if (away && zone) {
    const there = again(away[1].trim(), zone); if ('error' in there) return there;
    return there.utc ? resolvedAt(Date.parse(there.utc), timeZone, `${there.time} on ${there.date} in ${zone}, shown in ${timeZone}`) : there;
  }

  // Written with dots: 28.12.2026, and "5.45 today".
  const dotted = /^(.*?)\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b(.*)$/.exec(text);
  if (dotted) return again(`${dotted[1]}${dotted[4]}-${pad(Number(dotted[3]))}-${pad(Number(dotted[2]))}${dotted[5]}`);
  const dotTime = /^(?:(today|tomorrow|tonight)\s+(?:at\s+)?)?([01]?\d|2[0-3])\.([0-5]\d)(?:\s+(today|tomorrow|tonight))?$/.exec(text);
  if (dotTime && (dotTime[1] || dotTime[4])) return again(`${dotTime[1] ?? dotTime[4]} ${dotTime[2]}:${dotTime[3]}`);

  const now = zonedParts(nowMs, timeZone); const today = `${pad(now.year, 4)}-${pad(now.month)}-${pad(now.day)}`;
  // Feast days that move, and the German names of the fixed ones: "Easter", "Ostern 2027", "Good Friday". Without a year the next one.
  const feast = /^(?:(?:on|next|the)\s+)?([\p{L} ]+?)(?:\s+(\d{4}))?$/u.exec(text); const moving = feast ? MOVING_DAYS.find(([re]) => re.test(feast[1])) : undefined;
  if (feast && moving) {
    const on = (y: number) => (typeof moving[1] === 'number' ? addDaysYmd(easter(y), moving[1]) : `${pad(y, 4)}-${moving[1]}`);
    const y = feast[2] ? Number(feast[2]) : on(now.year) >= today ? now.year : now.year + 1;
    return because(again(on(y)), `${feast[1]} ${y}`);
  }
  const fixed = /^(new years day|new year|new years eve|christmas eve|christmas day|christmas)(?:\s+(\d{4}))?$/.exec(text);
  if (fixed) return again(`${FIXED_DAYS[fixed[1]]}${fixed[2] ? ` ${fixed[2]}` : ''}`);

  // A date with no year is the next one: "4 January", "next January 4th at 10:00".
  const clock = parseClock(text); const day = 'error' in clock ? '' : clock.rest;
  // "Saturday 23 January": the weekday beside a date is checked and not only dropped.
  const both = /^(?:on\s+)?(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s+(?:the\s+)?(.*\d.*[a-z]{3,}.*|[a-z]{3,}.*\d.*)|(.*[a-z]{3,}.*\d.*|.*\d.*[a-z]{3,}.*?)\s+(sun|mon|tue|wed|thu|fri|sat)[a-z]*)$/.exec(day);
  if (both && !('error' in clock)) {
    const plain = again(`${both[2] ?? both[3]}${clock.time ? ` ${clock.time}` : ''}`); const named = both[1] ?? both[4];
    if (!('error' in plain)) return plain.weekday.startsWith(named) ? plain : { error: `${plain.date} is a ${plain.weekday}, not a ${WEEKDAYS.find((w) => w.startsWith(named))}. Ask the person which of the two is meant, or say it` };
  }
  // "next second Monday", "first Monday of every month", "the last Friday of each month": the next one that comes.
  const coming = /^(?:the\s+)?(?:next\s+(first|second|third|fourth|last)\s+([a-z]+day)(?:\s+(?:of|in)\s+(?:the|a)\s+month)?|(?:next\s+)?(first|second|third|fourth|last)\s+([a-z]+day)\s+(?:of|in)\s+(?:every|each)\s+month)$/.exec(day);
  if (coming && !('error' in clock)) {
    const which = `${coming[1] ?? coming[3]} ${coming[2] ?? coming[4]}`; const at = clock.time ? ` ${clock.time}` : '';
    const here = again(`${which} of this month${at}`); if ('error' in here || (here.utc ? Date.parse(here.utc) > nowMs : here.date >= today)) return here;
    return again(`${which} of next month${at}`);
  }
  const noYear = /^(?:(?:on|the|next)\s+)*(?:(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})|([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?)$/.exec(day);
  if (noYear && MONTH_NAME.test(noYear[2] ?? noYear[3])) {
    const md = `${pad(MONTHS.indexOf((noYear[2] ?? noYear[3]).slice(0, 3)) + 1)}-${pad(Number(noYear[1] ?? noYear[4]))}`;
    const year = `${pad(now.year, 4)}-${md}` >= today ? now.year : now.year + 1;
    return because(again(`${pad(year, 4)}-${md}${!('error' in clock) && clock.time ? ` ${clock.time}` : ''}`), 'no year given, so the next one');
  }

  // "first Monday of the month", "last day of February 2028", "end of next month".
  const part = /^(?:the\s+)?(first|second|third|fourth|last|end)\s*(day|sunday|monday|tuesday|wednesday|thursday|friday|saturday)?\s*(?:of|in)\s+(?:(?:(the|this|next|last)\s+)?month|([a-z]{3,9})(?:\s+(\d{4}))?)$/.exec(day);
  if (part && (part[1] === 'end' ? !part[2] : part[2]) && (!part[4] || MONTH_NAME.test(part[4]))) {
    let y = now.year; let m = now.month;
    if (part[4]) { m = MONTHS.indexOf(part[4].slice(0, 3)) + 1; y = part[5] ? Number(part[5]) : m >= now.month ? now.year : now.year + 1; } else if (part[3] === 'next') m += 1; else if (part[3] === 'last') m -= 1;
    const first = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10); const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const nth = ['first', 'second', 'third', 'fourth'].indexOf(part[1]); const wd = WEEKDAYS.indexOf(part[2] ?? '');
    const ymd = wd < 0 ? (nth < 0 ? last : addDaysYmd(first, nth)) : nth < 0 ? addDaysYmd(last, -((weekdayOfYmd(last) - wd + 7) % 7)) : addDaysYmd(first, ((wd - weekdayOfYmd(first) + 7) % 7) + 7 * nth);
    return because(again(`${ymd}${!('error' in clock) && clock.time ? ` ${clock.time}` : ''}`), `${day}: the month runs from ${first} to ${last}`);
  }

  // "February 2028", "Q4 2026", "end of Q4 2026": the first day (or the last one), with both ends named.
  const period = /^(?:(?:the\s+)?(beginning|start|middle|mid|end)(?:\s+of)?\s+)?(?:q([1-4])|([a-z]{3,9}))(?:\s+(\d{4}))?$/.exec(day);
  // Without a year only "end of January" is meant as a time ("may", "march" alone are words), and it is the next one.
  if (period && !('error' in clock) && (period[4] || period[1]) && (period[2] || MONTH_NAME.test(period[3]))) {
    const m = period[2] ? (Number(period[2]) - 1) * 3 : MONTHS.indexOf(period[3].slice(0, 3)); const y = period[4] ? Number(period[4]) : m + (period[2] ? 2 : 0) + 1 >= now.month ? now.year : now.year + 1;
    const first = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10); const last = new Date(Date.UTC(y, m + (period[2] ? 3 : 1), 0)).toISOString().slice(0, 10);
    return because(again(`${period[1] === 'end' ? last : /^mid/.test(period[1] ?? '') && !period[2] ? `${first.slice(0, 8)}15` : first}${clock.time ? ` ${clock.time}` : ''}`), `"${day}": ${first} to ${last}; its ${period[1] === 'end' ? 'last day' : /^mid/.test(period[1] ?? '') && !period[2] ? 'middle' : 'first day'} is given`);
  }

  // "1st of next month", "15th of this month".
  const inMonth = /^(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\s+of\s+(?:(the|this|next)\s+)?month$/.exec(day);
  if (inMonth && !('error' in clock)) { const f = new Date(Date.UTC(now.year, now.month - 1 + (inMonth[2] === 'next' ? 1 : 0), 1)).toISOString().slice(0, 8); return again(`${f}${pad(Number(inMonth[1]))}${clock.time ? ` ${clock.time}` : ''}`); }
  const weekend = /^(?:(?:on|at)\s+)?(?:(this|the|next)\s+)?weekend$/.exec(day);
  if (weekend && !('error' in clock)) { const sat = addDaysYmd(today, now.weekday === 0 ? -1 : 6 - now.weekday); const d = addDaysYmd(sat, weekend[1] === 'next' ? 7 : 0); return because(again(`${d}${clock.time ? ` ${clock.time}` : ''}`), `the weekend is ${d} and ${addDaysYmd(d, 1)}; its Saturday is given`); }

  // A whole week or month: its first day, with the last one named.
  const span = /^(this|next|last)\s+(week|month)$/.exec(day);
  if (span && !('error' in clock) && !clock.time) {
    const by = { this: 0, next: 1, last: -1 }[span[1] as 'this' | 'next' | 'last'];
    const from = span[2] === 'week' ? addDaysYmd(today, -((now.weekday + 6) % 7) + 7 * by) : new Date(Date.UTC(now.year, now.month - 1 + by, 1)).toISOString().slice(0, 10);
    const to = span[2] === 'week' ? addDaysYmd(from, 6) : new Date(Date.UTC(now.year, now.month + by, 0)).toISOString().slice(0, 10);
    return because(again(from), `"${day}" is ${from} to ${to}; its first day is given`);
  }
  return resolvePlainTime(expression, nowMs, timeZone);
}

/** A plain day, clock time or both. */
function resolvePlainTime(expression: string, nowMs: number, timeZone: string): ResolvedTime | { error: string } {
  if (!isValidTimeZone(timeZone)) return { error: `unknown time zone '${timeZone}'` };
  const raw = inEnglish(expression.toLowerCase().replace(/[,]/g, ' ').replace(/\s+/g, ' ').trim());
  if (!raw) return { error: 'empty expression' };
  const now = zonedParts(nowMs, timeZone);
  const today = `${pad(now.year, 4)}-${pad(now.month)}-${pad(now.day)}`;
  const nowHm = `${pad(now.hour)}:${pad(now.minute)}`;

  const clock = parseClock(raw);
  if ('error' in clock) return clock;
  let text = clock.rest;
  let time = clock.time;
  // "tomorrow morning", "friday evening": a day plus a part of the day. An explicit clock time wins.
  const dayPart = /^(.+?)\s+(?:in the\s+)?(morning|afternoon|evening|night)$/.exec(text);
  if (dayPart && dayPart[1] !== 'this') {
    text = dayPart[1];
    time = time ?? DAY_PART_TIMES[dayPart[2] as keyof typeof DAY_PART_TIMES];
  }
  let date: string | null = null;
  let basis = '';

  const finish = (): ResolvedTime => {
    const wd = WEEKDAYS[weekdayOfYmd(date!)];
    const ms = time ? zonedWallToMs(date!, time, timeZone) : null;
    return {
      date: date!, weekday: wd, time, timeZone,
      iso: ms === null ? null : `${date}T${time}:00${utcOffsetLabel(ms, timeZone)}`,
      utc: ms === null ? null : new Date(ms).toISOString(),
      utcOffset: utcOffsetLabel(ms ?? zonedWallToMs(date!, '12:00', timeZone), timeZone),
      basis,
    };
  };

  // Explicit ISO date (optionally with time already extracted).
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) {
    const ymd = iso[0];
    // Words that are not understood change what is meant ("45 days after 2026-03-03" was once answered with 2026-03-03).
    const more = text.replace(ymd, ' ').replace(/\b(?:on|the|date|today|(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?)\b/g, ' ').replace(/[\s.()]+/g, ' ').trim();
    if (more) return { error: `"${more}" beside the date ${ymd} is not understood. Say it as a date with a number, for example "${ymd} + 45 days", "${ymd} - 2 weeks" or "days between ${ymd} and 2027-01-15"` };
    if (new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) !== ymd) return { error: `${ymd} is not a real calendar date` };
    date = ymd; basis = `explicit date ${ymd}`;
    return finish();
  }

  // Named date with a year: "28 December 2026", "28th Dec 2026", "December 28, 2026" (the clock part was already taken out).
  const named = /^(?:(?:on|the)\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?|([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?)\s+(\d{4})$/.exec(text);
  if (named) {
    const dayNum = Number(named[1] ?? named[4]);
    const monthKey = (named[2] ?? named[3]).slice(0, 3);
    const monthIdx = MONTHS.indexOf(monthKey);
    if (monthIdx >= 0 && MONTH_NAME.test(named[2] ?? named[3])) {
      const ymd = `${named[5]}-${pad(monthIdx + 1)}-${pad(dayNum)}`;
      if (new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) !== ymd) return { error: `${ymd} is not a real calendar date` };
      date = ymd; basis = `explicit date ${ymd}`;
      return finish();
    }
  }

  if (text === '' || text === 'now' || text === 'right now' || text === 'today' || text === 'tonight' || text === 'this evening') {
    date = today;
    if (text === '' || text === 'now' || text === 'right now') { time = time ?? nowHm; basis = `now in ${timeZone}`; }
    else basis = `today in ${timeZone}`;
    return finish();
  }
  if (text === 'tomorrow' || text === 'day after tomorrow' || text === 'yesterday' || text === 'day before yesterday') {
    const delta = { tomorrow: 1, 'day after tomorrow': 2, yesterday: -1, 'day before yesterday': -2 }[text]!;
    date = addDaysYmd(today, delta); basis = `${text} = today (${today}) ${delta > 0 ? '+' : ''}${delta} day(s)`;
    return finish();
  }

  const rel = /^(?:in\s+)?(an?|\d+)\s+(minute|min|hour|hr|day|week|month)s?(?:\s+(?:from\s+(?:now|today)|later|ago|from\s+now))?$/.exec(text);
  if (rel) {
    const n = rel[1].startsWith('a') ? 1 : Number(rel[1]);
    const unit = rel[2];
    const back = /\bago$/.test(text);
    const sign = back ? -1 : 1;
    if (unit === 'minute' || unit === 'min' || unit === 'hour' || unit === 'hr') {
      const ms = nowMs + sign * n * (unit.startsWith('h') ? 3_600_000 : 60_000);
      const p = zonedParts(ms, timeZone);
      date = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`; time = `${pad(p.hour)}:${pad(p.minute)}`;
      basis = `${back ? '' : 'in '}${n} ${unit}(s)${back ? ' ago' : ''} from now (${nowHm} ${timeZone})`;
      return finish();
    }
    if (unit === 'month') {
      const total = now.year * 12 + (now.month - 1) + sign * n;
      const y = Math.floor(total / 12), mo = (total % 12) + 1;
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      date = `${pad(y, 4)}-${pad(mo)}-${pad(Math.min(now.day, last))}`; basis = `${n} month(s) ${back ? 'before' : 'after'} today (${today}), clamped to month length`;
      return finish();
    }
    const days = n * (unit === 'week' ? 7 : 1) * sign;
    date = addDaysYmd(today, days); basis = `today (${today}) ${days >= 0 ? '+' : ''}${days} day(s)`;
    return finish();
  }

  const wk = /^(?:(next|this|last|coming|upcoming|on)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)$/.exec(text);
  if (wk) {
    const qual = wk[1] ?? '';
    const target = WEEKDAYS.indexOf(wk[2]) >= 0 ? WEEKDAYS.indexOf(wk[2]) : WEEKDAY_SHORT[wk[2]];
    if (qual === 'last') {
      const back = ((now.weekday - target + 7) % 7) || 7;
      date = addDaysYmd(today, -back); basis = `most recent ${WEEKDAYS[target]} before today (${WEEKDAYS[now.weekday]} ${today})`;
    } else if (qual === 'next') {
      // "next Friday" = the Friday of the following calendar week (Mon-based), unless that is simply the nearest upcoming one more than a week away.
      const ahead = ((target - now.weekday + 7) % 7) || 7;
      const daysToNextMonday = ((1 - now.weekday + 7) % 7) || 7;
      const targetFromMonday = (target + 6) % 7;
      const nextWeek = daysToNextMonday + targetFromMonday;
      const useNextWeek = ahead < daysToNextMonday; // nearest occurrence is still this week -> "next" means the following week
      const delta = useNextWeek ? nextWeek : ahead;
      date = addDaysYmd(today, delta);
      basis = `"next ${WEEKDAYS[target]}" = ${WEEKDAYS[target]} of the following week from today (${WEEKDAYS[now.weekday]} ${today}) = +${delta} day(s); the nearest upcoming ${WEEKDAYS[target]} is ${addDaysYmd(today, ahead)}`;
    } else {
      const ahead = (target - now.weekday + 7) % 7;
      date = addDaysYmd(today, ahead);
      basis = ahead === 0 ? `today is ${WEEKDAYS[target]}` : `nearest upcoming ${WEEKDAYS[target]} from today (${WEEKDAYS[now.weekday]} ${today}) = +${ahead} day(s)`;
    }
    return finish();
  }

  return { error: `could not resolve "${expression}" deterministically. If you know the date, call again with it, for example "2026-12-28 14:00", "28 December 2026", "first Monday of March" or "tomorrow 14:00 + 2 hours"; ask the user only when the date itself is not clear` };
}

/** The calendar week (ISO 8601, as in Germany) of a date: weeks begin on Monday, week 1 holds the first Thursday. */
export function calendarWeek(ymd: string): number {
  const thursday = addDaysYmd(ymd, 3 - ((weekdayOfYmd(ymd) + 6) % 7));
  return 1 + Math.floor((Date.parse(`${thursday}T00:00:00Z`) - Date.parse(`${thursday.slice(0, 4)}-01-01T00:00:00Z`)) / 86_400_000 / 7);
}

/** Short deterministic calendar the model can read instead of counting days. */
export function upcomingDaysTable(nowMs: number, timeZone: string, days = 14): string {
  const p = zonedParts(nowMs, timeZone);
  const today = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const ymd = addDaysYmd(today, i);
    out.push(`${i === 0 ? 'today' : i === 1 ? 'tomorrow' : `+${i}d`}=${WEEKDAYS[weekdayOfYmd(ymd)].slice(0, 3)} ${ymd}`);
  }
  return out.join('; ');
}
