import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { configureWhereabouts, learnFromCalendar, phoneIsIn, whereNow, zoneOfEntries, type PlacedEvent } from '../runtime/whereabouts';
import { summarizeCalendar } from '../domain/briefingTriage';

// Made up: the PC stands in Paris, the person is in Athens, one hour ahead.
const HOME = 'Europe/Paris'; const NOW = Date.parse('2027-03-10T05:00:00Z');
const entry = (from: string, zone: string, over: Partial<PlacedEvent> = {}): PlacedEvent => ({ start: { dateTime: from, timeZone: zone }, end: { dateTime: from }, location: 'Museum, Athens', organizer: { self: true }, ...over });
const TRIP = [entry('2027-03-10T11:00:00+01:00', 'Europe/Athens'), entry('2027-03-10T12:45:00+01:00', 'Europe/Athens'), entry('2027-03-12T10:00:00+01:00', 'Europe/Athens')];

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'where-')); configureWhereabouts(dir); });
afterEach(() => { configureWhereabouts(null); fs.rmSync(dir, { recursive: true, force: true }); });

describe('where the person is', () => {
  it('is told by their own entries with a place', () => {
    expect(zoneOfEntries(TRIP, NOW, HOME)).toEqual({ zone: 'Europe/Athens', until: '2027-03-12T12:00:00.000Z' });
    learnFromCalendar(TRIP, NOW, HOME);
    expect(whereNow(NOW, HOME)).toEqual({ zone: 'Europe/Athens', away: true, from: 'calendar' });
    expect(whereNow(Date.parse('2027-03-12T13:00:00Z'), HOME)).toMatchObject({ zone: HOME, away: false }); // the trip is over
  });

  it('is not told by calls with people elsewhere, by one entry, by UTC, or by next week', () => {
    const ny = 'America/New_York';
    expect(zoneOfEntries([entry('2027-03-10T15:00:00Z', ny, { organizer: { self: false } }), entry('2027-03-10T17:00:00Z', ny, { organizer: {} })], NOW, HOME)).toBeNull();
    expect(zoneOfEntries([entry('2027-03-10T15:00:00Z', ny, { location: 'Microsoft Teams' }), entry('2027-03-10T17:00:00Z', ny, { location: 'https://meet.example' })], NOW, HOME)).toBeNull();
    expect(zoneOfEntries([TRIP[0]], NOW, HOME)).toBeNull();
    expect(zoneOfEntries([entry('2027-03-10T11:00:00Z', 'UTC'), entry('2027-03-10T12:00:00Z', 'UTC')], NOW, HOME)).toBeNull();
    expect(zoneOfEntries(TRIP, Date.parse('2027-03-02T05:00:00Z'), HOME)).toBeNull();
    expect(zoneOfEntries([...TRIP, entry('2027-03-10T09:00:00Z', HOME), entry('2027-03-10T10:00:00Z', HOME)], NOW, HOME)).toBeNull(); // as much at home as away
  });

  it('is told best by the phone, for a day and a half', () => {
    learnFromCalendar(TRIP, NOW, HOME); phoneIsIn('Atlantic/Azores', NOW);
    expect(whereNow(NOW, HOME)).toMatchObject({ zone: 'Atlantic/Azores', from: 'phone' });
    expect(whereNow(NOW + 40 * 3_600_000, HOME)).toMatchObject({ zone: 'Europe/Athens', from: 'calendar' });
    phoneIsIn(HOME, NOW + 3_600_000); expect(whereNow(NOW + 3_600_000, HOME)).toMatchObject({ zone: HOME, away: false }); // back home
  });

  it('takes no nonsense, and writes only when something changed', () => {
    for (const bad of ['Mars/Base', '', 5, null, 'x'.repeat(99)]) phoneIsIn(bad, NOW);
    expect(fs.existsSync(path.join(dir, 'whereabouts.json'))).toBe(false);
    phoneIsIn('Europe/Athens', NOW); const f = path.join(dir, 'whereabouts.json'); const first = fs.readFileSync(f, 'utf8');
    for (let i = 1; i < 300; i++) { phoneIsIn('Europe/Athens', NOW + i * 1000); learnFromCalendar([], NOW, HOME); }
    expect(fs.readFileSync(f, 'utf8')).toBe(first);
  });

  it('is the PC when nothing is known', () => { expect(whereNow(NOW, HOME)).toEqual({ zone: HOME, away: false, from: 'pc' }); });

  it('ignores an entry with a broken end time instead of failing the whole calendar read', () => {
    const broken = entry('2027-03-10T11:00:00+01:00', 'Europe/Athens', { end: { dateTime: 'not-a-date' } });
    expect(zoneOfEntries([...TRIP, broken], NOW, HOME)).toEqual({ zone: 'Europe/Athens', until: '2027-03-12T12:00:00.000Z' });
    expect(() => learnFromCalendar([...TRIP, broken], NOW, HOME)).not.toThrow();
    expect(whereNow(NOW, HOME)).toMatchObject({ zone: 'Europe/Athens', from: 'calendar' });
  });
});

