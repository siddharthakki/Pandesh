/**
 * Finding a target in an app window by how it looks, with the local vision model (owner brief 2026-12-14: an
 * accessibility-plus-vision loop for controls UI Automation does not name, custom-drawn canvases and dialogs).
 *
 * The window capture comes from Cua Driver (get_window_state, window-local screenshot pixels, the same space its pixel
 * clicks use). The vision model only ever sees that window's own pixels and answers in 0-1000 coordinates of the picture
 * it was shown (Qwen4's native convention; measured 2026-12-14: asked for pixels it mixed the two, and small toolbar icons
 * came back ~40 % off on the first look). So the target is found in three bounded passes: the whole window, then a
 * crop around that first answer (where small things are larger), then the chosen point is marked on the crop and the
 * model is asked whether the mark sits on the target. Any "no" or unreadable answer is a refusal, never a guess.
 *
 * Everything here is local: the picture goes only to the ImageInspector (loopback endpoints only), and the PNG helpers
 * are plain zlib code so no image library or service is involved.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import type { ImageInspector } from './localVisionInspector';

export interface Rgba { width: number; height: number; data: Buffer }

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Decodes an 8-bit, non-interlaced PNG (grey, RGB, grey+alpha or RGBA) to RGBA. Throws on anything else. */
export function decodePng(buf: Buffer): Rgba {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
  let off = 8; let width = 0; let height = 0; let colorType = 0; let depth = 0; let interlace = 0;
  const idat: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); depth = body[8]; colorType = body[9]; interlace = body[12]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (depth !== 8 || !channels || interlace !== 0 || !width || !height) throw new Error(`unsupported PNG (depth ${depth}, colour type ${colorType}, interlace ${interlace})`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = px.subarray(y * stride, (y + 1) * stride);
    const prev = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= channels ? prev[i - channels] : 0;
      let v = src[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: px };
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const g = px[j];
    data[i * 4] = channels >= 3 ? px[j] : g; data[i * 4 + 1] = channels >= 3 ? px[j + 1] : g; data[i * 4 + 2] = channels >= 3 ? px[j + 2] : g;
    data[i * 4 + 3] = channels === 4 ? px[j + 3] : channels === 2 ? px[j + 1] : 255;
  }
  return { width, height, data };
}

/** RGBA to a PNG file's bytes. */
export function encodePng(img: Rgba): Buffer {
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) img.data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function cropImage(img: Rgba, x: number, y: number, w: number, h: number): Rgba {
  const x0 = Math.max(0, Math.min(img.width - 1, Math.round(x))); const y0 = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  const cw = Math.max(1, Math.min(img.width - x0, Math.round(w))); const ch = Math.max(1, Math.min(img.height - y0, Math.round(h)));
  const data = Buffer.alloc(cw * ch * 4);
  for (let r = 0; r < ch; r++) img.data.copy(data, r * cw * 4, ((y0 + r) * img.width + x0) * 4, ((y0 + r) * img.width + x0 + cw) * 4);
  return { width: cw, height: ch, data };
}

/** Box-filter shrink by a whole factor (the first look sees the whole window at a size the model handles). */
export function shrinkImage(img: Rgba, factor: number): Rgba {
  const f = Math.max(1, Math.floor(factor));
  if (f === 1) return img;
  const w = Math.max(1, Math.floor(img.width / f)); const h = Math.max(1, Math.floor(img.height / f));
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sum = [0, 0, 0, 0];
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) { const i = ((y * f + dy) * img.width + x * f + dx) * 4; for (let c = 0; c < 4; c++) sum[c] += img.data[i + c]; }
    for (let c = 0; c < 4; c++) data[(y * w + x) * 4 + c] = Math.round(sum[c] / (f * f));
  }
  return { width: w, height: h, data };
}

/** Nearest-neighbour enlargement by a whole factor (small icons become large enough to recognise). */
export function enlargeImage(img: Rgba, factor: number): Rgba {
  const k = Math.max(1, Math.floor(factor));
  if (k === 1) return img;
  const w = img.width * k; const h = img.height * k;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.data.copy(data, (y * w + x) * 4, ((Math.floor(y / k)) * img.width + Math.floor(x / k)) * 4, ((Math.floor(y / k)) * img.width + Math.floor(x / k)) * 4 + 4);
  return { width: w, height: h, data };
}

