import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { searchContent, findFiles, findRipgrep, globToRegExp } from '../runtime/fastFiles';
import { parseRegQuery, resolveSaveFolder, resolveUserFolderAlias, SEARCHED_BY_DEFAULT, userFolders } from '../platform/userFolders';

/**
 * Build 247 Fast Files. Live baseline 2026-12-01: chat matched file NAMES only, so "find the invoice that mentions
 * Acme" meant listing folders and reading files one model round at a time. These tests run both engines (ripgrep when
 * this PC has it, and the Node fallback) over the same small tree.
 */
let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fastfiles-'));
  const w = (rel: string, text: string | Buffer) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  w('notes/meeting.md', '# Meeting\nAgenda\nThe Acme invoice is overdue\n');
  w('notes/todo.txt', 'buy milk\ncall ACME support\n');
  w('src/app.ts', 'export const total = 42;\n// acme helper\n');
  w('node_modules/pkg/index.js', 'acme inside node_modules\n');
  w('secrets/.env', 'ACME_TOKEN=abc\n');
  w('bin/blob.dat', Buffer.from([0, 1, 2, 65, 99, 109, 101, 0]));
  w('reports/2026/q4-invoice.pdf', 'fake pdf');
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const engines: Array<{ name: string; forceNode: boolean }> = [{ name: 'node', forceNode: true }];
if (findRipgrep()) engines.push({ name: 'ripgrep', forceNode: false });

