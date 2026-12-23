/**
 * The scripts that read a page, in a real headless browser on local test pages (no internet). Opt-in like the other live tests:
 * PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { evaluate, withInspectedPage } from '../runtime/browserInspection';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { PAGE_READ_SCRIPT, SCREEN_READ_SCRIPT, scrollScript } from '../runtime/pageReading';

const bin = resolveHostBrowserBin();
const live = process.env.PANDESH_LIVE_BROWSER === '1' && bin !== null;
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-page-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));

const PARAGRAPHS = Array.from({ length: 200 }, (_, i) => `<h2>Section ${i + 1}</h2><p>The machine in hall ${i + 1} was serviced. Its <b>bearings</b> are fine,<br>and the oil was changed.</p>`).join('');
const FACT = 'The warranty of the gearbox lasts 37 months.';

type Page = { text: string; textTotal?: number; links: Array<{ text: string }> };
type Screen = { text: string; top: number; bottom: number; height: number };
async function open<T>(name: string, html: string, fn: (run: (script: string) => Promise<unknown>) => Promise<T>): Promise<T> {
  fs.writeFileSync(path.join(ws, name), `<!doctype html><meta charset="utf-8"><title>Manual</title>${html}`);
  return withInspectedPage({ workspaceRoot: ws, relativePath: name, outputDir: path.join(ws, '.tmp'), browserBin: bin!, viewportWidth: 1280, viewportHeight: 900, steps: [] } as never, undefined, (cdp, sessionId) => fn((script) => evaluate(cdp, sessionId, script)));
}

describe.skipIf(!live)('reading a page', () => {
  it('reads the whole text, line by line', async () => {
    const page = await open('long.html', `<main>${PARAGRAPHS}<p>${FACT}</p></main>`, (run) => run(PAGE_READ_SCRIPT)) as Page;
    expect(page.text).toContain(FACT);
    expect(page.text).toContain('Section 1\nThe machine in hall 1 was serviced.');
    expect(page.textTotal).toBe(page.text.length);
  }, 60_000);

  it('after scrolling, reads what is on screen then: neither the top again nor what is still below', async () => {
    await open('scroll.html', `<main style="scroll-behavior:smooth">${PARAGRAPHS}<p>${FACT}</p></main>`, async (run) => {
      const top = await run(SCREEN_READ_SCRIPT) as Screen;
      expect(top.text).toMatch(/^Section 1\n/);
      await run(scrollScript('down'));
      const second = await run(SCREEN_READ_SCRIPT) as Screen;
      expect(second.text).not.toMatch(/Section 1\n/);
      expect(second.text).not.toContain(FACT);
      expect(second.text).toMatch(/are fine,\nand the oil was changed\./); // a line break is not lost
      expect(second.top).toBeGreaterThan(700);
      expect(second.height).toBeGreaterThan(5_000);
      for (let i = 0; i < 40; i += 1) await run(scrollScript('down'));
      const end = await run(SCREEN_READ_SCRIPT) as Screen;
      expect(end.text).toContain(FACT);
      expect(end.bottom).toBeGreaterThanOrEqual(end.height - 2);
      await run(scrollScript('up'));
      expect((await run(SCREEN_READ_SCRIPT) as Screen).top).toBeLessThan(end.top);
    });
  }, 60_000);

  it('one very long text shows only the lines on screen', async () => {
    const words = Array.from({ length: 6_000 }, (_, i) => `word${i}`).join(' ');
    await open('one.html', `<main><p>${words}</p></main>`, async (run) => {
      await run(scrollScript('down'));
      const s = await run(SCREEN_READ_SCRIPT) as Screen;
      expect(s.text).not.toContain('word0 ');
      expect(s.text).not.toContain('word5999');
      expect(s.text.length).toBeGreaterThan(1_000);
      expect(s.text.length).toBeLessThan(words.length / 2);
    });
  }, 60_000);

  it('a page that scrolls inside a panel is scrolled there', async () => {
    await open('panel.html', `<body style="margin:0;height:100vh;overflow:hidden"><main id="p" style="height:600px;overflow-y:auto">${PARAGRAPHS}</main></body>`, async (run) => {
      await run(scrollScript('down'));
      const s = await run(SCREEN_READ_SCRIPT) as Screen;
      expect(s.top).toBeGreaterThan(400);
      expect(s.text).not.toMatch(/Section 1\n/);
      expect(s.text).toMatch(/Section \d+\n/);
    });
  }, 60_000);

  it('leaves out what the page hides', async () => {
    const hidden = '<p style="display:none">HIDDEN-A</p><p style="visibility:hidden">HIDDEN-B</p><script>var HIDDENC = 1;</script>';
    const s = await open('hidden.html', `<main><p>Seen.</p>${hidden}</main>`, (run) => run(SCREEN_READ_SCRIPT)) as Screen;
    expect(s.text).toBe('Seen.');
  }, 60_000);
});
