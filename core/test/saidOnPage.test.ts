import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { notFromTheOrder, saidMessage, saidOnPage, sentencesOf, speaksForThem } from '../runtime/saidOnPage';
import { openingLines } from '../runtime/pageOpening';
import { checkWebArtifact } from '../runtime/webArtifactCheck';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { createPiHarness } from './support/piHarness';

const ORDER = 'Make a website for my flower shop "Rose & Thorn". We are at Mill Street 4, open Monday to Friday 8 to 17. Bouquets from 15 euros. People can order a bouquet for a day. Do not invent anything about us.';

let dir = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'said-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string): string => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

describe('what a page says in somebody’s name (29 Dec 2026: "every job is done by hand", and nobody had said so)', () => {
  it('names the sentences nobody gave, in the page and in its script, and leaves what the order says', () => {
    const files = [
      put('index.html', '<title>Rose &amp; Thorn</title><h1>Rose &amp; Thorn</h1><p>Family florists since 1987, loved by brides.</p><p>Mill Street 4, open Monday to Friday 8 to 17.</p><p>Bouquets from 15 euros.</p><script src="a.js"></script>'),
      put('a.js', "const el = document.querySelector('main section article'); // our growers deliver every morning\nel.textContent = 'Our growers deliver fresh stems every morning.'; show('Please choose a day for your bouquet.');"),
    ];
    const r = saidOnPage({ requestText: ORDER, files });
    expect(r?.said).toEqual(['Family florists since 1987, loved by brides.', 'Our growers deliver fresh stems every morning.']);
    expect(r?.books).toBe(false);
    expect(saidMessage(r!)).toContain('Family florists since 1987');
    expect(saidMessage(r!)).not.toContain('last step');
  });
  it('a page with nothing of its own says nothing', () => {
    expect(saidOnPage({ requestText: ORDER, files: [put('index.html', '<h1>Rose &amp; Thorn</h1><p>Bouquets from 15 euros. Mill Street 4.</p>')] })).toBeNull();
  });
  it('a page that takes bookings is walked to its end, also when its words are fine', () => {
    const r = saidOnPage({ requestText: ORDER, files: [put('index.html', '<h1>Rose &amp; Thorn</h1><input type="date">')] });
    expect(r).toMatchObject({ said: [], books: true });
    expect(saidMessage(r!)).toMatch(/today that has already passed/);
  });
  it('only where the words are somebody’s own: a story, a game and a page about anything are left free', () => {
    expect(speaksForThem(ORDER)).toBe(true);
    expect(speaksForThem('Bau eine Webseite für meine kleine Bäckerei')).toBe(true);
    expect(speaksForThem('Baue die Seite und erfinde nichts')).toBe(true);
    expect(speaksForThem('Make a page about volcanoes for children')).toBe(false);
    expect(speaksForThem('Make a demo page for an imaginary shop')).toBe(false);
    expect(speaksForThem('Make a snake game for my school')).toBe(false);
    expect(saidOnPage({ requestText: 'Make a page about volcanoes', files: [put('index.html', '<p>Lava reaches surprising temperatures underground.</p>')] })).toBeNull();
  });
  it('a page that writes its apostrophes and umlauts as entities still shows what it says', () => {
    const r = saidOnPage({ requestText: ORDER, files: [put('index.html', '<h1>Rose &amp; Thorn</h1><p>Wir binden f&uuml;r Sie jeden Strau&#223; von Hand &check; und liefern frisch&#x2019; nach Hause.</p>')] });
    expect(r?.said).toEqual(['Wir binden für Sie jeden Strauß von Hand und liefern frisch’ nach Hause.']);
  });
  it('code is no sentence, and a hint how to go on is no claim', () => {
    expect(sentencesOf("a.querySelector('input:not([disabled]), select, textarea'); b('we ship within two days');", 'js')).toEqual(['we ship within two days']);
    expect(notFromTheOrder(['Please choose another convenient weekday.', 'Handmade ribbons included always.'], ORDER)).toEqual(['Handmade ribbons included always.']);
  });
});

describe('how a page opens', () => {
  it('is said only where something is wrong', () => {
    expect(openingLines({ scrolled: 0, empty: '' })).toEqual([]);
    expect(openingLines(null)).toEqual([]);
    expect(openingLines({ scrolled: 1373, empty: 'right' }).join('\n')).toMatch(/1373 pixels[\s\S]*right half/);
  });
});

describe('in a turn', () => {
  it('the page is laid before its maker once, and the second answer counts', async () => {
    const page = (p: string) => ({ tool: { name: 'write_file', args: { filePath: 'index.html', content: `<!doctype html><html><head><title>Rose &amp; Thorn</title></head><body><h1>Rose &amp; Thorn</h1>${p}<p>Bouquets from 15 euros.</p></body></html>` } } });
    let step = 0; let asked = 0;
    const h = await createPiHarness({ answer: 'approve', script: (call) => {
      if (!call.tools.length) return { text: 'GOOD' };
      if (JSON.stringify(call.messages.at(-1)).includes('words that are not from the request')) { asked += 1; return page(''); }
      step += 1; return step === 1 ? page('<p>Family florists since 1987, loved by brides.</p>') : { text: asked ? 'The page is ready; I took out one sentence.' : 'The page is ready.' };
    } });
    try {
      const t = await h.run(ORDER.replace(' People can order a bouquet for a day.', ''));
      expect(asked).toBe(1); expect(t.reply).toContain('I took out one sentence'); expect(fs.readFileSync(path.join(h.workspace, 'index.html'), 'utf8')).not.toContain('1987');
    } finally { await h.close(); }
  }, 110_000);
});

/** Opt-in: PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk. */
const live = process.env.PANDESH_LIVE_BROWSER === '1' && resolveHostBrowserBin() !== null;
describe.skipIf(!live)('how a page opens, in a real browser', () => {
  const measured = async (body: string): Promise<string> => {
    put('index.html', `<!doctype html><html><body style="margin:0">${body}<section style="padding-top:900px;height:600px"><h2>More</h2></section></body></html>`);
    return ((await checkWebArtifact({ workspaceRoot: dir, relativePath: 'index.html' })).behindBoxes ?? []).join('\n');
  };
  const half = '<div style="padding:60px 120px"><h1>Shop</h1><p style="width:400px">What we do and where we are to be found in town.</p><button onclick="this.textContent=1">Order</button>';
  it('names one that jumps to its form and one with an empty half, and is silent about one that is as it should be', async () => {
    expect(await measured('<h1>Top</h1><section style="height:1400px"></section><h3 id="s" tabindex="-1">Step 1</h3><script>document.getElementById("s").focus()</script>')).toMatch(/does not open at its top/);
    expect(await measured(`${half}</div>`)).toMatch(/the right half of the first view is empty/);
    // A drawing is rightly hidden from a screen reader; the eye sees it.
    expect(await measured(`${half}<div aria-hidden="true" style="position:absolute;left:800px;top:80px"><svg width="300" height="300"><circle cx="150" cy="150" r="140"/></svg></div></div>`)).toBe('');
    expect(await measured('<div style="text-align:center"><h1>Shop</h1><p>What we do</p><button onclick="this.textContent=1">Order</button></div>')).toBe('');
  }, 120_000);
});
