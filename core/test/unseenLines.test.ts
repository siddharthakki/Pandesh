import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { searchDocuments, placesOf } from '../runtime/documentSearch';
import { writeDocx } from '../runtime/officeDocuments';
import { extractDocument, extractPdfFromBytes } from '../attachments/documentExtraction';
import { buildMinimalPdf } from './fixtures/documentFixtures';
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
  it('finds the third file, with dates written in any way, and nothing that was read', async () => {
    const lines = await unseenLines(box, 'warum war ich im juni so langsam beim laufen', '', '1: Laufzeiten 10 km 2: Mai 55 min 3: Juni 71 min');
    expect(lines).toEqual(expect.arrayContaining(['arzt termine.txt: 4. Juni Knie verdreht, zwei Wochen langsam', 'mail/verein.txt: Training am 09.06.2026 faellt aus', 'mail/verein.txt: 2026-06-11 neuer Trainer'])); expect(lines).toHaveLength(3);
  });
  it('takes the month from the answer when the question has none, and a thing without a time', async () => {
    expect((await unseenLines(box, 'whats the reason?', 'The slow one was June.', ''))[0]).toContain('Juni'); expect(await unseenLines(box, 'why did the garage stop', '', '')).toEqual(['garage door.txt: Garage motor was serviced on Monday']);
    expect(await unseenLines(box, 'why?', 'No idea.', '')).toEqual([]); expect(await unseenLines(path.join(box, 'gone'), 'why in june', '', '')).toEqual([]);
  });
  // The readers are loaded once before: the first load took half a minute on a busy test machine.
  beforeAll(async () => { await extractPdfFromBytes(new Uint8Array(buildMinimalPdf('warm'))); const f = path.join(box, 'warm.docx'); await writeDocx(f, 'warm', [{ type: 'paragraph', text: 'warm' }]); await extractDocument(f, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'); fs.rmSync(f); }, 180_000);
  it('looks into PDF and Word files, with the page, and names a scan', async () => {
    const dir = path.join(box, 'papers'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'invoice.pdf'), buildMinimalPdf('Leak since July, valve replaced')); fs.writeFileSync(path.join(dir, 'broken.pdf'), 'no pdf');
    await writeDocx(path.join(dir, 'letter.docx'), 'Letter', [{ type: 'paragraph', text: 'Works in the street from 02.07.2026 at night.' }]);
    const lines = await unseenLines(dir, 'why was july so bad', '', '');
    expect(lines).toEqual(expect.arrayContaining(['invoice.pdf page 1: Leak since July, valve replaced'])); expect(lines.some((l) => l.startsWith('letter.docx') && l.includes('02.07.2026'))).toBe(true); expect(lines).toHaveLength(2);
    const r = await searchDocuments({ roots: [dir], find: placesOf(/valve/i) }); expect([r.hits.length, r.looked, r.left, r.noText.map((f) => path.basename(f))]).toEqual([1, 3, 0, ['broken.pdf']]);
    expect((await searchDocuments({ roots: [dir], find: placesOf(/valve/i), maxFiles: 1 })).left).toBe(2);
  }, 90_000);
});
