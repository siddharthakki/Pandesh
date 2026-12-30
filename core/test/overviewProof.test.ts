/** An overview written from tables: every figure with its name, and "the most". Invented senders and sums. */
import { describe, expect, it } from 'vitest';
import { proveOverview } from '../runtime/overviewProof';

const t = (name: string, rows: Array<[string, string, string]>, total?: string) => ({ file: `C:\\x\\${name}.csv`, text: ['file,sender,reason,amount', ...rows.map(([s, r, a], i) => `${name}/letter-${i + 1}.txt,${s.includes(',') ? `"${s}"` : s},${r},${a}`), ...(total ? [`TOTAL,,,${total}`] : [])].join('\n') + '\n' });
const TABLES = [
  t('january', [['Green Power', 'electricity', '80.50'], ['Dr. Ina Holm, dentist', 'filling', '132.00'], ['Roof Hansen', 'gutter', '400.00']], '612.50'),
  t('february', [['Green Power', 'electricity', '70.25'], ['Roof Hansen', 'two tiles', '60.00']], '130.25'),
];
const GOOD = `# Overview, January and February 2027

Amounts to pay per month (from january.csv, february.csv):

| Month | Total (€) |
|---|---|
| January | 612.50 |
| February | 130.25 |
| **Both months, all** | **742.75** |

## Totals by sender

- Roof Hansen: 460.00 € (gutter 400.00 + two tiles 60.00)
- Green Power: 150.75 € (electricity ×2)
- Dr. Ina Holm: 132.00 €

**Most money altogether: Roof Hansen, with 460.00 €.**
`;

describe('an overview against its tables', () => {
  it('proves one in which every figure stands with its name', () => { expect(proveOverview(GOOD, TABLES)).toEqual({ proven: true, open: null }); });
  it.each([
    ['a wrong sum of a month', ['| January | 612.50 |', '| January | 621.50 |'], /january: it says 621\.50, the tables give 612\.50/],
    ['two right numbers at the wrong names', ['| January | 612.50 |\n| February | 130.25 |', '| January | 130.25 |\n| February | 612.50 |'], /january: it says 130\.25.*february: it says 612\.50/],
    ['one letter instead of all of a sender', ['Green Power: 150.75', 'Green Power: 80.50'], /Green Power: it says 80\.50, the tables give 150\.75/],
    ['the wrong one with the most', ['altogether: Roof Hansen, with 460.00 €', 'altogether: Green Power, with 150.75 €'], /Green Power is not the one with the most/],
    ['a wrong grand total', ['**742.75**', '**752.75**'], /whether these are right: 752\.75/],
    ['a wrong count', ['electricity ×2', 'electricity ×3'], /whether these are right: 3/],
    ['an average, which it does not work out', ['- Dr. Ina Holm: 132.00 €', '- Dr. Ina Holm: 132.00 €\n- Green Power on average 75.38 a month'], /whether these are right: 75\.38/],
    ['a claim without a figure', ['## Totals by sender', 'The bills became much cheaper because of the mild winter.\n\n## Totals by sender'], /1 sentence without a figure/],
  ])('does not prove %s', (_n, [from, to], open) => { expect(GOOD).toContain(from); const r = proveOverview(GOOD.replace(from!, to!), TABLES); expect(r?.proven).toBe(false); expect(r?.open).toMatch(open); });

  it('reads tables without column names, all of them or one of them, and a table of years stays another kind', () => {
    const bare = TABLES.map((x) => ({ ...x, text: x.text.split('\n').slice(1).join('\n') }));
    for (const tables of [bare, [bare[0]!, TABLES[1]!], [TABLES[0]!, bare[1]!]]) {
      expect(proveOverview(GOOD, tables)).toEqual({ proven: true, open: null });
      expect(proveOverview(GOOD.replace('460.00', '470.00'), tables)?.proven).toBe(false);
    }
    expect(proveOverview('Beans: 5.00 euros in all.', [{ file: 'C:\\x\\years.csv', text: 'what,2025\nbeans,5\npeas,7\n' }])?.open ?? null).toBeNull();
  });
  it('reads a wide table: the sender in the line, the month over the column', () => {
    const wide = (x: string) => `| Sender | January | February | Total |\n|---|---|---|---|\n| Green Power | ${x} | 70.25 | 150.75 |\n| Roof Hansen | 400.00 | 60.00 | 460.00 |\n`;
    expect(proveOverview(wide('80.50'), TABLES)).toEqual({ proven: true, open: null });
    expect(proveOverview(wide('70.25'), TABLES)?.open).toMatch(/Green Power, january: it says 70\.25, the tables give 80\.50/);
  });
  it('reads a sum written out, with the months behind the sender and without any name', () => {
    const t2 = (a: string, b: string) => `# Overview\n\n**Grand total: 742.75 €** (${a} = 742.75)\n\n**Roof Hansen — 460.00 €** (${b})\n`;
    expect(proveOverview(t2('612.50 + 130.25', 'January 400.00 € + February 60.00 €'), TABLES)).toEqual({ proven: true, open: null });
    expect(proveOverview(t2('612.50 + 130.25', '400.00 + 60.00'), TABLES)).toEqual({ proven: true, open: null });
    expect(proveOverview(t2('600.00 + 142.75', '400.00 + 60.00'), TABLES)?.open).toMatch(/whether these are right: 600\.00, 142\.75/);
    const swapped = proveOverview(t2('612.50 + 130.25', 'January 60.00 € + February 400.00 €'), TABLES); expect(swapped?.proven).toBe(false); expect(swapped?.open).not.toMatch(/the tables give/);
  });
  it('reads German sums and words', () => {
    const de = [{ file: 'C:/x/januar.csv', text: 'Absender;Grund;Betrag\nStadtwerke;Strom;80,50\nDachdecker;Rinne;1.400,00\n' }];
    expect(proveOverview('# Januar\n\n- Stadtwerke: 80,50 €\n- Dachdecker: 1.400,00 €\n\nInsgesamt: 1.480,50 €\n\nAm meisten bekommt der Dachdecker.\n', de)).toEqual({ proven: true, open: null });
  });
  it('names a table whose own total is wrong, and says nothing about texts and tables of another kind', () => {
    const bad = [{ ...TABLES[0]!, text: TABLES[0]!.text.replace('612.50', '600.00') }, TABLES[1]!];
    expect(proveOverview(GOOD, bad)?.open).toMatch(/the total in january\.csv: it says 600\.00, its lines give 612\.50/);
    expect(proveOverview('# Notes\n\nNothing here.\n', TABLES)).toBeNull();
    expect(proveOverview(GOOD, [{ file: 'a.csv', text: 'name,price,pieces\nx,1.00,2\n' }])).toBeNull();
  });
});
