import { describe, it, expect } from 'vitest';
import { calendarWeek, resolveTimeExpression, localWallTimeToIso } from '../domain/timeResolution';

const LA = 'America/Los_Angeles';
// Mon 2026-10-19 10:00 PDT
const MON = Date.parse('2026-10-19T17:00:00Z');
const ok = (e: string, now = MON, tz = LA) => { const r = resolveTimeExpression(e, now, tz); if ('error' in r) throw new Error(r.error); return r; };

describe('resolveTimeExpression', () => {
  it('resolves relative days against the zone, not UTC', () => {
    expect(ok('tomorrow').date).toBe('2026-10-20');
    expect(ok('in 8 days').date).toBe('2026-10-27');
    expect(ok('8 days from today').weekday).toBe('tuesday');
    // 23:30 PDT Sunday is already Monday in UTC: "today" must stay Sunday.
    expect(ok('today', Date.parse('2026-10-26T06:30:00Z')).date).toBe('2026-10-25');
  });
  it('counts from a named day, and never answers with that day itself (arena, 2026-12-23)', () => {
    const days: Array<[string, string]> = [
      ['45 days after 2026-03-03', '2026-04-17'], ['2026-03-03 plus 45 days', '2026-04-17'], ['45 days after 03.03.2026', '2026-04-17'], ['2 weeks before Christmas', '2026-12-11'],
      ['3 days from friday', '2026-10-26'], ['a week from tomorrow', '2026-10-27'], ['2026-01-31 + 1 month', '2026-02-28'], ['3 months before 2026-02-15', '2025-11-15'], ['1 year after 2028-02-29', '2029-02-28'],
      ['2 weeks from now', '2026-11-02'], ['10 days after 28 December 2026', '2027-01-07'], ['Tuesday 2026-03-03', '2026-03-03'],
    ];
    for (const [e, date] of days) expect(ok(e).date, e).toBe(date);
    expect(ok('90 minutes after 2026-10-20 14:00').time).toBe('15:30');
    expect(ok('days between 2026-03-03 and 2026-04-17')).toMatchObject({ date: '2026-04-17', basis: expect.stringMatching(/^45 day\(s\) from 2026-03-03 to 2026-04-17/) });
    expect(ok('how many days until Christmas').basis).toMatch(/^67 day\(s\)/);
    for (const e of ['the third workday following 2026-03-03', '2026-03-03 to 2026-03-09']) expect(resolveTimeExpression(e, MON, LA), e).toHaveProperty('error');
    expect(resolveTimeExpression('45 working days after 2026-03-03', MON, LA)).toMatchObject({ date: '2026-05-05' }); // workingDays.ts, holidays of another country not known
  });
  it('a weekday counted from a day (sixty letters, 29 Dec 2026)', () => {
    const days: Array<[string, string]> = [['the first Friday after 2026-11-24', '2026-11-27'], ['Friday after 2026-11-27', '2026-12-04'], ['the Friday after next from 2026-11-17', '2026-11-27'], ['Friday after next', '2026-10-30'], ['Monday before Christmas', '2026-12-21'],
      ['second Monday before 2026-11-24', '2026-11-16'], ['Friday before 2026-11-27', '2026-11-20'], ['third Tuesday after 1 November 2026', '2026-11-17'], ['two Fridays after 2026-11-02', '2026-11-13'], ['2 Mondays before 2026-11-24', '2026-11-16']];
    for (const [e, date] of days) expect(ok(e).date, e).toBe(date);
    for (const e of ['Friday after next week', 'Friday after lunch', 'Friday after 2026-02-30']) expect(resolveTimeExpression(e, MON, LA), e).toHaveProperty('error');
  });
  it('calendar weeks as in Germany', () => {
    for (const [d, w] of [['2026-03-03', 10], ['2026-03-24', 13], ['2026-01-01', 1], ['2027-01-01', 53], ['2027-01-04', 1], ['2024-12-30', 1], ['2026-12-31', 53]] as const) expect(calendarWeek(d), d).toBe(w);
  });
  it('next/this weekday and clock times', () => {
    expect(ok('friday').date).toBe('2026-10-23');
    expect(ok('next friday').date).toBe('2026-10-30');
    expect(ok('next monday').date).toBe('2026-10-26');
    const r = ok('tomorrow at 3pm');
    expect(r.iso).toBe('2026-10-20T15:00:00-07:00');
    expect(r.utc).toBe('2026-10-20T22:00:00.000Z');
  });
  it('named dates with a year, in either order, with or without "at" and a comma (live acceptance 2026-12-07)', () => {
    const BER = 'Europe/Berlin';
    for (const e of ['28 December 2026 at 12:00', '28 December 2026, 12:00', 'December 28, 2026 at 12:00', 'December 28, 2026, 12:00', '28th Dec 2026 at 12:00', 'on 28 december 2026 12:00']) {
      const r = ok(e, MON, BER);
      expect(r.iso, e).toBe('2026-12-28T12:00:00+01:00');
      expect(r.weekday, e).toBe('monday');
    }
    expect(ok('28 December 2026', MON, BER)).toMatchObject({ date: '2026-12-28', time: null, iso: null });
    expect(ok('4 July 2026 at 3pm', MON, LA).iso).toBe('2026-07-04T15:00:00-07:00');
    expect(resolveTimeExpression('31 February 2026 at 12:00', MON, BER)).toHaveProperty('error');
    expect(resolveTimeExpression('28 Smarch 2026 at 12:00', MON, BER)).toHaveProperty('error');
  });
  it('a day plus a part of the day gets a default time; an explicit time wins', () => {
    expect(ok('tomorrow morning').iso).toBe('2026-10-20T09:00:00-07:00');
    expect(ok('friday evening').iso).toBe('2026-10-23T18:00:00-07:00');
    expect(ok('tomorrow in the afternoon').time).toBe('14:00');
    expect(ok('tomorrow morning at 7am').time).toBe('07:00');
  });
  it('uses the offset in force on the target day across DST end (2026-11-01)', () => {
    const r = ok('next sunday at 9:00', Date.parse('2026-10-28T17:00:00Z'));
    expect(r.date).toBe('2026-11-08');
    expect(ok('in 6 days 9am', Date.parse('2026-10-28T17:00:00Z')).iso).toBe('2026-11-03T09:00:00-08:00');
    expect(localWallTimeToIso('2026-11-02', '09:00', LA)).toBe('2026-11-02T17:00:00.000Z');
    expect(localWallTimeToIso('2026-10-30', '09:00', LA)).toBe('2026-10-30T16:00:00.000Z');
  });
  // Each of these shapes failed in production until 2026-12-22 (the words are the model's, the dates are not).
  it.each([
    ['5.45 today', '2026-12-22T05:45:00+01:00'], ['2026-12-28T12:00:00', '2026-12-28T12:00:00+01:00'], ['2026-12-28T12:00:00Z', '2026-12-28T13:00:00+01:00'],
    ['18:00 UTC', '2026-12-22T19:00:00+01:00'], ['today at 18:00 UTC', '2026-12-22T19:00:00+01:00'], ['9:00 today in Tokyo', '2026-12-23T01:00:00+01:00'], ['9:00 today in America/New_York', '2026-12-22T15:00:00+01:00'],
    ['14:00 - 35 minutes', '2026-12-22T13:25:00+01:00'], ['now + 2 minutes', '2026-12-22T18:02:00+01:00'], ['tomorrow 14:00 + 2 hours', '2026-12-23T16:00:00+01:00'], ['23:30 + 45 minutes', '2026-12-23T00:15:00+01:00'],
    ['next January 4th', '2027-01-04'], ['24 December at 10:00', '2026-12-24T10:00:00+01:00'], ['3 March', '2027-03-03'], ["New Year's Day 2027", '2027-01-01'], ['28.12.2026 at 10:15', '2026-12-28T10:15:00+01:00'],
    ['first monday of the month', '2026-12-07'], ['last friday of next month', '2027-01-29'], ['last day of February 2028', '2028-02-29'], ['end of the month', '2026-12-31'], ['third Thursday of March 2027 at 15:00', '2027-03-18T15:00:00+01:00'],
    ['next week', '2026-12-28'], ['this week', '2026-12-21'], ['next month', '2027-01-01'], ['tomorrow + 3 days', '2026-12-26'],
  ])('%s', (expression, want) => {
    const r = ok(expression, Date.parse('2026-12-22T17:00:00Z'), 'Europe/Berlin');
    expect(r.iso ?? r.date).toBe(want);
    expect(r.timeZone).toBe('Europe/Berlin');
  });
  it('counts across the DST change, says how a week was read, and still refuses what is not clear', () => {
    expect(ok('28 March 2027 01:30 + 1 hour', MON, 'Europe/Berlin').iso).toBe('2027-03-28T03:30:00+02:00');
    expect(ok('next week').basis).toContain('2026-10-26 to 2026-11-01');
    for (const e of ['5.45', '12.10', '31 February', 'today - 35 minutes', '9:00 in nowhere', 'end of friday', '2026-13-01T10:00:00Z']) expect(resolveTimeExpression(e, MON, LA), e).toHaveProperty('error');
  });
  it('rejects ambiguity and impossible dates', () => {
    expect(resolveTimeExpression('whenever', MON, LA)).toHaveProperty('error');
    expect(() => localWallTimeToIso('2026-02-30', '09:00', LA)).toThrow();
    expect(() => localWallTimeToIso('2026-10-20', '25:00', LA)).toThrow();
  });
});

