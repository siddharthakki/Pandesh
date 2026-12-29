import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { readReport, ungroundedValues } from '../runtime/outputChecks';

// Two long jobs in the packaged app, 29 Dec 2026: the work was right, and Pandesh put a wrong note under it.
describe('a value that the text works out itself', () => {
  const known = 'sum 6088.67 and without postage 6074.87, postage 6.90';
  it('stands when the sum holds and the other figures are known', () => {
    expect(ungroundedValues('If you do **not** refund postage, pay 6088.67 \u2212 13.80 = **6074.87 euro** instead. It changes the total by 13.80 euro.', known)).toEqual([]);
    expect(ungroundedValues('6,074.87 \u20ac + 13.80 \u20ac = 6,088.67 \u20ac', known)).toEqual([]);
  });
  it('stays unverified when the sum is wrong, or when more than one figure is new', () => {
    expect(ungroundedValues('6088.67 - 14.80 = 6074.87', known)).toEqual(['14.80']);
    expect(ungroundedValues('6088.67 - 100.10 = 5988.57', known)).toEqual(['100.10']);
    expect(ungroundedValues('The postage was 13.80 euro.', known)).toEqual(['13.80']);
  });
  it('a report is read from the disk as a person sees it; a missing one is empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.html'), '<style>p{top:1.5px}</style><p>13.80</p>');
      expect(readReport(path.join(dir, 'a.html')).trim()).toBe('13.80'); expect(readReport(path.join(dir, 'b.md'))).toBe('');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('"Note:" begins a sentence, it is no saved note', () => {
  const told = (s: string) => withholdUnsupportedActionClaims(s, ['copy_file', 'delete_file', 'list_directory']).withheld.map((w) => w.kind);
  it('stands', () => {
    for (const s of ['Note: the copy that I had made in Review before the change was removed again.', '**Note:** I removed the extra copy that was made in Review.', '- One small note \u2014 the second copy was made and then removed.', 'Please note that I removed the copy made in Review.']) expect(told(s), s).toEqual([]);
  });
  it('a note that was never written is still taken back', () => {
    for (const s of ["I've saved a note about the invoice.", "I've added it to your notes: buy milk.", 'Note: I have saved a note about it.', 'I created a note that the meeting moved.']) expect(told(s), s).toEqual(['note']);
  });
});
