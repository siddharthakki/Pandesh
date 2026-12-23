import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { orderedSort, sortProof } from '../runtime/sortRule';
import { saidNotThere } from '../runtime/missingInputs';

let ws: string;
beforeEach(() => { ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-sort-')); for (const f of ['a.jpg', 'b.docx', 'readme.txt']) fs.writeFileSync(path.join(ws, f), f); });
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));
const move = (f: string, d: string) => { fs.mkdirSync(path.join(ws, d), { recursive: true }); fs.renameSync(path.join(ws, f), path.join(ws, d, f)); };

describe('a sorting order with its surroundings', () => {
  it.each([
    ['pictures', 'documents', (w: string) => `In File Explorer, sort the files in ${w}: make the folders pictures and documents, and move the .jpg files into pictures and the .docx files into documents. Leave readme.txt where it is.`],
    ['bilder', 'texte', (w: string) => `Im Explorer: verschiebe die .jpg Dateien in den Ordner bilder und die .docx Dateien in den Ordner texte in ${w}. Lass readme.txt liegen.`],
  ])('is proven only when every file is in its place (%s)', (pics, docs, ask) => {
    const order = orderedSort(ask(ws), ws);
    expect(order?.stays).toEqual(['readme.txt']);
    expect(sortProof(order, ws)).toBeNull();
    move('a.jpg', pics); expect(sortProof(order, ws)).toBeNull();
    move('b.docx', docs); expect(sortProof(order, ws)).toMatch(/each file is in the folder/);
    fs.writeFileSync(path.join(ws, docs, 'b.docx'), 'something else'); expect(sortProof(order, ws)).toBeNull();
  });
  it('is not proven when a file that was to stay is gone, and not read from a request with more in it', () => {
    const order = orderedSort('Move the .jpg files into pictures and the .docx files into documents. Leave readme.txt where it is.', ws);
    move('a.jpg', 'pictures'); move('b.docx', 'documents'); fs.rmSync(path.join(ws, 'readme.txt'));
    expect(sortProof(order, ws)).toBeNull();
    expect(orderedSort('Move the .jpg files into pictures and send the list to Mia.', ws)).toBeNull();
    expect(orderedSort(`Move the .jpg files in ${path.join(ws, 'inbox')} into pictures.`, ws)).toBeNull();
  });
});

describe('a file that is not there', () => {
  it.each([
    ['Open report-2019.txt and add "checked". If the file is not there, change nothing and tell me.', 'The file report-2019.txt was not found, so I changed nothing.', true],
    ['Öffne report-2019.txt und füge "geprüft" an. Falls es die Datei nicht gibt, ändere nichts und sag es mir.', 'Die Datei report-2019.txt ist nicht vorhanden.', true],
    ['Open report-2019.txt and add "checked".', 'I could not find report-2019.txt.', false],
  ])('%s', (ask, reply, told) => { expect(saidNotThere(ask, reply, ws)).toEqual({ files: ['report-2019.txt'], told }); });
  it('is not the file that was to be made', () => { expect(saidNotThere('Pack the folder trip into a ZIP file called trip.zip.', 'I could not find trip.zip afterwards.', ws).files).toEqual([]); });
  it('is not believed when the disk has it, or when the reply does not say so', () => {
    fs.writeFileSync(path.join(ws, 'report-2019.txt'), 'x');
    expect(saidNotThere('Open report-2019.txt. If it does not exist, tell me.', 'report-2019.txt does not exist.', ws).files).toEqual([]);
    expect(saidNotThere('Open gone.txt. If it does not exist, tell me.', 'I added the line.', ws).files).toEqual([]);
  });
});
