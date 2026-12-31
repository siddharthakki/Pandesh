import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { monthsIn, thingsIn, unseenLines } from '../runtime/unseenLines';

let box = '';
beforeAll(() => { box = fs.mkdtempSync(path.join(os.tmpdir(), 'unseen-')); const w = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(box, f)), { recursive: true }); fs.writeFileSync(path.join(box, f), t); };
  w('laeufe.txt', 'Laufzeiten 10 km\nMai 55 min\nJuni 71 min\n'); w('arzt termine.txt', '4. Juni Knie verdreht, zwei Wochen langsam\n12. September Zahnreinigung\n'); w('mail/verein.txt', 'Training am 09.06.2026 faellt aus\n2026-06-11 neuer Trainer\n');
  w('my passwords.txt', 'Juni geheim\n'); w('node_modules/a.txt', 'Juni\n'); w('big.log', 'Juni\n'.repeat(60_000)); w('garage door.txt', 'Garage motor was serviced on Monday\n'); });
afterAll(() => fs.rmSync(box, { recursive: true, force: true }));

describe('lines about the question that the turn never saw', () => {
  it('knows months and seasons, and "may" from May', () => {
    expect([monthsIn('warum war ich im juni so langsam'), monthsIn('why was feb so bad'), monthsIn('what happened in may'), monthsIn('may I ask why'), monthsIn('why was summer so much'), monthsIn('since May 2026')]).toEqual([[6], [2], [5], [], [6, 7, 8], [5]]);
    expect(thingsIn('Why did the garage door stop in August?')).toEqual(['garage']);
  });
  it('finds the third file, with dates written in any way, and nothing that was read', () => {
    const lines = unseenLines(box, 'warum war ich im juni so langsam beim laufen', '', '1: Laufzeiten 10 km 2: Mai 55 min 3: Juni 71 min');
    expect(lines).toEqual(expect.arrayContaining(['arzt termine.txt: 4. Juni Knie verdreht, zwei Wochen langsam', 'mail/verein.txt: Training am 09.06.2026 faellt aus', 'mail/verein.txt: 2026-06-11 neuer Trainer'])); expect(lines).toHaveLength(3);
  });
  it('takes the month from the answer when the question has none, and a thing without a time', () => {
    expect(unseenLines(box, 'whats the reason?', 'The slow one was June.', '')[0]).toContain('Juni'); expect(unseenLines(box, 'why did the garage stop', '', '')).toEqual(['garage door.txt: Garage motor was serviced on Monday']);
    expect(unseenLines(box, 'why?', 'No idea.', '')).toEqual([]); expect(unseenLines(path.join(box, 'gone'), 'why in june', '', '')).toEqual([]);
  });
});