for (const e of engines) {
  describe(`searchContent (${e.name})`, () => {
    it('finds text inside files with path and line, case-insensitive by default, skipping node_modules and binaries', async () => {
      const r = await searchContent({ pattern: 'acme', roots: [dir], forceNode: e.forceNode });
      const hits = r.matches.map((m) => `${path.relative(dir, m.path).replace(/\\/g, '/')}:${m.line}`).sort();
      expect(hits).toEqual(['notes/meeting.md:3', 'notes/todo.txt:2', 'src/app.ts:2']);
      expect(r.engine).toBe(e.name);
    });

    it('narrows by glob and honours the exclude predicate (credential files)', async () => {
      const md = await searchContent({ pattern: 'acme', roots: [dir], glob: '*.md', forceNode: e.forceNode });
      expect(md.matches.map((m) => path.basename(m.path))).toEqual(['meeting.md']);
      const excl = await searchContent({ pattern: 'acme', roots: [dir], exclude: (p) => p.endsWith('todo.txt'), forceNode: e.forceNode });
      expect(excl.matches.some((m) => m.path.endsWith('todo.txt'))).toBe(false);
    });

    it('treats the pattern as plain text unless regex is set', async () => {
      const plain = await searchContent({ pattern: 'total = 4.', roots: [dir], forceNode: e.forceNode });
      expect(plain.matches).toHaveLength(0);
      const re = await searchContent({ pattern: 'total = 4.', roots: [dir], regex: true, forceNode: e.forceNode });
      expect(re.matches.map((m) => path.basename(m.path))).toEqual(['app.ts']);
    });

    it('shows a long line around what was found, wherever in the line that is', async () => {
      const p = path.join(dir, 'long.txt');
      fs.writeFileSync(p, `${'It rained again. '.repeat(40)}The mill bridge was built by Ada Holm for 311 crowns.${' It rained again.'.repeat(40)}\n`);
      try {
        const r = await searchContent({ pattern: 'mill bridge', roots: [p], forceNode: e.forceNode });
        expect(r.matches).toHaveLength(1);
        expect(r.matches[0].text).toContain('The mill bridge was built by Ada Holm for 311 crowns.');
        expect(r.matches[0].text.length).toBeLessThanOrEqual(302);
      } finally { fs.rmSync(p); }
    });

    it('says that a file has more hits than are shown, and shows all of them when only that file is searched', async () => {
      const p = path.join(dir, 'many.txt');
      fs.writeFileSync(p, Array.from({ length: 30 }, (_, i) => `bridge ${i}`).join('\n'));
      try {
        const folder = await searchContent({ pattern: 'bridge', roots: [dir], forceNode: e.forceNode });
        expect([folder.matches.length, folder.truncated]).toEqual([20, true]);
        const file = await searchContent({ pattern: 'bridge', roots: [p], forceNode: e.forceNode });
        expect([file.matches.length, file.truncated]).toEqual([30, false]);
      } finally { fs.rmSync(p); }
    });

    it('says that a place it was to search is not there', async () => {
      const gone = path.join(dir, 'gone');
      const r = await searchContent({ pattern: 'acme', roots: [gone], forceNode: e.forceNode });
      expect([r.matches.length, r.note]).toEqual([0, `there is no ${gone}, so nothing was searched there`]);
      const both = await searchContent({ pattern: 'acme', roots: [gone, dir], forceNode: e.forceNode });
      expect(both.matches).toHaveLength(3);
      expect(both.note).toContain('there is no');
    });

    // "Schlüssel|key|Lorenz" was looked for bar and all, and the answer said that it stands nowhere (27 Dec 2026).
    it('takes words written like a pattern as one when they are not there word for word, and says so', async () => {
      fs.writeFileSync(path.join(dir, 'keys.md'), 'Jens Pohl keeps the keys.\nThe Keys are now with Ada Lorenz.\n'); fs.writeFileSync(path.join(dir, 'bar.txt'), 'a literal x|y here\nx alone\n');
      const r = await searchContent({ pattern: 'Schlüssel|key|Lorenz', glob: 'keys.md', roots: [dir], forceNode: e.forceNode }); expect(r.matches.map((m) => m.line)).toEqual([1, 2]); expect(r.note).toContain('searched as a pattern');
      const bar = await searchContent({ pattern: 'x|y', roots: [dir], forceNode: e.forceNode }); expect(bar.matches).toHaveLength(1); expect(bar.note).toBeUndefined();
      const none = await searchContent({ pattern: 'unicorn|dragon', roots: [dir], forceNode: e.forceNode }); expect(none.matches).toEqual([]); expect((await searchContent({ pattern: '(open|', roots: [dir], forceNode: e.forceNode })).matches).toEqual([]);
      fs.rmSync(path.join(dir, 'keys.md')); fs.rmSync(path.join(dir, 'bar.txt'));
    });
    it('tells a line that is repeated once, so that it takes no place of another; one file named by the glob is shown whole', async () => {
      fs.writeFileSync(path.join(dir, 'log.md'), Array.from({ length: 200 }, (_, i) => (i === 150 ? 'the key is with Jens' : i % 2 ? 'the key list was checked' : 'nothing')).join('\n'));
      const r = await searchContent({ pattern: 'key', roots: [dir], glob: '*.md', forceNode: e.forceNode }); expect(r.matches.map((m) => [m.line, m.also?.length ?? 0])).toEqual([[2, 99], [151, 0]]); expect(r.truncated).toBe(false);
      fs.writeFileSync(path.join(dir, 'log.md'), Array.from({ length: 40 }, (_, i) => `key ${i}`).join('\n')); expect((await searchContent({ pattern: 'key', roots: [dir], glob: 'log.md', forceNode: e.forceNode })).matches).toHaveLength(40); expect((await searchContent({ pattern: 'key', roots: [dir], glob: '*.md', forceNode: e.forceNode })).matches).toHaveLength(20);
      fs.rmSync(path.join(dir, 'log.md'));
    });
    it('caps results and says so', async () => {
      const r = await searchContent({ pattern: 'a', roots: [dir], maxResults: 1, forceNode: e.forceNode });
      expect(r.matches).toHaveLength(1);
      expect(r.truncated).toBe(true);
    });
  });

  describe(`findFiles (${e.name})`, () => {
    it('finds by glob and by part of a name', async () => {
      const pdf = await findFiles({ glob: '**/*.pdf', roots: [dir], forceNode: e.forceNode });
      expect(pdf.files.map((f) => path.basename(f.path))).toEqual(['q4-invoice.pdf']);
      const part = await findFiles({ glob: 'invoice', roots: [dir], forceNode: e.forceNode });
      expect(part.files.map((f) => path.basename(f.path))).toEqual(['q4-invoice.pdf']);
    });
  });
}

describe('globToRegExp', () => {
  it('matches names anywhere and path globs', () => {
    expect(globToRegExp('*.md').test('a/b/c.md')).toBe(true);
    expect(globToRegExp('src/**/*.ts').test('src/x/y/z.ts')).toBe(true);
    expect(globToRegExp('src/**/*.ts').test('lib/z.ts')).toBe(false);
    expect(globToRegExp('*.{md,txt}').test('n/t.txt')).toBe(true);
  });
});

