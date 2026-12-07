import { describe, it, expect } from 'vitest';
import { resolveTimeExpression, localWallTimeToIso } from '../domain/timeResolution';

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
  it('rejects ambiguity and impossible dates', () => {
    expect(resolveTimeExpression('whenever', MON, LA)).toHaveProperty('error');
    expect(() => localWallTimeToIso('2026-02-30', '09:00', LA)).toThrow();
    expect(() => localWallTimeToIso('2026-10-20', '25:00', LA)).toThrow();
  });
});
