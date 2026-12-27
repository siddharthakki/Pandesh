/** Re-run M3: a CSV the user asked for must open as one table. */
import { describe, expect, it } from 'vitest';
import { csvShapeProblem, parseCsvRows, separatorOf } from '../runtime/csvShape';

// Until 27 December 2026 only commas counted: every CSV with semicolons was refused as "the header row has only one column", and a learned habit
// ("cells separated by semicolons, amounts with a decimal comma") failed in seven of eight practice tasks for it.
describe('a table with other separators', () => {
  it('semicolons with decimal commas, tabs and bars are tables too', () => {
    for (const t of ['date;what;amount\n2027-03-09;tape;12,40\n2027-03-02;paper;8,00\ncarried over;;20,40\n', 'a\tb\n1,5\t2\n', 'a|b\n1|2', '\uFEFFName;Betrag\r\n"Müller; Sohn";1.250,00\r\n', 'a;b\n1,5;2,5']) expect(csvShapeProblem(t), t).toBeNull();
    expect(separatorOf('date;what;amount\n2027-03-09;tape;12,40')).toBe(';'); expect(separatorOf('a,b;c\n1,2;3')).toBe(',');
  });
  it('and a row with too few cells is still named, whatever separates them', () => {
    expect(csvShapeProblem('a;b;c\n1;2;3\n---\n4;5;6')).toMatch(/row 3 \("---"\) has 1 field but the header has 3/);
    expect(csvShapeProblem('Title of the table\na;b\n1;2')).toMatch(/only one column/);
  });
});

describe('csvShapeProblem', () => {
  it('rejects the re-run M3 file (separator lines)', () => {
    const m3 = 'Item,Quantity,Unit Price,Total Amount\nChicken Biryani,40,12,480\nVegetable Biryani,25,10,250\nTotal Revenue,0,0,730\n---\nExpense: Delivery,1,35,35\n';
    expect(csvShapeProblem(m3)).toMatch(/row 5 \("---"\) has 1 field but the header has 4/);
  });

  it('accepts a regular table with a trailing newline, CRLF and quoted commas', () => {
    expect(csvShapeProblem('Item,Amount (EUR)\r\nChicken biryani,480\r\n"Delivery, paid by me",35\r\nProfit,310\r\n')).toBeNull();
    expect(csvShapeProblem('a,b\n"line\nbreak",2')).toBeNull();
  });

  it('rejects blank lines inside and a one-column file', () => {
    expect(csvShapeProblem('a,b\n1,2\n\n3,4\n')).toMatch(/row 3/);
    expect(csvShapeProblem('just text\nmore\n')).toMatch(/one column/);
  });

  it('parses escaped quotes', () => {
    expect(parseCsvRows('"say ""hi""",x')).toEqual([['say "hi"', 'x']]);
  });
});
