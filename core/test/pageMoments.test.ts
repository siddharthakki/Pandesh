/** A drawn page is seen at several moments and behind its buttons. The browser part is opt-in: PANDESH_LIVE_BROWSER=1. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { momentsOf, ScriptErrors, timesFor, nextButton, screenKey, sheetOf, sheetQuestion, writeSheets, type Moment } from '../runtime/pageMoments';
import { decodePng, type Rgba } from '../runtime/visualTarget';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-moments-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
const plain = (v: number): Rgba => ({ width: 128, height: 80, data: Buffer.alloc(128 * 80 * 4, v) });
const moment = (when: string, v = 100): Moment => ({ when, text: when, picture: plain(v) });

describe('the moments of a page', () => {
  it('a score or a clock makes no new page, and the button pressed least comes next', () => {
    expect(screenKey('Score: 12 Time 0:45')).toBe(screenKey('Score: 7 Time 1:02'));
    const screen = { text: 'Hello', buttons: ['Left', 'Right'] }; const pressed = new Map<string, number>();
    expect(nextButton(screen, pressed)).toBe(0); pressed.set('Hello|Left', 1); expect(nextButton(screen, pressed)).toBe(1);
    pressed.set('Hello|Right', 2); pressed.set('Hello|Left', 2); expect(nextButton(screen, pressed)).toBeNull();
    expect(nextButton({ text: 'x', buttons: [] }, pressed)).toBeNull();
    // A book: every page has Back and Next, and what lies behind Back was seen already.
    for (const back of ['← Back', 'Zurück', 'Previous page', '◀']) { expect(nextButton({ text: 'page 2', buttons: [back, 'Next →'] }, new Map())).toBe(1); expect(nextButton({ text: 'the end', buttons: [back] }, new Map())).toBeNull(); }
    expect(nextButton({ text: 'shop', buttons: ['Back to the garden', 'Go'] }, new Map())).toBe(0);
  });
  it('sheets: six to a sheet, each with its number, none for a single moment', () => {
    const s = sheetOf([plain(50), plain(90), plain(130)]); expect([s.width, s.height]).toEqual([64 * 2 + 8, 40 * 2 + 8]);
    expect([...s.data.subarray(0, 3)]).toEqual([255, 220, 0]); // the field of the number
    expect(writeSheets(ws, 'a.html', [moment('start')])).toEqual([]);
    const sheets = writeSheets(ws, 'a.html', Array.from({ length: 8 }, (_, i) => moment(`m${i}`)));
    expect(sheets.map((x) => x.moments.length)).toEqual([6, 2]); expect(decodePng(fs.readFileSync(sheets[0].file)).width).toBe(136); expect(decodePng(fs.readFileSync(sheets[0].close!.file)).width).toBe(128);
    expect(sheetQuestion('a story', 'a.html', sheets[1])).toMatch(/2 numbered moments of a\.html[\s\S]*1: m6\. The page says: "m6"\n2: m7/);
  });
  it('a script error is said once, with how often and where; without one nothing is said', () => {
    const e = new ScriptErrors(); expect(e.lines()).toEqual([]);
    const thrown = (description: string, line: number, functionName = '') => ({ exceptionDetails: { exception: { description: `${description}\n    at x` }, stackTrace: { callFrames: [{ functionName, lineNumber: line }] } } });
    for (let i = 0; i < 556; i++) e.add(thrown("TypeError: Cannot read properties of undefined (reading 'x')", 411, 'animate')); e.add(thrown('ReferenceError: boat is not defined', 9));
    expect(e.lines()).toEqual(["the script stops with an error again and again (556 times): TypeError: Cannot read properties of undefined (reading 'x') (line 412, in animate). What stands after that line does not run", 'the script stops with an error: ReferenceError: boat is not defined (line 10). What stands after that line does not run']);
    const lib = new ScriptErrors(); lib.add({ exceptionDetails: { exception: { description: 'TypeError: x' }, stackTrace: { callFrames: [{ functionName: 'copy', lineNumber: 0, url: 'http://127.0.0.1:1/three.js' }, { functionName: 'moveBoat', lineNumber: 87, url: 'http://127.0.0.1:1/bar.html' }] } } });
    expect(lib.lines()[0]).toContain('(line 88, in moveBoat)');
    for (const odd of [{}, { exceptionDetails: { text: 'Uncaught' } }, { exceptionDetails: { exception: { value: 'stop' } } }]) expect(() => e.add(odd)).not.toThrow();
  });
  it('a film is looked at from its title to after its end, and what comes every ten seconds twice', () => {
    const film = timesFor('a little silent film, about one minute long, text cards between the scenes'); expect(film).toHaveLength(12); expect(film[0]).toBe(1_500); expect(film.at(-1)).toBe(72_000);
    expect(timesFor('an animation of 45 seconds').at(-1)).toBe(54_000);
    const show = timesFor('fireworks, about every 10 seconds many rockets write 2027'); expect(show).toHaveLength(12); expect(show.at(-1)).toBe(24_000);
    for (const t of ['a 3d scene of a village', 'an animation that starts after 30 seconds', 'an animated card, no longer than a minute to load', 'a clock that ticks every second']) expect(timesFor(t), t).toHaveLength(6);
  });
  it.skipIf(process.env.PANDESH_LIVE_BROWSER !== '1' || !resolveHostBrowserBin())('walks through a story in a real browser, past a box that waits, without the internet', async () => {
    fs.writeFileSync(path.join(ws, 'story.html'), `<!doctype html><html><body><h1 id="t"></h1><div id="b"></div><img src="https://example.com/x.png"><script>
      const P = { start: ['At the tower', { Ring: 'bell', Climb: 'roof' }], bell: ['The bell rings', { Go: 'end1' }], roof: ['On the roof', { Jump: 'end2' }], end1: ['THE END one', { Again: 'start' }], end2: ['THE END two', { Again: 'start' }] };
      const show = (k) => { document.body.style.background = { start: '#fff', bell: '#fa0', roof: '#0af', end1: '#0a0', end2: '#a0a' }[k]; t.textContent = P[k][0]; b.innerHTML = ''; for (const [n, to] of Object.entries(P[k][1])) { const x = document.createElement('button'); x.textContent = n; x.onclick = () => { if (n === 'Ring') alert('ding'); show(to); }; b.append(x); } };
      show('start');</script></body></html>`);
    const m = await momentsOf({ workspaceRoot: ws, relativePath: 'story.html', times: [300] });
    expect(m.map((x) => x.when)).toEqual(['0 s after opening', 'after pressing "Ring"', 'after pressing "Go"', 'after pressing "Climb"', 'after pressing "Jump"']);
    expect(m[4].text).toContain('THE END two'); expect(m[0].picture.width).toBe(1280);
  }, 60_000);
  it.skipIf(process.env.PANDESH_LIVE_BROWSER !== '1' || !resolveHostBrowserBin())('a button that cannot be seen yet is not read out and not pressed', async () => {
    fs.writeFileSync(path.join(ws, 'end.html'), '<!doctype html><h1>The film</h1><button style="opacity:0">SEE IT AGAIN</button><script>setTimeout(()=>{document.querySelector("button").style.opacity=1},9000)</script>');
    const m = await momentsOf({ workspaceRoot: ws, relativePath: 'end.html', times: [1_000, 12_000] });
    expect(m[0].text).toBe('The film'); expect(m[1].text).toBe('The film SEE IT AGAIN');
  }, 60_000);
});
