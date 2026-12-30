/** Contracts of days 10 and 12 (27 Dec 2026): the end a year off, the last day for a notice one day late. */
import { describe, expect, it } from 'vitest';
import { asksAboutTheEnd, contractDates, contractDatesNote } from '../domain/contractDates';

const TODAY = '2026-12-27'; const of = (t: string, today = TODAY) => { const c = contractDates(t, today); return c && [c.end, c.noticeBy, c.rounds]; };
describe('the end of a contract and the last day for a notice', () => {
  it.each([
    ['BodyWorks membership\nBegins on 1 October 2025, runs for 18 months. It is extended by 12 months if nobody gives notice two months before it ends.', ['2027-03-31', '2027-01-31', 0]],
    ['Mobile contract FlexTel 12 GB\nStart: 15 March 2025. Minimum term: 24 months. After that it goes on month by month.\nNotice: one month before the end of the minimum term, in text form.\nPrice: 24.99 euro a month, from month 25: 34.99 euro.', ['2027-03-14', '2027-02-14', 0]],
    ['Hausratversicherung Nordstern\nBeginn: 10. Juni 2024. Laufzeit: 3 Jahre, danach verlängert sie sich um ein Jahr.\nKündigungsfrist: drei Monate zum Ende der Laufzeit, schriftlich.', ['2027-06-09', '2027-03-09', 0]],
    ['Vertragsbeginn 01.02.2026\nMindestlaufzeit 12 Monate\nKündigungsfrist 4 Wochen', ['2027-01-31', '2027-01-03', 0]],
    ['Effective March 31, 2026. This is a 6 month contract. 30 days notice.', ['2026-09-29', '2026-08-30', 0]],
  ])('%s', (text, dates) => { expect(of(text)).toEqual(dates); });
  it('goes on by itself: the round that runs now', () => {
    expect(of('Starts 1 March 2024, term 12 months, renewed for 12 months each time. Notice 3 months before the end.')).toEqual(['2028-02-29', '2027-11-29', 3]); // the notice day for February 2027 was 28 November 2026
    expect(contractDatesNote('Starts 1 March 2024, term 12 months, renewed for 12 months each time. Notice 3 months before the end.', TODAY)).toMatch(/now runs until Tuesday 29 February 2028\. A notice has to have arrived by Monday 29 November 2027/);
  });
  it('says it in words, with the weekday, and names a day that is past', () => {
    expect(contractDatesNote('Begins on 1 October 2025, runs for 18 months. It is extended by 12 months if nobody gives notice two months before it ends.', TODAY)).toMatch(/ends on Wednesday 31 March 2027\. A notice has to have arrived by Sunday 31 January 2027 \(a weekend.*Without a notice it goes on until Friday 31 March 2028/);
    expect(contractDatesNote('Start: 1 January 2026. Term: 12 months. Notice: one month before the end.', TODAY)).toMatch(/last day for a notice WAS Monday 30 November 2026/);
  });
  it('works out a notice written as a word the list missed: five months, sieben Tage', () => {
    expect(of('Starts on 1 October 2025, runs for 18 months. Notice: five months before the end.')).toEqual(['2027-03-31', '2026-10-31', 0]);
    expect(of('Beginn: 10. Juni 2024. Laufzeit: 3 Jahre. Kündigungsfrist: sieben Tage vor Ablauf.')).toEqual(['2027-06-09', '2027-06-02', 0]);
  });
  it('two contracts, no term, or no date: nothing is said', () => {
    for (const t of ['Start: 1 March 2025, term 12 months.\nStart: 1 May 2025, term 24 months.', 'Starts on 1 March 2025.', 'The film runs for 2 hours.', 'Term: 12 months.', 'Start: 31.02.2025, term 12 months']) expect(contractDates(t, TODAY)).toBeNull();
  });
  it('knows when it is asked for', () => { for (const q of ['By when do I have to cancel the gym?', 'Bis wann muss ich kündigen?', 'When does my phone contract end?', 'Wann läuft mein Vertrag aus?']) expect(asksAboutTheEnd(q)).toBe(true); for (const q of ['How tall is the tower?', 'Wie wird das Wetter?']) expect(asksAboutTheEnd(q)).toBe(false); });
});
