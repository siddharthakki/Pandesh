/**
 * The time zone of the place where the person is, not of the PC: on a trip the briefing named every appointment in the time of the PC.
 * Two sources say where they are:
 *  - the phone page sends its own zone with every message (a phone follows the network it is in);
 *  - the calendar: entries the person made themselves, with a real place and another zone than the PC's.
 * What is known is kept in one small file, so that Core and the desktop host agree, and it ends by itself.
 * Schedules ("every morning at 8") stay in the zone they were made in.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { hostTimeZone, isValidTimeZone } from '../domain/timeResolution';

interface Known { phone?: { zone: string; at: string }; calendar?: { zone: string; at: string; until: string } }
const PHONE_COUNTS_MS = 36 * 3_600_000;
const CALENDAR_COUNTS_MS = 72 * 3_600_000;
const DAY = 86_400_000;

let file: string | null = null;
export function configureWhereabouts(dataDir: string | null): void { file = dataDir ? path.join(dataDir, 'whereabouts.json') : null; }

function load(): Known {
  if (!file) return {};
  try { const k = JSON.parse(fs.readFileSync(file, 'utf8')) as Known; return k && typeof k === 'object' ? k : {}; } catch { return {}; }
}
function save(next: Known): void {
  if (!file) return;
  try { const part = `${file}.${process.pid}.part`; fs.writeFileSync(part, JSON.stringify(next)); fs.renameSync(part, file); } catch { /* the PC's zone is used then */ }
}

/** The phone's own zone. Written only when it changed or is an hour old, so that a chat does not write with every message. */
export function phoneIsIn(zone: unknown, nowMs = Date.now()): void {
  if (typeof zone !== 'string' || zone.length > 60 || !isValidTimeZone(zone)) return;
  const known = load();
  if (known.phone?.zone === zone && nowMs - Date.parse(known.phone.at) < 3_600_000) return;
  save({ ...known, phone: { zone, at: new Date(nowMs).toISOString() } });
}

/** One calendar entry as Google returns it; only what is needed here. */
export interface PlacedEvent { start?: { dateTime?: string; timeZone?: string }; end?: { dateTime?: string }; location?: string; organizer?: { self?: boolean } }
const ONLINE = /https?:|\b(?:zoom|teams|google meet|webex|skype|online|video ?call|telefon|phone)\b/i;

/** The zone the person's own entries of these days are in, when it is not the PC's: two or more, and more than those at home. */
export function zoneOfEntries(events: readonly PlacedEvent[], nowMs: number, home: string): { zone: string; until: string } | null {
  const placed = events.flatMap((e) => {
    const from = Date.parse(e.start?.dateTime ?? ''); const to = Date.parse(e.end?.dateTime ?? e.start?.dateTime ?? '');
    const zone = e.start?.timeZone;
    if (!Number.isFinite(from) || !zone || zone === 'UTC' || !isValidTimeZone(zone) || e.organizer?.self !== true || !e.location?.trim() || ONLINE.test(e.location)) return [];
    return [{ zone, from, to }];
  });
  const near = placed.filter((e) => e.to > nowMs - DAY / 2 && e.from < nowMs + DAY);
  const count = new Map<string, number>();
  for (const e of near) count.set(e.zone, (count.get(e.zone) ?? 0) + 1);
  const best = [...count].filter(([zone]) => zone !== home).sort((a, b) => b[1] - a[1])[0];
  if (!best || best[1] < 2 || best[1] <= (count.get(home) ?? 0)) return null;
  const last = Math.max(...placed.filter((e) => e.zone === best[0] && Number.isFinite(e.to) && e.from < nowMs + 14 * DAY).map((e) => e.to));
  return { zone: best[0], until: new Date(last + 3 * 3_600_000).toISOString() };
}

/** Learns from a calendar read. A read that shows nothing changes nothing: what is known ends by itself. */
export function learnFromCalendar(events: readonly PlacedEvent[], nowMs = Date.now(), home = hostTimeZone()): void {
  const found = zoneOfEntries(events, nowMs, home); if (!found) return;
  const known = load();
  if (known.calendar?.zone === found.zone && known.calendar.until === found.until && nowMs - Date.parse(known.calendar.at) < 3_600_000) return;
  save({ ...known, calendar: { ...found, at: new Date(nowMs).toISOString() } });
}

/** The zone to tell the person times in, and how it is known. */
export function whereNow(nowMs = Date.now(), home = hostTimeZone()): { zone: string; away: boolean; from: 'phone' | 'calendar' | 'pc' } {
  const { phone, calendar } = load();
  if (phone && isValidTimeZone(phone.zone) && nowMs - Date.parse(phone.at) < PHONE_COUNTS_MS) return { zone: phone.zone, away: phone.zone !== home, from: 'phone' };
  if (calendar && isValidTimeZone(calendar.zone) && Date.parse(calendar.until) > nowMs && nowMs - Date.parse(calendar.at) < CALENDAR_COUNTS_MS) return { zone: calendar.zone, away: calendar.zone !== home, from: 'calendar' };
  return { zone: home, away: false, from: 'pc' };
}
export const zoneNow = (nowMs = Date.now()): string => whereNow(nowMs).zone;