/** Share of pixels that differ clearly between two same-size pictures (null when the sizes differ), optionally within a box. */
export function changedFraction(a: Rgba, b: Rgba, box?: { x: number; y: number; w: number; h: number }): number | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const x0 = Math.max(0, Math.round(box?.x ?? 0)); const y0 = Math.max(0, Math.round(box?.y ?? 0));
  const x1 = Math.min(a.width, Math.round(box ? box.x + box.w : a.width)); const y1 = Math.min(a.height, Math.round(box ? box.y + box.h : a.height));
  let changed = 0; let total = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * a.width + x) * 4; total++;
    if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) > 24) changed++;
  }
  return total ? changed / total : 0;
}

/** The first JSON object in a model answer (it may wrap it in prose or a code fence). */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const s = text.replace(/```(?:json)?/gi, '');
  for (let start = s.indexOf('{'); start >= 0; start = s.indexOf('{', start + 1)) {
    let depth = 0;
    for (let i = start; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}' && --depth === 0) {
        const body = s.slice(start, i + 1);
        // Small slips the model makes in its JSON (run v1 2026-12-14: `"x": 156, y": 508`): a key missing a quote.
        for (const text of [body, body.replace(/([{,]\s*)"?([A-Za-z_][A-Za-z0-9_]*)"?\s*:/g, '$1"$2":')]) {
          try { const v = JSON.parse(text); if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* try the repaired text, then the next brace */ }
        }
        break;
      }
    }
  }
  return null;
}

const truthy = (v: unknown) => v === true || (typeof v === 'string' && /^(?:true|yes)$/i.test(v.trim()));

export type LocateResult =
  | { ok: true; x: number; y: number; what: string; model: string; passes: string[]; markFile: string }
  | { ok: false; reason: string; model?: string; passes: string[] };

export interface LocateOptions {
  /** The window capture (PNG) in the driver's window-local screenshot pixels. */
  shot: string;
  target: string;
  inspect: ImageInspector;
  /** Where the crops and the marked picture are written (crops are removed; the marked picture is kept as evidence). */
  workDir: string;
  stamp?: string;
}

const askPoint = (target: string, part: string) =>
  `${part} Find this in it: ${target}.${/part of/.test(part) ? ' (Where the description says the thing is in the whole window, that does not apply to this part: look for the thing itself.)' : ''}\nGive its centre as coordinates scaled to 0-1000 on BOTH axes of this picture (0,0 = top left corner, 1000,1000 = bottom right corner). Reply with ONLY one JSON object: {"found": true or false, "x": <0-1000>, "y": <0-1000>, "what": "<what is actually there, a few words, with any text it shows>"}. If it is not visible, reply {"found": false, "what": "<what you see instead>"}.`;

/** A copy with a red ring (white-edged) around x, y: evidence of where Pandesh clicked; never shown to the model. */
export function markPoint(img: Rgba, x: number, y: number, radius = 14): Rgba {
  const out: Rgba = { width: img.width, height: img.height, data: Buffer.from(img.data) };
  const put = (px: number, py: number, rgb: [number, number, number]) => {
    if (px < 0 || py < 0 || px >= out.width || py >= out.height) return;
    const i = (py * out.width + px) * 4; out.data[i] = rgb[0]; out.data[i + 1] = rgb[1]; out.data[i + 2] = rgb[2]; out.data[i + 3] = 255;
  };
  for (const [d, rgb] of [[-2, [255, 255, 255]], [2, [255, 255, 255]], [-1, [230, 0, 0]], [0, [230, 0, 0]], [1, [230, 0, 0]]] as Array<[number, [number, number, number]]>) {
    for (let a = 0; a < 720; a++) { const t = (a * Math.PI) / 360; put(Math.round(x + (radius + d) * Math.cos(t)), Math.round(y + (radius + d) * Math.sin(t)), rgb); }
  }
  return out;
}

