/** A page that has to be built is opened as the build made it, or not called looked at. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildNote, needsWork, PageLooks, pageIsAtFault, pagesOfParts, pageToOpen, passes } from '../runtime/webCheckRounds';

const SOURCE = '<!doctype html><body><div id="root"></div><script type="module" src="/main.jsx"></script></body>';
const BUILT = '<!doctype html><body><div id="root"></div><script type="module" src="./assets/index-1.js"></script></body>';
let ws: string;
beforeEach(() => { ws = fs.mkdtempSync(path.join(os.tmpdir(), 'built-page-')); });
afterEach(() => { fs.rmSync(ws, { recursive: true, force: true }); });
/** Written at a time of its own, in seconds. */
const put = (name: string, text: string, at: number): string => { const f = path.join(ws, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); fs.utimesSync(f, at, at); return f; };
const looks = (written: string[]) => {
  const opened: string[] = []; const calls: never[] = [];
  const run = (async (i: { workspaceRoot: string; relativePath: string }) => { opened.push(path.relative(ws, path.join(i.workspaceRoot, i.relativePath)).replace(/\\/g, '/')); throw new Error('stop here'); }) as never;
  return { opened, calls, looks: new PageLooks({ root: ws, calls, written: () => written, record: () => undefined, run }) };
};

describe('a page that has to be built', () => {
  it('an ordinary page is opened as it is, also one with plain scripts', () => {
    expect(pageToOpen(put('a.html', '<p>x</p>', 10), [])).toMatchObject({ source: false, page: path.join(ws, 'a.html') });
    expect(pageToOpen(put('b.html', '<script type="module" src="game.js"></script>', 10), [])).toMatchObject({ source: false });
  });

  it('the build is opened when it is not older than the last change', async () => {
    const page = put('index.html', SOURCE, 10); const part = put('App.jsx', 'x', 20); const built = put('dist/index.html', BUILT, 30);
    expect(pageToOpen(page, [page, part])).toEqual({ source: true, page: built });
    const l = looks([page, part, built]); await l.looks.look();
    expect(l.opened).toEqual(['dist/index.html']); // once, though the source and the build were both written
  });

  it('without a build, or with an old one, nobody says that it was looked at', async () => {
    const page = put('index.html', SOURCE, 10); const part = put('App.jsx', 'x', 40);
    for (const older of [false, true]) {
      if (older) put('dist/index.html', BUILT, 30);
      const l = looks([page, part]); const [got] = await l.looks.look();
      expect(l.opened).toEqual([]); expect(l.calls).toEqual([]);
      expect(got.text).toMatch(older ? /^NOT LOOKED AT: .* older than your last change/ : /^NOT LOOKED AT: .* nothing was built/);
      expect(passes(got)).toBe(false); expect(needsWork(got)).toBe(true); // the model hears it and can build
      expect(await pageIsAtFault({ baseUrl: 'http://127.0.0.1:9', model: 'm' }, 'x', got)).toBe(false);
      expect(buildNote(got, false)).toMatch(/^\*\*Not looked at by Pandesh:\*\*/); expect(buildNote(got, false)).not.toMatch(/PASSED|not working/);
    }
  });

  it('a turn that changed only parts of the site changed the site', async () => {
    put('index.html', SOURCE, 10); const part = put('src/deep/Cart.tsx', 'x', 20); put('dist/index.html', BUILT, 30);
    expect(pagesOfParts(ws, [part])).toEqual([path.join(ws, 'index.html')]);
    const l = looks([part]); await l.looks.look(); expect(l.opened).toEqual(['dist/index.html']);
    // A script beside an ordinary page is not a part of a build, and neither is anything outside the folder.
    fs.rmSync(path.join(ws, 'index.html')); put('index.html', '<script src="a.js"></script>', 10);
    expect(pagesOfParts(ws, [put('a.js', 'x', 20), path.join(os.tmpdir(), 'other.jsx')])).toEqual([]);
  });
});
