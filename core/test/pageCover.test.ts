/** A figure behind the box with the words is no figure. The browser part is opt-in: PANDESH_LIVE_BROWSER=1. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { coverLines, coversIn } from '../runtime/pageCover';
import { momentsOf } from '../runtime/pageMoments';
import { checkWebArtifact } from '../runtime/webArtifactCheck';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-cover-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
const live = process.env.PANDESH_LIVE_BROWSER === '1' && resolveHostBrowserBin() !== null;

const dragon = '<g id="dragon" fill="green"><circle cx="640" cy="560" r="90"/><circle cx="640" cy="450" r="55"/><circle cx="620" cy="440" r="8" fill="#fff"/><circle cx="660" cy="440" r="8" fill="#fff"/><path d="M560 600 l-80 40 l90 10z"/></g>';
const page = (box: string) => `<!doctype html><meta charset="utf-8"><title>Book</title><style>body{margin:0;overflow:hidden}svg{position:absolute;inset:0;width:100vw;height:100vh}.words{position:absolute;background:rgba(255,255,255,.92);padding:20px;font:24px sans-serif;${box}}</style>
<svg viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#bde"/>${dragon}</svg><div class="words">A dragon small and green was he,<br>as shy as only dragons be.</div>
<div class="words" style="opacity:0;left:0;top:0;width:100%;height:100%">A page that is not turned to yet and cannot be seen.</div>`;

describe('figures behind a box of text', () => {
  it('one figure behind the box on many pages is one fault', () => {
    const c = (what: string, part: number) => ({ what, by: 'In a cosy green valley', part });
    const lines = coverLines([{ when: 'a', covers: [c('dragon', 98)] }, { when: 'b', covers: [c('dragon', 70), c('friends', 40)] }, { when: 'c', covers: [] }]);
    expect(lines).toHaveLength(2); expect(lines[0]).toMatch(/^"dragon" is drawn, but 70 to 98 % of it is behind the box with the words "In a cosy green valley…" \(in 2 of the 3 moments/);
    expect(coverLines([{ when: '', covers: [c('dragon', 98)] }])[0]).not.toMatch(/moments/);
    expect(coversIn([{ what: 'x', part: 0 }, null, 'y', { what: 'dragon', by: 'z', part: 50 }])).toEqual([{ what: 'dragon', by: 'z', part: 50 }]); expect(coversIn('no')).toEqual([]);
  });
  it.runIf(live)('is measured in the page itself, and a box beside the figure is fine', async () => {
    fs.writeFileSync(path.join(ws, 'over.html'), page('left:340px;top:380px;width:600px;height:260px')); fs.writeFileSync(path.join(ws, 'beside.html'), page('left:40px;top:40px;width:420px'));
    const over = await momentsOf({ workspaceRoot: ws, relativePath: 'over.html', times: [300] }); expect(over[0].hidden?.join()).toMatch(/"dragon" is drawn, but (?:9\d|100) % of it is behind the box with the words "A dragon small/);
    const beside = await momentsOf({ workspaceRoot: ws, relativePath: 'beside.html', times: [300] }); expect(beside[0].hidden).toBeUndefined();
  }, 60_000);
  it.runIf(live)('a drawn thing can be clicked in a check, and a button is found without its picture sign', async () => {
    fs.writeFileSync(path.join(ws, 'bug.html'), `<!doctype html><title>x</title><button id="b" onclick="this.textContent='called'">\u{1F426} Cuckoo</button><svg width="200" height="200"><g id="bug"><circle cx="50" cy="50" r="30" fill="red"/></g></svg><p id="s">hidden</p><script>document.querySelector('#bug').addEventListener('click',()=>{document.querySelector('#s').textContent='flown away'})</script>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: 'bug.html', checks: [
      { name: 'ladybird', steps: [{ action: 'click', locator: { css: '#bug' } }], expect: [{ textIncludes: 'flown away' }] },
      { name: 'cuckoo', steps: [{ action: 'click', locator: { text: 'Cuckoo' } }], expect: [{ textIncludes: 'called' }] },
    ] } as never);
    expect(r.checks.map((c: { name: string; passed: boolean; detail?: string }) => [c.name, c.passed])).toEqual([['ladybird', true], ['cuckoo', true]]);
  }, 60_000);
});
