import { addDaysYmd, zonedParts, zonedWallToMs } from '../domain/timeResolution';

/**
 * Dates of mails, worked out by Core. A mail of 28 November was reported as "from this week" on 23 December (2026-12-23): the model had to turn
 * "this week" into dates and the date of a mail into an age. Now every mail in a result carries its weekday and its age, and a period the
 * person named is turned into real dates for the search.
 */
const pad = (n: number): string => String(n).padStart(2, '0');
const ymdOf = (ms: number, tz: string): string => { const p = zonedParts(ms, tz); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; };
const dayNumber = (ymd: string): number => Math.round(Date.parse(`${ymd}T00:00:00Z`) / 86_400_000);

/** "Sat, 28 Nov 2026, 25 days ago", by calendar days in the person's own time zone. */
export function mailAge(sentMs: number, nowMs: number, tz: string): string {
  const days = dayNumber(ymdOf(nowMs, tz)) - dayNumber(ymdOf(sentMs, tz));
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(sentMs));
  return `${date}, ${days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`}`;
}

export interface MailPeriod { /** First day, YYYY-MM-DD. */ from: string; /** The day after the last one; null: until now. */ before: string | null; /** The person's words. */ words: string }

const WEEKDAY = ['sunday|sonntag', 'monday|montag', 'tuesday|dienstag', 'wednesday|mittwoch', 'thursday|donnerstag', 'friday|freitag', 'saturday|samstag|sonnabend'];
const SPAN = new RegExp(String.raw`(?<![\p{L}\d])(?:(since|seit)\s+(?:last\s+|letzte[mnr]?\s+)?(yesterday|gestern|${WEEKDAY.join('|')})|(today|heute|yesterday|gestern)|(this|last|diese[nmr]?|letzte[nmr]?)\s+(week|month|woche|monat)|(?:in\s+(?:the\s+|den\s+)?)?(?:last|past|letzten?|vergangenen?)\s+(\d{1,3})\s+(?:days?|tagen?|tage))(?![\p{L}\d])`, 'giu');
const MAIL = /\b(?:e-?mails?|mails?|gmail|inbox|mailbox|messages?|newsletters?|posteingang|postfach|nachrichten?)\b/i;
/** The period says when something is to be done, not when the mail came: "which mails need a reply today". */
const TO_DO = /\b(?:reply|respond|answer|answered|pay|paid|due|deadline|need\w*|must|should|handle|send|write|draft|schedule|remind\w*|antwort\w*|beantwort\w*|bezahl\w*|zahl\w*|fällig|erledig\w*|schreib\w*|schick\w*|muss|müssen|soll\w*)\b[^.?!]*$/i;

/** The period in which the mails asked for arrived; null when none is named, more than one is, or it means something else. */
export function mailPeriod(request: string, nowMs: number, tz: string): MailPeriod | null {
  const clauses = String(request ?? '').split(/[,;.?!\n]+(?=\s|$)|\s+(?:and|und)\s+(?=(?:tell|show|then|what|is|send|write|zeig|sag|dann|was)\b)/i);
  const found: MailPeriod[] = [];
  const today = ymdOf(nowMs, tz); const p = zonedParts(nowMs, tz);
  for (const clause of clauses) {
    if (!MAIL.test(clause)) continue;
    for (const m of clause.matchAll(SPAN)) {
      if (TO_DO.test(clause.slice(0, m.index))) continue;
      const [words, since, sinceDay, day, which, unit, count] = m; const add = (from: string, before: string | null) => found.push({ from, before, words });
      if (since) {
        const w = WEEKDAY.findIndex((names) => new RegExp(`^(?:${names})$`, 'i').test(sinceDay));
        add(addDaysYmd(today, w < 0 ? -1 : -(((p.weekday - w + 7) % 7) || 7)), null);
      } else if (day) { if (/^(?:today|heute)$/i.test(day)) add(today, null); else add(addDaysYmd(today, -1), today); }
      else if (count) add(addDaysYmd(today, -Number(count)), null);
      else {
        const last = /^(?:last|letzte)/i.test(which);
        if (/^(?:week|woche)$/i.test(unit)) { const monday = addDaysYmd(today, -((p.weekday + 6) % 7)); if (last) add(addDaysYmd(monday, -7), monday); else add(monday, null); }
        else { const first = `${p.year}-${pad(p.month)}-01`; if (last) add(new Date(Date.UTC(p.year, p.month - 2, 1)).toISOString().slice(0, 10), first); else add(first, null); }
      }
    }
  }
  return found.length === 1 ? found[0] : null;
}

const DATE_OPERATOR = /(?<!\S)-?(?:after|before|newer|older|newer_than|older_than):\S+/gi;
export const hasDateOperator = (query: string): boolean => new RegExp(DATE_OPERATOR.source, 'i').test(query);
const startMs = (ymd: string, tz: string): number => zonedWallToMs(ymd, '00:00', tz);

/** The search with Core's dates in place of the model's own. Seconds, because Gmail reads a plain date in its own time zone. */
export function withPeriod(query: string, period: MailPeriod, tz: string): string {
  return [query.replace(DATE_OPERATOR, ' ').replace(/\s+/g, ' ').trim(), `after:${Math.floor(startMs(period.from, tz) / 1000) - 1}`, ...(period.before ? [`before:${Math.floor(startMs(period.before, tz) / 1000)}`] : [])].filter(Boolean).join(' ');
}

const said = (ymd: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${ymd}T12:00:00Z`));
export const periodInWords = (period: MailPeriod): string => `"${period.words}" is ${said(period.from)} to ${period.before ? said(addDaysYmd(period.before, -1)) : 'now'}`;

/** Every message of a search or thread result with `received` (weekday, date, age) and, for a named period, whether it lies in it. */
export function withMailAges(output: string, nowMs: number, tz: string, period: MailPeriod | null): string {
  let data: Record<string, unknown>;
  try { data = JSON.parse(output) as Record<string, unknown>; } catch { return output; }
  if (!data || typeof data !== 'object') return output;
  let changed = false;
  for (const list of [data.results, data.messages]) if (Array.isArray(list)) for (const m of list as Array<Record<string, unknown>>) {
    if (!m || typeof m !== 'object') continue;
    // A date without a time is that day, wherever the PC stands.
    const raw = String(m.receivedAt ?? m.date ?? ''); const plain = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const ms = plain ? zonedWallToMs(raw, '12:00', tz) : Date.parse(raw);
    if (!Number.isFinite(ms)) continue;
    m.received = mailAge(ms, nowMs, tz); changed = true;
    if (period) m.inAskedPeriod = ms >= startMs(period.from, tz) && (!period.before || ms < startMs(period.before, tz));
  }
  if (!changed) return output;
  return JSON.stringify(period ? { askedPeriod: `${periodInWords(period)} (worked out by Pandesh; only messages with inAskedPeriod true are from it)`, ...data } : data);
}
