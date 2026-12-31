/** 31 December 2026: two pictures of one size are not copies, and a job of a list is told which files it was not pointed to. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { otherFilesLine, sameSizeNote } from '../runtime/folderNotes';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-notes-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const put = (files: Record<string, string>) => { for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t); return Object.entries(files).map(([name, t]) => ({ name, size: t.length })); };

describe('files of the same size in a listing', () => {
  it('says which are identical and which only look like it', () => {
    const note = sameSizeNote(dir, put({ 'tea.png': 'aaaa', 'tea (1).png': 'aaaa', 'cup.png': 'bbbbb', 'cup2.png': 'ccccc', 'pot.png': 'dddddd' }))!;
    expect(note).toContain('Identical: tea.png = tea (1).png.'); expect(note).toContain('DIFFERENT content, so not copies: cup.png, cup2.png.'); expect(note).not.toContain('pot.png');
  });
  it('finds a copy in a folder below', () => {
    fs.mkdirSync(path.join(dir, 'old')); const items = put({ 'tea.png': 'aaaa', 'cup.png': 'bbbbb' }); fs.writeFileSync(path.join(dir, 'old', 'tea copy.png'), 'aaaa'); fs.writeFileSync(path.join(dir, 'old', 'other.png'), 'zzzzz');
    const note = sameSizeNote(dir, items)!; expect(note).toContain(`Identical: tea.png = ${path.join('old', 'tea copy.png')}.`); expect(note).toContain(`not copies: cup.png, ${path.join('old', 'other.png')}.`);
  });
  it('is silent without such files, for empty ones, for one that is gone, and in a synced folder', () => {
    expect(sameSizeNote(dir, put({ 'a.txt': 'a', 'b.txt': 'bb', 'c.txt': '', 'd.txt': '' }))).toBeNull();
    expect(sameSizeNote(dir, [{ name: 'gone1', size: 3 }, { name: 'gone2', size: 3 }])).toBeNull();
    const synced = path.join(dir, 'OneDrive - Tea'); fs.mkdirSync(synced); for (const n of ['a', 'b']) fs.writeFileSync(path.join(synced, n), 'xx');
    expect(sameSizeNote(synced, [{ name: 'a', size: 2 }, { name: 'b', size: 2 }])).toBeNull();
    expect(sameSizeNote(dir, [{ name: 'a', size: 90 * 1024 * 1024 }, { name: 'b', size: 90 * 1024 * 1024 }])).toBeNull();
  });
});

describe('the files a job of a list was not pointed to', () => {
  const later = () => new Date(Date.now() + 60_000).toISOString();
  it('names the person\'s own ones, not those in the job, made by the list, newer than the list, or of another kind', () => {
    put({ 'pieces.txt': 'a', 'notes.md': 'b', 'news.md': 'c', 'made.csv': 'd', 'app.exe': 'e' });
    const line = otherFilesLine(dir, 'Read pieces.txt and make programme.html', later(), new Set([path.join(dir, 'made.csv').toLowerCase()]));
    expect(line).toContain('"news.md", "notes.md"'); expect(line).not.toMatch(/pieces|made\.csv|app\.exe/);
    expect(otherFilesLine(dir, 'x', '2020-01-01T00:00:00.000Z', new Set())).toBe('');
  });
  it('is empty without a folder, without other files, and where there are too many', () => {
    expect(otherFilesLine(null, 'x', later(), new Set())).toBe(''); expect(otherFilesLine(path.join(dir, 'no'), 'x', later(), new Set())).toBe(''); expect(otherFilesLine(dir, 'x', later(), new Set())).toBe('');
    put(Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`n${i}.md`, 'x']))); expect(otherFilesLine(dir, 'x', later(), new Set())).toBe('');
  });
});
