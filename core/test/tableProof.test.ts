/** A table made from letters is held against them by Core (tableProof.ts), and called checked only when nothing is open. */
import { describe, expect, it } from 'vitest';
import { amountsAsked, cents, proveTable } from '../runtime/tableProof';

const letter = (sum: string, more = '') => `Garden Shop\n\nFor bulbs we ask you to pay ${sum} euros within 14 days. ${more}\nYour number is 4137.`;
const files = (...sums: Array<[string, string?]>) => sums.map(([s, more], i) => ({ file: `C:\\x\\may\\l${i + 1}.txt`, text: letter(s, more) }));
const all = files(['10.50', 'You already paid your last bill of 9.45 euros.'], ['20.00'], ['1.234,50']); const names = all.map((f) => f.file);
const table = (...lines: string[]) => ['file,sender,amount', ...lines].join('\n') + '\n';
const right = ['may/l1.txt,Garden Shop,10.50', 'may/l2.txt,Garden Shop,20', 'may/l3.txt,Garden Shop,1234.50'];

describe('a table against its letters', () => {
  it('is proven when every letter has its line, every amount is the one asked for, and the total adds up', () => {
    expect(proveTable(table(...right, 'TOTAL,,1265.00'), all, names)).toEqual({ proven: true, open: null });
    expect(proveTable(table(...right), all, names)?.proven).toBe(true);
    expect(proveTable('Datei;Betrag\nl1.txt;10,50 €\nl2.txt;20,00 €\nl3.txt;1.234,50 €\nSumme;1.265,00 €\n', all, names)?.proven).toBe(true);
  });
  it('names the line or the total that is not', () => {
    const open = (csv: string, src = all, sib = names) => proveTable(csv, src, sib)?.open;
    expect(open(table(right[0]!.replace('10.50', '9.45'), right[1]!, right[2]!))).toMatch(/right for l1\.txt \(9\.45\)/); // the bill that was paid already
    expect(open(table(...right, 'TOTAL,,1256.00'))).toBe('the total: it says 1256.00, the lines give 1265.00');
    expect(open(table(right[0]!, right[1]!, 'TOTAL,,30.50'))).toBe('l3.txt has no line');
    expect(open(table(...right, right[1]!))).toMatch(/l2\.txt has more than one line/);
    expect(open(table(...right), files(['10.50'], ['20.00', 'With delivery it is 24.00 euros.'], ['1.234,50']))).toMatch(/several amounts was taken from l2\.txt/);
  });
  it('is read as well when nobody named its columns', () => {
    const bare = (...l: string[]) => `${l.join('\n')}\n`;
    expect(proveTable(bare(...right, 'total,,1265.00'), all, names)).toEqual({ proven: true, open: null });
    expect(proveTable(bare(...right), all, names)?.proven).toBe(true);
    expect(proveTable(bare(right[0]!, right[1]!), all.slice(0, 2), names.slice(0, 2))?.proven).toBe(true);
    expect(proveTable(bare(...right, 'total,,1254.50'), all, names)?.open).toBe('the total: it says 1254.50, the lines give 1265.00');
    expect(proveTable(bare(right[1]!, right[2]!), all, names)?.open).toBe('l1.txt has no line');
    expect(proveTable(bare(right[0]!.replace('10.50', '11.50'), right[1]!, right[2]!), all, names)?.open).toMatch(/right for l1\.txt \(11\.50\)/);
  });
  it('is not judged when it is another kind of table', () => {
    expect(proveTable('month,sum\nmay,10\njune,20\n', all, names)).toBeNull();
    expect(proveTable(table('may/l1.txt,Garden Shop,ten', 'may/l2.txt,Garden Shop,20'), all, names)).toBeNull();
    expect(proveTable(table(...right), all.slice(0, 1), names)).toBeNull();
  });
  it('reads amounts as people write them', () => {
    expect(['10', '10.5', '1,234.50', '1.234,50', '€ 7.00', '7,00 EUR', "1'000.00"].map(cents)).toEqual([1000, 1050, 123450, 123450, 700, 700, 100000]);
    expect(['1.234', 'x', '', '4137a', '1.2.3'].map(cents)).toEqual([null, null, null, null, null]);
    expect(amountsAsked('Bitte zahlen Sie 58,35 €. Die letzte Rechnung über 52,00 € haben Sie bezahlt. Pay €5 or call 4137.')).toEqual([5835, 500]);
  });
});
