import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import JSZip from 'jszip';
import { verifyFileCopy, verifyFileMove, verifyOfficeFile } from '../runtime/callVerifiers';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verif-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

describe('verifyFileMove', () => {
  it('passes when the file is at the new place with the same bytes and the source is gone', () => {
    const to = path.join(dir, 'b.txt'); fs.writeFileSync(to, 'hello');
    const v = verifyFileMove({ from: path.join(dir, 'a.txt'), to }, { bytes: 5, sha256: sha('hello') });
    expect(v.ok).toBe(true);
    expect(v.checks.map((c) => c.name)).toEqual(['destination_exists', 'same_size', 'same_content', 'source_gone']);
  });
  it('fails when the destination is missing, different, or the source is still there', () => {
    const from = path.join(dir, 'a.txt'); const to = path.join(dir, 'b.txt');
    expect(verifyFileMove({ from, to }, { bytes: 5 }).ok).toBe(false);
    fs.writeFileSync(to, 'hell');
    expect(verifyFileMove({ from, to }, { bytes: 5 }).detail).toMatch(/holds 4 bytes/);
    fs.writeFileSync(to, 'jello');
    expect(verifyFileMove({ from, to }, { bytes: 5, sha256: sha('hello') }).ok).toBe(false);
    fs.writeFileSync(to, 'hello'); fs.writeFileSync(from, 'hello');
    expect(verifyFileMove({ from, to }, { bytes: 5, sha256: sha('hello') }).detail).toMatch(/still there/);
  });
  it('a case-only rename keeps the folder entry and does not require the source to be gone', () => {
    const to = path.join(dir, 'A.txt'); fs.writeFileSync(to, 'x');
    expect(verifyFileMove({ from: path.join(dir, 'a.txt'), to, caseOnly: true }, { bytes: 1 }).ok).toBe(true);
  });
});

describe('verifyFileCopy', () => {
  it('passes only when both files exist and match byte for byte', () => {
    const from = path.join(dir, 'a.txt'); const to = path.join(dir, 'c.txt');
    fs.writeFileSync(from, 'data'); fs.writeFileSync(to, 'data');
    expect(verifyFileCopy({ from, to }).ok).toBe(true);
  });
  it('fails for a missing copy, a different copy and a vanished source', () => {
    const from = path.join(dir, 'a.txt'); const to = path.join(dir, 'c.txt');
    fs.writeFileSync(from, 'data');
    expect(verifyFileCopy({ from, to }).ok).toBe(false);
    fs.writeFileSync(to, 'datA');
    expect(verifyFileCopy({ from, to }).detail).toMatch(/not hold the same content/);
    fs.writeFileSync(to, 'data'); fs.rmSync(from);
    expect(verifyFileCopy({ from, to }).detail).toMatch(/is gone after a copy/);
  });
});

async function pkg(file: string, parts: Record<string, string>) {
  const zip = new JSZip(); for (const [k, v] of Object.entries(parts)) zip.file(k, v);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('verifyOfficeFile', () => {
  it('passes a package with its main part and the texts that were written', async () => {
    const f = path.join(dir, 'r.docx');
    await pkg(f, { '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document><w:p><w:t>Quarterly &amp; Annual report</w:t></w:p></w:document>' });
    const v = await verifyOfficeFile(f, ['Quarterly & Annual report']);
    expect(v.ok).toBe(true);
    expect(v.checks.map((c) => c.name)).toEqual(['file_exists', 'opens_as_package', 'has_main_part', 'texts_saved']);
  });
  it('fails a missing file, an empty file, a non-zip, a package without its main part and a missing text', async () => {
    const f = path.join(dir, 'r.docx');
    expect((await verifyOfficeFile(f)).ok).toBe(false);
    fs.writeFileSync(f, '');
    expect((await verifyOfficeFile(f)).detail).toMatch(/empty file/);
    fs.writeFileSync(f, 'not a zip');
    expect((await verifyOfficeFile(f)).detail).toMatch(/not a valid Office package/);
    await pkg(f, { '[Content_Types].xml': '<Types/>' });
    expect((await verifyOfficeFile(f)).detail).toMatch(/no document body/);
    await pkg(f, { '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:t>Other</w:t>' });
    expect((await verifyOfficeFile(f, ['Missing heading'])).ok).toBe(false);
    expect((await verifyOfficeFile(path.join(dir, 'x.txt'))).ok).toBe(false);
  });
  it('reads xlsx strings from shared strings and pptx text from slides', async () => {
    const x = path.join(dir, 's.xlsx'); const p = path.join(dir, 'd.pptx');
    await pkg(x, { '[Content_Types].xml': '<T/>', 'xl/workbook.xml': '<workbook/>', 'xl/sharedStrings.xml': '<sst><si><t>Total</t></si></sst>' });
    await pkg(p, { '[Content_Types].xml': '<T/>', 'ppt/presentation.xml': '<p/>', 'ppt/slides/slide1.xml': '<a:t>Roadmap</a:t>' });
    expect((await verifyOfficeFile(x, ['Total'])).ok).toBe(true);
    expect((await verifyOfficeFile(x, ['Grand total'])).ok).toBe(false);
    expect((await verifyOfficeFile(p, ['Roadmap'])).ok).toBe(true);
  });
});

describe('what the request named', () => {
  it('a write is verified only when the request names that file and its content reads back exactly', async () => {
    const { verifyFileWrite } = await import('../runtime/callVerifiers');
    const f = path.join(dir, 'notes.txt'); fs.writeFileSync(f, 'hi');
    expect(verifyFileWrite(f, 'hi', undefined, 'Write the weekly notes to notes.txt please').coversObjective).toBe(true);
    expect(verifyFileWrite(f, 'hi', undefined, 'Write the weekly notes please').coversObjective).toBeUndefined();
    expect(verifyFileWrite(f, 'hi').coversObjective).toBeUndefined();
    expect(verifyFileWrite(f, 'different', undefined, 'notes.txt').ok).toBe(false);
  });
  it('a copy or move is verified only when the request names the source and the new name or a folder on the new path', () => {
    const from = path.join(dir, 'a.txt'); const to = path.join(dir, 'backup', 'b.txt'); fs.mkdirSync(path.dirname(to)); fs.writeFileSync(from, 'x'); fs.writeFileSync(to, 'x');
    expect(verifyFileCopy({ from, to }, 'Make a backup copy of a.txt in the backup folder').coversObjective).toBe(true);
    expect(verifyFileCopy({ from, to }, 'Copy a.txt somewhere safe').coversObjective).toBeUndefined();
    expect(verifyFileCopy({ from, to }, 'Copy the report into backup').coversObjective).toBeUndefined();
    fs.rmSync(from);
    expect(verifyFileMove({ from, to }, { bytes: 1 }, 'Move a.txt into the backup folder').coversObjective).toBe(true);
    expect(verifyFileMove({ from, to }, { bytes: 1 }, 'Tidy up').coversObjective).toBeUndefined();
  });
});