describe('German words for days and times (27 December 2026)', () => {
  const NOW = Date.parse('2026-12-27T12:00:00Z'); const at = (e: string) => { const r = resolveTimeExpression(e, NOW, 'Europe/Berlin'); return 'error' in r ? r.error : `${r.date}${r.time ? ` ${r.time}` : ''} ${r.weekday}`; };
  it.each([
    ['Donnerstag 31.12.2026', '2026-12-31 thursday'], ['Donnerstag, 14.01.2027', '2027-01-14 thursday'], ['am 14.01.2027', '2027-01-14 thursday'], ['morgen', '2026-12-28 monday'],
    ['morgen um 9:30 Uhr', '2026-12-28 09:30 monday'], ['heute + 3 Wochen', '2027-01-17 sunday'], ['nächsten Freitag', at('next friday')], ['9:00 am 28 December 2026', at('28 December 2026 9:00')],
  ])('%s', (e, wanted) => expect(at(e)).toBe(wanted));
});

describe('working days (27 December 2026)', () => {
  const NOW = Date.parse('2026-12-27T12:00:00Z'); const at = (e: string, zone = 'Europe/Berlin') => { const r = resolveTimeExpression(e, NOW, zone); return 'error' in r ? r.error : `${r.date}${r.time ? ` ${r.time}` : ''}`; };
  const how = (e: string, zone = 'Europe/Berlin') => { const r = resolveTimeExpression(e, NOW, zone); return 'error' in r ? r.error : r.basis; };
  it.each([
    ['first working day of January 2027', '2027-01-04'], ['first working day in January at 9:00', '2027-01-04 09:00'], ['third Werktag of January 2027', '2027-01-05'], ['dritter Werktag im Januar 2027', '2027-01-05'], ['3. Werktag Januar 2027', '2027-01-05'],
    ['third working day of January 2027', '2027-01-06'], ['last working day of December', '2026-12-31'], ['letzter Arbeitstag im März 2027', '2027-03-31'], ['first working day of next month', '2027-01-04'], ['first working day of May 2027', '2027-05-03'],
    ['10 working days after 2027-01-04', '2027-01-18'], ['2 working days before 2027-01-04', '2026-12-30'], ['next working day', '2026-12-28'], ['in 5 working days', '2027-01-04'], ['3 working days after 2027-03-25', '2027-04-01'], ['first working day of April 2027', '2027-04-01'],
  ])('%s', (e, wanted) => expect(at(e)).toBe(wanted));
  it('says what Saturday does to it, and which holiday holds in some states only', () => {
    expect(how('third working day of January 2027')).toMatch(/EARLIER: Tuesday 2027-01-05[\s\S]*Epiphany/); expect(how('dritter Werktag im Januar 2027')).toMatch(/Monday to Friday only it would be Wednesday 2027-01-06[\s\S]*unless the last day itself/);
    expect(how('third working day of January 2027', 'America/Toronto')).toMatch(/holidays are NOT considered/); expect(at('third working day of January 2027', 'America/Toronto')).toBe('2027-01-05'); expect(at('working day')).toMatch(/write it as/);
  });
});

