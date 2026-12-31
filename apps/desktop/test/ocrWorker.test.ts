import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { boxesIn, decode, dictOf, inOrder, readPicture, readPng, smallestRect, turned, unsureIn } from '../scripts/ocr-worker.mjs';

function png(w: number, h: number, type: number, rows: number[][], extra: Array<[string, Buffer]> = []): Buffer {
  const chunk = (name: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(name, 'latin1'), data, Buffer.alloc(4)]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = type;
  return Buffer.concat([Buffer.alloc(8), chunk('IHDR', head), ...extra.map(([n, d]) => chunk(n, d)), chunk('IDAT', zlib.deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))]);
}
const item = (text: string, x: number, y: number, w: number, h = 20, angle = 0) => ({ text, cx: x + w / 2, cy: y, w, h, angle });

describe('the page reader (PP-OCRv6 worker)', () => {
  it('opens pictures with every row filter, a palette and see-through parts', () => {
    // Rows: none, left, up, average, Paeth; the values below are what each filter leaves.
    const p = readPng(png(2, 5, 0, [[0, 10, 20], [1, 10, 10], [2, 5, 5], [3, 10, 10], [4, 1, 1]]));
    expect([p.w, p.h]).toEqual([2, 5]); expect([...p.data].filter((_, i) => i % 3 === 0)).toEqual([10, 20, 10, 20, 15, 25, 17, 31, 18, 32]);
    expect([...readPng(png(2, 1, 3, [[0, 1, 0]], [['PLTE', Buffer.from([1, 2, 3, 9, 8, 7])]])).data]).toEqual([9, 8, 7, 1, 2, 3]);
    expect([...readPng(png(1, 1, 6, [[0, 0, 0, 0, 0]])).data]).toEqual([255, 255, 255]);
    expect(() => readPng(png(1, 1, 5, [[0, 0]]))).toThrow('unsupported');
    expect([...readPicture(Buffer.concat([Buffer.from('P6\n2 1\n255\n'), Buffer.from([1, 2, 3, 4, 5, 6])])).data]).toEqual([1, 2, 3, 4, 5, 6]); expect(() => readPicture(Buffer.from('P6\n2 1\n255\nab'))).toThrow('unsupported');
  });
  it('turns a page by a quarter', () => { const t = turned({ w: 2, h: 1, data: new Uint8Array([1, 1, 1, 2, 2, 2]) }); expect([t.w, t.h, ...t.data]).toEqual([1, 2, 1, 1, 1, 2, 2, 2]); });
  it('finds a line of text, straight or crooked, and leaves specks out', () => {
    const w = 200; const h = 100; const map = new Float32Array(w * h); for (let x = 20; x < 180; x += 1) for (let y = 0; y < 10; y += 1) map[(30 + y + Math.round(x * 0.1)) * w + x] = 0.9; map[5 * w + 5] = 0.9;
    const b = boxesIn(map, w, h); expect(b).toHaveLength(1); expect(b[0].angle).toBeCloseTo(0.1, 1); expect(b[0].w).toBeGreaterThan(160); expect(b[0].h).toBeLessThan(35);
    const r = smallestRect([[0, 0], [0, 50], [10, 50], [10, 0]])!; expect(r.h).toBeGreaterThan(r.w); expect(r.angle).toBeCloseTo(0);
  });
  it('writes what the model saw and names the figures it was not sure of', () => {
    const dict = ['1', ',', '6']; const steps = [[1, 0.99], [1, 0.9], [0, 0.9], [2, 0.6], [3, 0.98], [4, 0.9], [1, 0.99], [0, 0.9], [1, 0.97]]; const probs = new Float32Array(steps.length * 5); steps.forEach(([k, p], i) => { probs[i * 5 + k!] = p!; });
    const r = decode(probs, steps.length, 5, dict); expect(r.text).toBe('1,6 11'); expect(unsureIn(r.text, r.sure)).toEqual(['1,6']);
    expect(dictOf("PostProcess:\n  character_dict:\n  - '!'\n  - ''''\n  - \"\\u00e4\"\n  - ß\n  - '#'\nOther: 1")).toEqual(['!', "'", 'ä', 'ß', '#']);
  });
  it('keeps an amount on the line of what it belongs to, also on a crooked page, and reads two columns one after the other', () => {
    expect(inOrder([item('38,75 €', 900, 101, 90), item('Dachrinne', 100, 100, 160), item('Summe', 100, 140, 90), item('GmbH', 265, 99, 60)], 1200)).toBe('Dachrinne GmbH   38,75 €\nSumme');
    const a = 0.05; const crooked = [item('Druck', 100, 100, 120), item('1,6 bar', 900, 100, 120), item('CO', 100, 130, 120), item('17 ppm', 900, 130, 120)].map((i) => ({ ...i, cx: i.cx * Math.cos(a) - i.cy * Math.sin(a), cy: i.cx * Math.sin(a) + i.cy * Math.cos(a), angle: a }));
    expect(inOrder(crooked, 1200)).toBe('Druck   1,6 bar\nCO   17 ppm');
    const two = Array.from({ length: 9 }, (_, i) => [item(`links ${i}`, 80, 200 + i * 30, 480), item(`rechts ${i}`, 640, 200 + i * 30, 480)]).flat(); const out = inOrder([item('Titel', 80, 100, 900), ...two], 1200).split('\n');
    expect(out[0]).toBe('Titel'); expect(out[9]).toBe('links 8'); expect(out[10]).toBe('rechts 0'); expect(inOrder([], 100)).toBe('');
  });
});
