/**
 * What a real headless browser says about the contrast of small pages. Opt-in: PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { unreadableOnPage } from '../runtime/pageContrast';
import { checkWebArtifact, formatWebArtifactReport, parseWebChecks } from '../runtime/webArtifactCheck';

const live = process.env.PANDESH_LIVE_BROWSER === '1' && resolveHostBrowserBin() !== null;
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-contrast-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
const seen = async (body: string, css = '') => {
  const found = await unreadableOnPage(`<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`);
  expect(found).not.toBeNull();
  return found!;
};

describe.skipIf(!live)('contrast in a real browser', () => {
  it('names a text just under the limit and not one just above it', async () => {
    const found = await seen('<p id="under">Opening hours</p><p id="above">Opening hours</p>', '#under{color:#959595}#above{color:#949494}');
    expect(found).toEqual([{ selector: '#under', text: 'Opening hours', color: '#959595', background: '#ffffff', contrast: 2.99 }]);
  }, 60_000);

  it('adds up half-transparent layers and opacity', async () => {
    const found = await seen(`
      <div class="night"><div class="glass"><button id="pale">Start</button><span id="fine">Score 0</span></div></div>
      <div class="faded"><p id="weak">Rules of the game</p></div>`, `
      .night{background:#000;padding:20px}.glass{background:rgba(255,255,255,.9);padding:20px}
      #pale{background:rgba(255,255,255,.5);color:#fff;border:0}#fine{color:#222}
      .faded{opacity:.3}`);
    expect(found.map((t) => t.selector)).toEqual(['#pale', '#weak']);
    expect(found[0]).toMatchObject({ color: '#ffffff', background: '#f2f2f2' });
    expect(found[1]).toMatchObject({ color: '#b3b3b3', background: '#ffffff' });
  }, 60_000);

  it('uses what is really behind the text, not its parent', async () => {
    const found = await seen(`
      <div class="card"><div class="panel"></div><b id="onPanel">Level 3</b></div>
      <div class="far"><b id="below">Far down</b></div>`, `
      body{background:#111;color:#fff;margin:0}.card{position:relative;height:80px;background:#111}
      .panel{position:absolute;inset:0;background:#fafafa;pointer-events:none}#onPanel{position:relative}
      .far{margin-top:3000px;background:#ffee88}`);
    expect(found.map((t) => t.selector)).toEqual(['#onPanel', '#below']);
  }, 60_000);

  it('reads modern colours, a dark page and text in fields', async () => {
    const found = await seen('<button id="a">Weiter</button><button id="b">Nochmal</button><input id="c" value="42"><input type="submit" id="d" value="Senden">', `
      body{background:oklch(0.2 0.02 260)} #a{background:oklch(0.9 0.1 100);color:color-mix(in srgb, white 90%, black)}
      #b{background:oklch(0.9 0.1 100);color:#111} #c{background:#fff;color:#eee} #d{background:#0a0;color:#0c0;border:0}`);
    expect(found.map((t) => t.selector)).toEqual(['#a', '#c', '#d']);
  }, 60_000);

  it('does not judge pictures, gradients, outlines, hidden, covered, switched-off or fading text', async () => {
    const found = await seen(`
      <button class="g">Gradient</button><div class="pic"><b>On a picture</b></div><h1 class="glow">Glow</h1>
      <p style="display:none">hidden</p><p style="opacity:0">faded</p><p style="color:transparent">secret</p>
      <button disabled class="off">Off</button><p class="fade">Coming</p><span class="emoji">🎲</span>
      <canvas id="c" width="200" height="40"></canvas><b class="onCanvas">Score</b><h2 class="clip">Rainbow</h2>
      <div class="modalled"><b class="under">Under the box</b><div class="box"></div></div>`, `
      *{color:#eee}.g{background:linear-gradient(#fff,#ddd)}.pic{background:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)}
      .glow{text-shadow:0 0 4px #000}.off{background:#fff}.fade{animation:f 20s}@keyframes f{from{opacity:0}to{opacity:1}}
      #c{position:absolute}.onCanvas{position:relative}.clip{background:linear-gradient(red,blue);-webkit-background-clip:text;color:transparent}
      .modalled{position:relative;height:40px}.box{position:absolute;inset:0;background:#333}`);
    expect(found).toEqual([]);
  }, 60_000);

  it('looks below the edge of the window too', async () => {
    const found = await seen('<p>quiet</p><div style="height:4000px"></div><p style="color:#ddd" id="end">The end</p>');
    expect(found.map((t) => t.selector)).toEqual(['#end']);
  }, 60_000);

  it('NaN where a price belongs fails the page, also when it comes only after a click; code that shows the word does not', async () => {
    fs.writeFileSync(path.join(ws, 'shop.html'), `<!doctype html><button id="chf">CHF</button><ul><li id="tea">Green tea 4.50 EUR</li></ul><pre>x = NaN</pre><p>Null Zucker</p>
      <script>chf.onclick = () => { tea.textContent = 'Green tea ' + (undefined * 2).toFixed(2) + ' CHF'; };</script>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: 'shop.html', checks: parseWebChecks([{ name: 'opens', steps: [], expect: [{ locator: { css: '#tea' }, textIncludes: 'Green tea' }] }]) });
    expect(r.brokenValues).toEqual([{ selector: '#tea', text: 'Green tea NaN CHF' }]); expect(r.passed).toBe(false);
    expect(formatWebArtifactReport(r)).toMatch(/^FAILED[\s\S]*#tea shows "Green tea NaN CHF"/);
  }, 60_000);

  it('a working page stays a working page, and an end screen is looked at too', async () => {
    fs.writeFileSync(path.join(ws, 'counter.html'), `<!doctype html><style>#over{display:none;background:#fd0;color:#fff}</style>
      <button id="add">Add</button><output id="n">0</output><div id="over">You won</div>
      <script>let n = 0; add.onclick = () => { document.getElementById('n').textContent = ++n; over.style.display = 'block'; };</script>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: 'counter.html', checks: parseWebChecks([
      { name: 'counts', steps: [{ action: 'click', locator: { css: '#add' } }], expect: [{ locator: { css: '#n' }, textIncludes: '1' }] },
    ]) });
    expect(r.passed).toBe(true);
    expect(r.unreadable).toEqual([expect.objectContaining({ selector: '#over', text: 'You won', color: '#ffffff', background: '#ffdd00' })]);
  }, 60_000);
});