describe('words for days that a model really used (day 10, 27 Dec 2026)', () => {
  const at = (e: string) => { const r = resolveTimeExpression(e, Date.parse('2026-12-27T18:00:00Z'), 'Europe/Berlin'); return 'error' in r ? 'error' : `${r.date}${r.time ? ` ${r.time}` : ''}`; };
  it.each([
    ['Saturday 23 January', '2027-01-23'], ['Samstag, den 23. Januar um 10 Uhr', '2027-01-23 10:00'], ['January 23 Saturday', '2027-01-23'], ['next first Monday', '2027-01-04'], ['first Monday of every month', '2027-01-04'], ['next second Monday', '2027-01-11'],
    ['Easter', '2027-03-28'], ['Ostern 2027', '2027-03-28'], ['days until Easter', '2027-03-28'], ['Karfreitag', '2027-03-26'], ['Pfingsten 2028', '2028-06-04'], ['Weihnachten', '2027-12-25'],
    ['end of January', '2027-01-31'], ['Mitte März', '2027-03-15'], ['mid January', '2027-01-15'], ['in two weeks', '2027-01-10'], ['in zwei Wochen', '2027-01-10'], ['1st of next month', '2027-01-01'], ['next weekend', '2027-01-02'],
  ])('%s', (e, d) => { expect(at(e)).toBe(d); });
  it('months and years say what they mean for a contract', () => {
    const basis = (e: string) => { const r = resolveTimeExpression(e, Date.parse('2026-12-27T18:00:00Z'), 'Europe/Berlin'); return 'error' in r ? r.error : `${r.date} ${r.basis}`; };
    expect(basis('2025-03-15 plus 24 months')).toMatch(/^2027-03-15 .*ends the day BEFORE this date/); expect(basis('2027-03-15 minus 1 month')).toMatch(/^2027-02-15 .*LAST day.*began on the 15\. .*one day earlier/); expect(basis('2027-03-15 + 10 days')).not.toMatch(/contract/);
  });
  it('a weekday that is not the one of the date is said, not dropped', () => { const r = resolveTimeExpression('Sunday 23 January', Date.parse('2026-12-27T18:00:00Z'), 'Europe/Berlin'); expect('error' in r && r.error).toMatch(/2027-01-23 is a saturday, not a sunday/); });
  it.each(['may', 'null', '31 February', 'some day in January'])('%s stays not understood', (e) => { expect(at(e)).toBe('error'); });
});