/** A described line of text ("the line with Jonas", "die Zeile mit ..."): it is wide and low, so two looks can name two places on it. */
const LINE_OF_TEXT = /(?<!\p{L})(?:lines?|rows?|text|words?|paragraph|entry|number|zeilen?|reihe|wort|wörter|absatz|eintrag|nummer)(?!\p{L})/iu;
const LINE_FILLER = /^(?:the|a|an|of|in|on|at|with|that|which|and|to|line|lines|row|text|word|words|paragraph|entry|number|starting|starts|beginning|begins|containing|contains|contain|says|saying|reading|editor|area|window|document|start|end|first|last|second|third|die|der|das|den|dem|mit|im|in|zeile|reihe|wort|text|absatz|eintrag|nummer|von|und|beginnt|enthält|steht|am|anfang|ende)$/iu;
const wordsOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export interface TextRow { top: number; bottom: number; left: number; right: number }
/** The rows of text around x between two heights: bands of rows with ink, on whatever plain background they stand. */
export function textRows(img: Rgba, x: number, y0: number, y1: number, half = 260): TextRow[] {
  const x0 = Math.max(0, Math.round(x - half)); const x1 = Math.min(img.width, Math.round(x + half));
  const top = Math.max(0, Math.round(y0)); const bottom = Math.min(img.height, Math.round(y1));
  if (x1 - x0 < 8 || bottom - top < 4) return [];
  const light = (px: number, py: number) => { const i = (py * img.width + px) * 4; return img.data[i] * 0.3 + img.data[i + 1] * 0.59 + img.data[i + 2] * 0.11; };
  const seen = new Map<number, number>();
  for (let y = top; y < bottom; y++) for (let px = x0; px < x1; px += 2) { const b = light(px, y) >> 3; seen.set(b, (seen.get(b) ?? 0) + 1); }
  const back = ([...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 31) * 8 + 4;
  // Dark without a break for more than a line's height is a border or a margin, not text.
  const w = x1 - x0; const ink = new Uint8Array(w * (bottom - top));
  for (let px = x0; px < x1; px++) for (let y = top, from = top; y <= bottom; y++) {
    if (y < bottom && Math.abs(light(px, y) - back) > 60) continue;
    if (y - from <= 40) for (let k = from; k < y; k++) ink[(k - top) * w + px - x0] = 1;
    from = y + 1;
  }
  const rows: TextRow[] = []; let open: TextRow | null = null; let gap = 0;
  for (let y = top; y < bottom; y++) {
    let left = -1; let right = -1;
    for (let px = x0; px < x1; px++) if (ink[(y - top) * w + px - x0]) { if (left < 0) left = px; right = px; }
    if (left >= 0) { if (open) { open.bottom = y; open.left = Math.min(open.left, left); open.right = Math.max(open.right, right); } else rows.push(open = { top: y, bottom: y, left, right }); gap = 0; } else if (open && ++gap > 1) open = null;
  }
  return rows.filter((r) => r.bottom - r.top >= 4 && r.bottom - r.top <= 60 && r.right - r.left >= 4);
}
const middle = (r: TextRow) => (r.top + r.bottom) / 2;
const rowAt = (rows: TextRow[], y: number): TextRow | null => rows.map((r) => ({ r, d: Math.abs(middle(r) - y) })).sort((a, b) => a.d - b.d).filter((c) => c.d <= (c.r.bottom - c.r.top + 8) * 0.8)[0]?.r ?? null;

/** Finds `target` in the window capture: the whole window (shrunk), a closer native crop, then what is at the chosen point. */
export async function locateTarget(o: LocateOptions): Promise<LocateResult> {
  const passes: string[] = [];
  let img: Rgba;
  try { img = decodePng(fs.readFileSync(o.shot)); } catch (err) { return { ok: false, reason: `the window capture could not be read (${err instanceof Error ? err.message : String(err)})`, passes }; }
  fs.mkdirSync(o.workDir, { recursive: true });
  const stamp = o.stamp ?? String(Date.now());
  const temp: string[] = [];
  let model: string | undefined;
  const write = (name: string, pic: Rgba) => { const file = path.join(o.workDir, `look-${stamp}-${name}.png`); fs.writeFileSync(file, encodePng(pic)); temp.push(file); return file; };
  const ask = async (file: string, question: string): Promise<Record<string, unknown> | string> => {
    let last = '';
    // One more try when the model returns nothing (its whole budget went into thinking).
    for (let i = 0; i < 2; i++) {
      const r = await o.inspect({ path: file, question, kind: 'ui_target' });
      if (!r.ok) { last = r.reason; if (/returned no description/.test(r.reason)) continue; return r.reason; }
      model = r.model;
      return parseJsonObject(r.text) ?? `the vision model's answer was not the JSON asked for: "${r.text.slice(0, 160)}"`;
    }
    return last;
  };
  const point = (j: Record<string, unknown>, w: number, h: number): { x: number; y: number } | null => {
    const nx = Number(j.x); const ny = Number(j.y);
    if (!truthy(j.found) || !Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > 1000 || ny > 1000) return null;
    return { x: (nx / 1000) * w, y: (ny / 1000) * h };
  };
  try {
    // 1. The whole window, shrunk to at most ~1280 px on its long edge.
    const shrink = Math.max(1, Math.ceil(Math.max(img.width, img.height) / 1280));
    const whole = shrink > 1 ? write('whole', shrinkImage(img, shrink)) : o.shot;
    const first = await ask(whole, askPoint(o.target, 'This is a screenshot of one application window.'));
    if (typeof first === 'string') return { ok: false, reason: first, model, passes };
    let p1 = point(first, img.width, img.height);
    passes.push(`whole window: ${p1 ? `(${Math.round(p1.x)}, ${Math.round(p1.y)})` : 'not found'} "${String(first.what ?? '').slice(0, 80)}"`);
    // Shrunk, a small icon can vanish (measured 2026-12-14: Paint's unnamed Layers button was "not visible" in the 1018 px view
    // of a 3056 px window). The window is then searched in overlapping full-resolution tiles, one look each, first hit wins.
    if (!p1 && shrink > 1) {
      const nx = Math.ceil(img.width / 1100); const ny = Math.ceil(img.height / 900);
      const tw = Math.min(img.width, Math.ceil((img.width / nx) * 1.2)); const th = Math.min(img.height, Math.ceil((img.height / ny) * 1.2));
      for (let ty = 0; ty < ny && !p1; ty++) for (let tx = 0; tx < nx && !p1; tx++) {
        const x0 = Math.max(0, Math.min(img.width - tw, Math.round((tx * img.width) / nx - (tw - img.width / nx) / 2)));
        const y0 = Math.max(0, Math.min(img.height - th, Math.round((ty * img.height) / ny - (th - img.height / ny) / 2)));
        const tile = cropImage(img, x0, y0, tw, th);
        const hit = await ask(write(`tile${tx}-${ty}`, tile), askPoint(o.target, 'This is a part of one application window.'));
        if (typeof hit === 'string') return { ok: false, reason: hit, model, passes };
        const q = point(hit, tile.width, tile.height);
        passes.push(`tile ${tx + 1},${ty + 1}: ${q ? `(${Math.round(x0 + q.x)}, ${Math.round(y0 + q.y)})` : 'not found'}`);
        if (q) p1 = { x: x0 + q.x, y: y0 + q.y };
      }
    }
    if (!p1) return { ok: false, reason: `the vision model does not see ${o.target} in the window (it sees: "${String(first.what ?? '').slice(0, 160)}")`, model, passes };
    // 2. A closer crop at full resolution around that answer; a wider one when the target is not in it.
    let p = p1;
    let what = String(first.what ?? '');
    let placed = false;
    for (const share of [0.3, 0.6]) {
      // Relative to the window, and enlarged to ~720 px: a small window gets a real close-up too (run v1b 2026-12-14: in the
      // 475 px Character Map a 360 px "closer" crop was almost the whole window and placed © one 24 px cell off).
      const side = Math.min(Math.max(200, Math.round(Math.max(img.width, img.height) * share)), img.width, img.height);
      const cx = Math.max(0, Math.min(img.width - side, Math.round(p1.x - side / 2)));
      const cy = Math.max(0, Math.min(img.height - side, Math.round(p1.y - side / 2)));
      const k2 = Math.max(1, Math.floor(720 / side));
      const part = enlargeImage(cropImage(img, cx, cy, side, side), k2);
      const second = await ask(write(`crop${share}`, part), askPoint(o.target, k2 > 1 ? 'This is an enlarged part of one application window.' : 'This is a part of one application window.'));
      if (typeof second === 'string') return { ok: false, reason: second, model, passes };
      const q = point(second, part.width, part.height);
      passes.push(`closer look (${side} px): ${q ? `(${Math.round(cx + q.x / k2)}, ${Math.round(cy + q.y / k2)})` : 'not found'} "${String(second.what ?? '').slice(0, 80)}"`);
      if (q) { p = { x: cx + q.x / k2, y: cy + q.y / k2 }; what = String(second.what ?? what); placed = true; break; }
    }
    if (!placed) return { ok: false, reason: `the vision model could not place ${o.target} on a closer look`, model, passes };
    // 3. The same question on a smaller crop around that point (a different view of the same place): both answers must agree
    //    (measured 2026-12-14: the crops placed every toolbar target within a few pixels; a "what is at this point?" check on an
    //    enlarged crop misread correct points, so agreement between two independent finds is the check).
    const side3 = Math.min(Math.max(100, Math.round(Math.max(img.width, img.height) * 0.12)), img.width, img.height);
    // A line of text needs its beginning in the picture, else the model does not know it again ("onas 0170 2222").
    const wide3 = LINE_OF_TEXT.test(o.target) ? Math.min(img.width, Math.max(side3, Math.round(img.width * 0.35))) : side3;
    const c3x = Math.max(0, Math.min(img.width - wide3, Math.round(p.x - wide3 * (wide3 > side3 ? 0.6 : 0.4))));
    const c3y = Math.max(0, Math.min(img.height - side3, Math.round(p.y - side3 * 0.6)));
    const k = Math.max(1, Math.floor(720 / wide3));
    const near = enlargeImage(cropImage(img, c3x, c3y, wide3, side3), k);
    const third = await ask(write('near', near), askPoint(o.target, 'This is an enlarged small part of one application window.'));
    if (typeof third === 'string') return { ok: false, reason: third, model, passes };
    const q3 = point(third, near.width, near.height);
    const p3 = q3 ? { x: c3x + q3.x / k, y: c3y + q3.y / k } : null;
    const tolerance = Math.max(10, side3 * 0.08);
    let apart = p3 ? Math.hypot(p3.x - p.x, p3.y - p.y) : Infinity;
    passes.push(`second closer look (${side3} px): ${p3 ? `(${Math.round(p3.x)}, ${Math.round(p3.y)}), ${Math.round(apart)} px from the first` : 'not found'} "${String(third.what ?? '').slice(0, 80)}"`);
    if (!p3) return { ok: false, reason: `on a second closer look the vision model does not see ${o.target} there (it sees "${String(third.what ?? '').slice(0, 120)}"), so nothing was clicked`, model, passes };
    if (apart > tolerance && LINE_OF_TEXT.test(o.target)) {
      // Two looks at one line of text (2026-12-23: 13 px apart on lines 17 px high): the same line is agreement. On two neighbouring
      // lines, each is read by itself, and the one that holds the asked words is meant; none or both of them is no answer.
      const rows = textRows(img, p3.x, Math.min(p.y, p3.y) - 60, Math.max(p.y, p3.y) + 60);
      const a = rowAt(rows, p.y); const b = rowAt(rows, p3.y);
      const pitch = Math.max(...[a, b].map((r) => (r ? Math.min(...rows.filter((x) => x !== r).map((x) => Math.abs(middle(x) - middle(r))), (r.bottom - r.top) * 2) : 0)));
      const wanted = wordsOf(o.target).filter((w) => !LINE_FILLER.test(w));
      let row: TextRow | null = null;
      if (a && b && Math.abs(p.y - p3.y) <= pitch * 1.25) {
        if (a === b) row = a;
        else if (wanted.length) {
          const holds: TextRow[] = [];
          for (const [i, r] of [a, b].entries()) {
            const x0 = Math.max(0, r.left - 12); const y0 = Math.max(0, r.top - 3);
            const strip = cropImage(img, x0, y0, Math.min(img.width - x0, r.right - r.left + 25), Math.min(img.height - y0, r.bottom - r.top + 7));
            const read = await ask(write(`line${i}`, enlargeImage(strip, 3)), 'This is one line of text from an application window. Read it. Answer with JSON only: {"text": "<the line, exactly>"}');
            const words = typeof read === 'string' ? [] : wordsOf(String(read.text ?? ''));
            passes.push(`the line at ${Math.round(middle(r))}: "${words.join(' ').slice(0, 80)}"`);
            if (wanted.every((w) => words.includes(w))) holds.push(r);
          }
          if (holds.length === 1) row = holds[0];
        }
      }
      if (row) {
        p3.x = Math.min(Math.max(p3.x, row.left + 1), row.right); p3.y = middle(row);
        passes.push(`both looks are on one line of text (${row.top}-${row.bottom})`);
        apart = 0;
      }
    }
    if (apart > tolerance) return { ok: false, reason: `the vision model placed ${o.target} at two different points (${Math.round(apart)} px apart), so nothing was clicked`, model, passes };
    const markFile = path.join(o.workDir, `look-${stamp}-mark.png`);
    const ex = Math.max(0, Math.min(img.width - 480, Math.round(p3.x - 240))); const ey = Math.max(0, Math.min(img.height - 320, Math.round(p3.y - 160)));
    fs.writeFileSync(markFile, encodePng(markPoint(cropImage(img, ex, ey, 480, 320), p3.x - ex, p3.y - ey)));
    return { ok: true, x: Math.round(p3.x), y: Math.round(p3.y), what: String(third.what || what).slice(0, 200), model: model ?? 'unknown', passes, markFile };
  } finally {
    for (const f of temp) fs.rmSync(f, { force: true });
  }
}

/** A yes/no read of a picture against what should be seen; the model and its own words come back with it. */
/** The box around the pixels that differ clearly between two same-size pictures, or null when none do (or sizes differ). */
export function changedBox(a: Rgba, b: Rgba): { x: number; y: number; w: number; h: number } | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -1; let y1 = -1;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const i = (y * a.width + x) * 4;
    if (Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])) > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Whether the window after an action shows what was expected. With the picture from before the action, the model is shown
 * the part that changed (with a margin), so a small new panel is not lost in a wide window (run v2b 2026-12-14: Paint's new
 * Layers panel, 0.66 % of a 3056 px window, was judged "not visible" on the whole picture).
 */
