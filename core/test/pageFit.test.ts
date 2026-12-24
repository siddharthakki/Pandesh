import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fitLine, misfitsIn } from '../runtime/pageFit';
import { checkWebArtifact } from '../runtime/webArtifactCheck';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';

describe('what does not fit in the window, as a line of the report', () => {
  it('is written once and can be read back', () => {
    const found = ['"Next" is cut off at the bottom', 'a drawing fills only 40 % of its place (viewBox 400 x 300 in 200 x 380), the rest of it stays empty'];
    expect(misfitsIn(`VERIFIED: a.html\n${fitLine(found, 1280, 800)}\n- No buttons found.`)).toEqual(found);
    expect(fitLine([], 1280, 800)).toBe(''); expect(misfitsIn('- No buttons found.')).toEqual([]);
  });
});

/** Opt-in: PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk. */
const live = process.env.PANDESH_LIVE_BROWSER === '1' && resolveHostBrowserBin() !== null;
describe.skipIf(!live)('what does not fit in the window, in a real browser', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-fit-'));
  const seen = async (name: string, body: string, css: string) => {
    fs.writeFileSync(path.join(dir, name), `<!doctype html><html><head><style>*{margin:0;box-sizing:border-box}${css}</style></head><body>${body}</body></html>`);
    return (await checkWebArtifact({ workspaceRoot: dir, relativePath: name })).misfits ?? [];
  };
  const book = '<div class="book">story</div><button onclick="this.textContent=\'Again\'">Next page</button><p class="n">12 above</p>';
  it('names a button at the edge and one below it, when nobody can scroll there', async () => {
    const cut = await seen('cut.html', book, 'body{overflow:hidden}.book{height:780px}button{display:block;height:40px}.n{height:30px}');
    expect(cut.join('\n')).toMatch(/"Next page" is cut off at the bottom/); expect(cut.join('\n')).toMatch(/"12 above" is below the window/);
  }, 60_000);
  it('is silent when it fits, when the page scrolls, and about a drawer that waits outside', async () => {
    expect(await seen('fits.html', book, 'body{overflow:hidden}.book{height:600px}')).toEqual([]);
    expect(await seen('long.html', book, '.book{height:2000px}')).toEqual([]);
    expect(await seen('drawer.html', `${book}<div class="d">Settings menu</div>`, 'body{overflow:hidden}.book{height:600px}.d{position:fixed;left:0;right:0;bottom:-200px;height:200px}')).toEqual([]);
  }, 90_000);
  it('says when a drawing leaves most of its place empty', async () => {
    const svg = (keep: string) => `<div class="c"><svg viewBox="0 0 400 300" ${keep}><rect width="400" height="300" fill="teal"/></svg></div>`;
    const css = '.c{width:300px;height:600px}svg{width:100%;height:100%}';
    expect((await seen('small.html', svg('preserveAspectRatio="xMidYMax meet"'), css)).join()).toMatch(/a drawing fills only 38 % of its place/);
    expect(await seen('full.html', svg('preserveAspectRatio="xMidYMid slice"'), css)).toEqual([]);
  }, 60_000);
});