describe('user folders (real locations, never an invented account)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const docsElsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'onedrive-docs-'));
  fs.mkdirSync(path.join(home, 'Downloads'));
  fs.mkdirSync(path.join(home, 'Desktop'));
  const shell = new Map([['Personal', docsElsewhere], ['{374DE290-123F-4565-9164-39C4925E467B}', '%NO_SUCH_VAR%\\Downloads']]);
  const folders = userFolders({ home, shellValues: shell });

  it('reads moved folders from the shell key and falls back to <home>\\<Name>', () => {
    expect(folders.Documents).toBe(fs.realpathSync.native(docsElsewhere));
    expect(folders.Downloads).toBe(fs.realpathSync.native(path.join(home, 'Downloads')));
    expect(folders.Desktop).toBe(fs.realpathSync.native(path.join(home, 'Desktop')));
  });

  it('resolves "Downloads", "~/Desktop" and an invented C:\\Users\\<other>\\Documents to the real folder', () => {
    expect(resolveUserFolderAlias('Downloads', folders, home)).toBe(folders.Downloads);
    expect(resolveUserFolderAlias('my documents', folders, home)).toBe(folders.Documents);
    expect(resolveUserFolderAlias('~/Desktop/a.txt', folders, home)).toBe(path.join(folders.Desktop!, 'a.txt'));
    expect(resolveUserFolderAlias('C:\\Users\\SomeoneInvented\\Documents\\cv.pdf', folders, home)).toBe(path.join(folders.Documents!, 'cv.pdf'));
  });

  it('knows Pictures and the German names; a search without a folder does not look in the photos', () => {
    const pics = fs.mkdtempSync(path.join(os.tmpdir(), 'onedrive-pics-')); const f = userFolders({ home, shellValues: new Map([...shell, ['My Pictures', pics]]) });
    for (const said of ['Pictures', 'my pictures folder', 'Bilder', 'meine Bilder', 'Bilder-Ordner']) expect(resolveUserFolderAlias(said, f, home), said).toBe(fs.realpathSync.native(pics));
    expect(resolveUserFolderAlias('Dokumente', f, home)).toBe(f.Documents); expect(resolveUserFolderAlias('den Schreibtisch', f, home)).toBe(f.Desktop);
    expect(SEARCHED_BY_DEFAULT).not.toContain('Pictures');
    expect(resolveUserFolderAlias('Bilder von Oma', f, home)).toBe('Bilder von Oma');
  });

  it('a new file for <home>\\Documents goes to the moved folder, also when an empty one was left behind', () => {
    const old = path.join(home, 'Documents');
    expect(resolveSaveFolder(path.join(old, 'Bills'), folders, home)).toBe(path.join(folders.Documents!, 'Bills')); expect(fs.existsSync(old)).toBe(false);
    fs.mkdirSync(old); try { expect(resolveSaveFolder(old, folders, home)).toBe(folders.Documents); } finally { fs.rmdirSync(old); }
    expect(resolveSaveFolder('Dokumente', folders, home)).toBe(folders.Documents);
    for (const p of ['D:\\Work\\Documents', path.join(home, 'Projects'), home]) expect(resolveSaveFolder(p, folders, home), p).toBe(path.resolve(p));
    expect(resolveSaveFolder('orders', folders, home)).toBe('orders');
  });

  it('leaves ordinary paths alone', () => {
    // A folder of that name in the selected folder is meant first, unless the person says "my".
    const project = path.join(home, 'project'); fs.mkdirSync(path.join(project, 'Downloads'), { recursive: true });
    expect(resolveUserFolderAlias('downloads', folders, home, project)).toBe('downloads');
    expect(resolveSaveFolder('downloads', folders, home, project)).toBe('downloads');
    expect(resolveUserFolderAlias('my downloads', folders, home, project)).toBe(folders.Downloads);
    expect(resolveUserFolderAlias('Documents', folders, home, project)).toBe(folders.Documents);
    expect(resolveUserFolderAlias('D:\\Work\\Downloads', folders, home)).toBe('D:\\Work\\Downloads');
    expect(resolveUserFolderAlias('notes.md', folders, home)).toBe('notes.md');
  });

  it('parses reg query output', () => {
    const out = 'HKEY_CURRENT_USER\\...\\User Shell Folders\r\n    Personal    REG_EXPAND_SZ    %USERPROFILE%\\Documents\r\n    Desktop    REG_SZ    D:\\Desk\r\n';
    const m = parseRegQuery(out);
    expect(m.get('Personal')).toBe('%USERPROFILE%\\Documents');
    expect(m.get('Desktop')).toBe('D:\\Desk');
  });
});
