import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ImageInspector } from '../runtime/localVisionInspector';
import { decodePng, encodePng, locateTarget, textRows, type Rgba } from '../runtime/visualTarget';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-line-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** An editor of 1000 x 690: a margin, and lines of "text" (short strokes) 17 px apart. Line 2 is the dark red one: "Jonas". */
const RED = [150, 0, 0]; const BLACK = [0, 0, 0];
function editor(): Rgba {
  const img: Rgba = { width: 1000, height: 690, data: Buffer.alloc(1000 * 690 * 4, 255) };
  const box = (x: number, y: number, w: number, h: number, c: number[]) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) for (let k = 0; k < 3; k++) img.data[(j * 1000 + i) * 4 + k] = c[k]; };
  box(40, 60, 2, 600, BLACK); // the margin
  [107, 124, 141].forEach((y, line) => { for (let n = 0; n < 15; n++) box(60 + n * 8, y, 4, 8, line === 1 ? RED : BLACK); });
  return img;
}
const shot = path.join(dir, 'w.png'); fs.writeFileSync(shot, encodePng(editor()));

/** Finds the red line, `off[n]` window pixels too low on its nth look; reads a strip by its colour. */
function finder(off: number[], says = (red: boolean) => (red ? 'Jonas 0170 2222' : 'Mia 0170 1111')) {
  const questions: string[] = [];
  const inspect: ImageInspector = async ({ path: file, question }) => {
    questions.push(question);
    const pic = decodePng(fs.readFileSync(file)); let n = 0; let sx = 0; let sy = 0; let minX = pic.width; let maxX = 0;
    for (let y = 0; y < pic.height; y++) for (let x = 0; x < pic.width; x++) { const i = (y * pic.width + x) * 4; if (pic.data[i] === 150 && pic.data[i + 1] === 0) { n++; sx += x; sy += y; minX = Math.min(minX, x); maxX = Math.max(maxX, x); } }
    if (/one line of text/.test(question)) return { ok: true, model: 'fake', text: JSON.stringify({ text: says(n > 0) }) };
    if (!n) return { ok: true, model: 'fake', text: '{"found": false, "what": "nothing"}' };
    // 120 px of text wide in the window: how much this picture is enlarged.
    const k = Math.max(1, (maxX - minX) / 116); const at = questions.length - 1;
    return { ok: true, model: 'fake', text: JSON.stringify({ found: true, x: (sx / n / pic.width) * 1000, y: ((sy / n + (off[at] ?? 0) * k) / pic.height) * 1000, what: 'Jonas 0170 2222' }) };
  };
  return { inspect, questions };
}

describe('a line of text', () => {
  it('is found as a row of its own, the margin is not', () => {
    expect(textRows(editor(), 120, 90, 170).map((r) => [r.top, r.bottom])).toEqual([[107, 114], [124, 131], [141, 148]]);
  });
  it('is placed when two looks differ by less than its height (live 2026-12-23: 13 px apart)', async () => {
    const r = await locateTarget({ shot, target: 'the line starting with Jonas', inspect: finder([0, -13, 0]).inspect, workDir: dir });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) { expect(r.y).toBeGreaterThanOrEqual(124); expect(r.y).toBeLessThanOrEqual(131); }
  });
  it('is read when the looks fall on two neighbouring lines: the asked words decide, whichever look was right', async () => {
    const f = finder([0, 0, 15]);
    const r = await locateTarget({ shot, target: 'die Zeile mit Jonas', inspect: f.inspect, workDir: dir });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) expect(Math.abs(r.y - 128)).toBeLessThanOrEqual(4);
    expect(f.questions.filter((q) => /one line of text/.test(q))).toHaveLength(2);
  });
  it('is refused when neither or both lines hold the words, when the looks are further apart, and for anything that is not text', async () => {
    const go = async (target: string, off: number[], says?: (red: boolean) => string) => (await locateTarget({ shot, target, inspect: finder(off, says).inspect, workDir: dir })).ok;
    expect(await go('the line with Jonas', [0, 0, 15], () => 'Mia 0170 1111')).toBe(false);
    expect(await go('the line with Jonas', [0, 0, 15], () => 'Jonas 0170 2222')).toBe(false);
    expect(await go('the line with Jonas', [0, 0, 48])).toBe(false);
    expect(await go('the red button', [0, 0, 15])).toBe(false);
  });
});
