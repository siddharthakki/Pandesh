import { describe, expect, it } from 'vitest';
import { objectionDeadline } from '../domain/germanMoney';
import { scanStatement, toCents } from '../domain/taxStatement';
import { moneyTool, statementAnswer } from '../runtime/moneyTool';

const GERMAN = `"Umsatzanzeige";"Datei erstellt am: 02.01.2027"
"Konto";"Girokonto"

"Buchungstag";"Zahlungsempfänger";"Verwendungszweck";"Betrag"
"12.03.2026";"Schornsteinfeger Müller";"Rechnung 17";"-1.084,50 €"
"13.03.2026";"IG Metall";"Beitrag; März";"-31,20 €"
"14.03.2026";"Arbeitgeber GmbH";"Gehalt";"3.900,00 €"
"15.03.2026";"REWE";"Einkauf";"-54,10 €"
"16.03.2026";"Hortensien Blumen";"Strauss";"-20,00 €"
"17.03.2026";"1&1 Telecom";"DSL";"-39,99 €"
"18.03.2026";"Kaputt";"Zeile";"abc"
`;

describe('payments of a bank statement that may count', () => {
  it('finds the table below the bank\'s own lines, keeps cents, and tells short words from parts of others', () => {
    const s = scanStatement(GERMAN);
    expect(s).toMatchObject({ payments: 5, unread: 1 });
    expect(s.candidates.map((c) => [c.group, c.cents])).toEqual([['Craftsmen', 108_450], ['Union and professional bodies', 3_120], ['Phone and internet', 3_999]]);
    expect(s.candidates[1].what).toBe('Beitrag; März');
    expect(s.groups[0]).toMatchObject({ group: 'Craftsmen', cents: 108_450 });
  });
  it('an English export with commas, and amounts of both kinds', () => {
    expect(scanStatement('Date,Payee,Description,Amount\n2026-01-02,Udemy,"Course, video",-1234.56\n').candidates).toMatchObject([{ group: 'Training', cents: 123_456, what: 'Course, video' }]);
    expect(['-1.234,56', '-1,234.56', '12', '-0,5', 'abc', ''].map(toCents)).toEqual([-123_456, -123_456, 1_200, -50, null, null]);
  });
  it('says so when it is no statement, and calls the rows candidates', async () => {
    expect(() => scanStatement('a;b\n1;2')).toThrow(/no table with a date/);
    expect(statementAnswer(GERMAN, 'konto.csv').text).toMatch(/5 payments read, 1 lines without an amount left out, 3 may count[\s\S]*1,084\.50 EUR[\s\S]*candidates by name, not deductions/);
  });
  it('the tool reads an old Windows file with umlauts, and passes a refusal on', async () => {
    const old = await moneyTool(undefined, async () => ({ name: 'k.csv', data: Buffer.from(GERMAN.replace(/€/g, ''), 'latin1') })).execute('x', { what: 'bank_statement', file: 'k.csv' });
    expect((old.content[0] as { text: string }).text).toMatch(/Schornsteinfeger Müller/);
    expect(await moneyTool(undefined, async () => ({ refused: 'NOT READ: asked first' })).execute('x', { what: 'bank_statement', file: 'k.csv' })).toMatchObject({ isError: true, content: [{ text: 'NOT READ: asked first' }] });
    expect(await moneyTool().execute('x', { what: 'bank_statement' })).toMatchObject({ isError: true });
  });
});

describe('the last day to object to a tax assessment', () => {
  it.each([
    ['2026-03-02', '2026-03-06', '2026-04-07'], // the month ends on Easter Monday
    ['2026-03-04', '2026-03-09', '2026-04-09'], // the fourth day is a Sunday
    ['2026-01-27', '2026-02-02', '2026-03-02'],
    ['2027-01-26', '2027-02-01', '2027-03-01'],
    ['2026-12-21', '2026-12-28', '2027-01-28'], // 25 to 27 December: two holidays and a Sunday
    ['2026-08-27', '2026-08-31', '2026-09-30'], // no 31 September
  ])('letter of %s: received %s, last day %s', (letter, arrives, lastDay) => expect(objectionDeadline(letter)).toEqual({ arrives, lastDay }));
  it('refuses a day that does not exist and a letter under the old rule', () => {
    expect(() => objectionDeadline('2026-02-30')).toThrow(/real day/); expect(() => objectionDeadline('2024-05-01')).toThrow(/before 2025/);
  });
});