describe('the day as it is there', () => {
  const event = (title: string, start: string, end: string) => ({ id: title, title, start, end, allDay: false });
  it('names the local time, and a ticket beside its own note is no overlap', () => {
    const read = { ok: true as const, data: { timeZone: 'Europe/Athens', events: [
      event('City museum (booked)', '2027-03-10T11:00:00+01:00', '2027-03-10T12:30:00+01:00'),
      event('Old town walk (booked)', '2027-03-10T19:00:00+01:00', '2027-03-10T21:15:00+01:00'),
      event('Aquarium: tickets + directions', '2027-03-10T19:30:00+01:00', '2027-03-10T21:00:00+01:00'),
      event('VISIT TO THE AQUARIUM', '2027-03-10T19:30:00+01:00', '2027-03-10T20:30:00+01:00'),
    ] } };
    const day = summarizeCalendar(read as never, NOW, HOME, { maxResults: 50 });
    expect(day.today.map((e) => e.label)).toEqual(['12:00–13:30', '20:00–22:15', '20:30–22:00', '20:30–21:30']);
    expect(day.conflicts.map(([a, b]) => `${a.title[0]}${b.title[0]}`)).toEqual(['OA', 'OV']);
  });
});

describe('the calendar tool on a trip', () => {
  it('answers in the zone of the place, from the first read on', async () => {
    const { createGwsCalendarExecutor } = await import('../runtime/connectors/gwsCalendarAdapter');
    const crypto = await import('node:crypto');
    const bin = path.join(dir, 'gws.exe'); fs.writeFileSync(bin, 'x');
    const items = TRIP.slice(0, 2).map((e, i) => ({ id: `e${i}`, status: 'confirmed', summary: `Stop ${i}`, ...e }));
    const run = createGwsCalendarExecutor({
      getAccessToken: () => 't', getAccountEmail: () => 'a@example.com', hasCalendarScope: () => true, configDir: dir, binaryPath: bin, now: () => NOW,
      expectedSha256: crypto.createHash('sha256').update('x').digest('hex'), runGwsFn: async () => ({ exitCode: 0, stdout: JSON.stringify({ items }), stderr: '', timedOut: false, aborted: false }),
    } as never);
    const r = await run('calendar_list_events', { from: '2027-03-10', to: '2027-03-11' }, {} as never);
    const out = JSON.parse(r.output) as { timeZone: string; events: Array<{ when: string }> };
    expect(out.timeZone).toBe('Europe/Athens');
    expect(out.events[0].when).toContain('12:00');
    const asked = JSON.parse((await run('calendar_list_events', { from: '2027-03-10', to: '2027-03-11', timeZone: 'Europe/Paris' }, {} as never)).output);
    expect(asked.events[0].when).toContain('11:00'); // asked for by name
  });
});
