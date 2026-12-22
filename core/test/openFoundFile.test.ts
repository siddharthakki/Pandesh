import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveOpenableFile } from '../runtime/piAgentEngine';

// Owner's chat 2026-12-18 (Room #488): Pandesh found a PDF in Documents, then refused "Open it, please." for project scope
// alone. Synthetic fixtures only: a project folder and a separate "Documents" folder in the temp dir.
describe('open_local_file: a found file outside the project opens in its viewer under read authorization', () => {
  let base: string; let project: string; let docs: string; let secret: string;
  const mayRead = (p: string) => path.relative(docs, p).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(docs, p));
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-open-'));
    project = path.join(base, 'project'); docs = path.join(base, 'Documents'); secret = path.join(base, 'Private');
    for (const d of [project, docs, secret]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(docs, 'travel-document.pdf'), '%PDF-1.4 synthetic');
    fs.writeFileSync(path.join(docs, 'page.html'), '<script>alert(1)</script>');
    fs.writeFileSync(path.join(docs, 'logo.svg'), '<svg onload="alert(1)"/>');
    fs.writeFileSync(path.join(docs, 'setup.exe'), 'MZ');
    fs.writeFileSync(path.join(docs, 'run.bat'), 'echo');
    fs.writeFileSync(path.join(secret, 'other.pdf'), '%PDF-1.4');
    fs.writeFileSync(path.join(project, 'readme.md'), '# hi');
  });
  afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });

  it('find -> open: the exact found PDF outside the project opens (viewer only)', () => {
    const found = path.join(docs, 'travel-document.pdf');
    expect(resolveOpenableFile(found, project, mayRead)).toEqual({ ok: true, file: found, outsideFolder: true });
  });

  it('never a page, an SVG, a program or a script outside the project; a scope refusal is marked as such', () => {
    for (const n of ['page.html', 'logo.svg', 'setup.exe', 'run.bat']) {
      expect(resolveOpenableFile(path.join(docs, n), project, mayRead)).toMatchObject({ ok: false, scope: true });
    }
  });

  it('everyday files open too: letters, spreadsheets, slides, music, video; never one that can hold macros', () => {
    for (const n of ['letter.docx', 'budget.xlsx', 'talk.pptx', 'list.csv', 'song.mp3', 'party.mp4', 'photo.heic']) {
      for (const dir of [docs, project]) {
        fs.writeFileSync(path.join(dir, n), 'x');
        expect(resolveOpenableFile(path.join(dir, n), project, mayRead)).toMatchObject({ ok: true, file: path.join(dir, n) });
      }
    }
    for (const n of ['letter.docm', 'budget.xlsm', 'old.doc', 'old.xls', 'link.lnk', 'site.url', 'a.js', 'a.ps1', 'a.msi', 'photo.jpg.exe']) {
      for (const dir of [docs, project]) {
        fs.writeFileSync(path.join(dir, n), 'x');
        expect(resolveOpenableFile(path.join(dir, n), project, mayRead), n).toMatchObject({ ok: false });
      }
    }
  });

  it('a folder Pandesh may not read stays closed; a missing file is reported missing', () => {
    expect(resolveOpenableFile(path.join(secret, 'other.pdf'), project, mayRead)).toMatchObject({ ok: false, scope: true, reason: expect.stringContaining('may not read') });
    expect(resolveOpenableFile(path.join(docs, 'gone.pdf'), project, mayRead)).toMatchObject({ ok: false, reason: expect.stringContaining('does not exist') });
  });

  it('ambiguous or bare names are not guessed outside the project: only an exact full path opens there', () => {
    expect(resolveOpenableFile('travel-document.pdf', project, mayRead)).toMatchObject({ ok: false, reason: expect.stringContaining('does not exist') });
  });

  it('without the read check (older callers) the old project-only rule holds; inside the project nothing changed', () => {
    expect(resolveOpenableFile(path.join(docs, 'travel-document.pdf'), project)).toMatchObject({ ok: false, scope: true, reason: expect.stringContaining('outside the selected folder') });
    expect(resolveOpenableFile('readme.md', project, mayRead)).toEqual({ ok: true, file: path.join(project, 'readme.md') });
  });
});
