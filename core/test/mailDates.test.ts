import { describe, expect, it } from 'vitest';
import { mailAge, mailPeriod, periodInWords, withMailAges, withPeriod } from '../runtime/mailDates';

const TZ = 'Europe/Berlin';
const NOW = Date.parse('2026-12-23T01:00:00Z'); // a Wednesday, 02:00 in Berlin
const range = (ask: string) => { const p = mailPeriod(ask, NOW, TZ); return p && [p.from, p.before]; };

describe('Core works out the dates of mails', () => {
  it('the age counts calendar days where the person is', () => {
    expect(mailAge(Date.parse('2026-11-28T09:00:00Z'), NOW, TZ)).toBe('Sat, 28 Nov 2026, 25 days ago');
    expect(mailAge(Date.parse('2026-12-22T23:30:00Z'), NOW, TZ)).toMatch(/23 Dec 2026, today$/); // already Wednesday in Berlin
    expect(mailAge(Date.parse('2026-12-22T22:30:00Z'), NOW, TZ)).toMatch(/yesterday$/);
  });
  it('a period in the request becomes real dates, in English and German', () => {
    expect(range('Any mails from the bank this week?')).toEqual(['2026-12-21', null]);
    expect(range('What came into my inbox yesterday?')).toEqual(['2026-12-22', '2026-12-23']);
    expect(range('Show me the emails since Friday')).toEqual(['2026-12-18', null]);
    expect(range('Mails since Wednesday')).toEqual(['2026-12-16', null]);
    expect(range('Emails of the last 10 days')).toEqual(['2026-12-13', null]);
    expect(range('Newsletters from last month')).toEqual(['2026-11-01', '2026-12-01']);
    expect(range('Welche Mails kamen heute?')).toEqual(['2026-12-23', null]);
    expect(range('Zeig mir die E-Mails von letzter Woche')).toEqual(['2026-12-14', '2026-12-21']);
    expect(range('Nachrichten seit Montag im Posteingang')).toEqual(['2026-12-21', null]);
    expect(range('Mails aus diesem Monat')).toEqual(['2026-12-01', null]);
  });
  it('a day on which something is to be done is not the day the mail came', () => {
    for (const ask of ['Which mails must I answer today?', 'Welche Mails muss ich heute beantworten?', 'What is on today, and is there anything urgent in my mail?', 'Write an email that we meet this week', 'What did I do this week?', 'Compare the mails of this week with last week']) expect(mailPeriod(ask, NOW, TZ), ask).toBeNull();
  });
  it('the search gets these dates in place of the model\'s', () => {
    const p = mailPeriod('Mails from the bank yesterday', NOW, TZ)!;
    expect(withPeriod('from:bank newer_than:7d after:2026/12/16', p, TZ)).toBe(`from:bank after:${Date.parse('2026-12-21T23:00:00Z') / 1000 - 1} before:${Date.parse('2026-12-22T23:00:00Z') / 1000}`);
    expect(periodInWords(p)).toBe('"yesterday" is Tue, 22 Dec 2026 to Tue, 22 Dec 2026');
  });
  it('each result says when it came and whether it is from the period', () => {
    const p = mailPeriod('Mails from the bank this week', NOW, TZ);
    const out = JSON.parse(withMailAges(JSON.stringify({ results: [{ id: 'a', date: '2026-11-28' }, { id: 'b', receivedAt: '2026-12-22T08:00:00Z' }, { id: 'c', date: '?' }] }), NOW, TZ, p));
    expect(out.results.map((r: any) => [r.received, r.inAskedPeriod])).toEqual([['Sat, 28 Nov 2026, 25 days ago', false], ['Tue, 22 Dec 2026, yesterday', true], [undefined, undefined]]);
    expect(out.askedPeriod).toMatch(/Mon, 21 Dec 2026 to now/);
    expect(withMailAges('cut off {', NOW, TZ, p)).toBe('cut off {');
  });
});