export async function checkLooksLike(inspect: ImageInspector, file: string, expect: string, beforeFile?: string): Promise<{ ok: boolean | null; what: string; model?: string }> {
  let ask = file;
  let part = 'This is a screenshot of one application window.';
  let temp: string | null = null;
  if (beforeFile) {
    try {
      const a = decodePng(fs.readFileSync(beforeFile)); const b = decodePng(fs.readFileSync(file));
      const box = changedBox(a, b);
      if (box && box.w * box.h < b.width * b.height * 0.6) {
        const m = Math.max(120, Math.round(Math.max(box.w, box.h) * 0.25));
        const w = Math.max(box.w + 2 * m, 480); const h = Math.max(box.h + 2 * m, 360);
        const x = Math.max(0, Math.min(b.width - w, Math.round(box.x + box.w / 2 - w / 2))); const y = Math.max(0, Math.min(b.height - h, Math.round(box.y + box.h / 2 - h / 2)));
        temp = file.replace(/\.png$/i, '') + '-changed.png';
        fs.writeFileSync(temp, encodePng(cropImage(b, x, y, w, h)));
        ask = temp;
        part = 'This is the part of one application window that changed after an action (it is not the whole window).';
      }
    } catch { /* the whole picture is asked about */ }
  }
  const r = await inspect({ path: ask, kind: 'ui_target', question: `${part} Does it show this: ${expect}? Reply with ONLY one JSON object: {"shows": true or false, "what": "<what it shows about it, a few words>"}.` });
  if (!r.ok) return { ok: null, what: r.reason };
  const j = parseJsonObject(r.text);
  if (!j) return { ok: null, what: `unreadable answer: "${r.text.slice(0, 120)}"`, model: r.model };
  return { ok: truthy(j.shows), what: String(j.what ?? '').slice(0, 200), model: r.model };
}
