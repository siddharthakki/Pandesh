/**
 * Reads pictures of pages with PP-OCRv6 medium (PaddlePaddle, Apache-2.0) on the processor: offline, in its own Node process.
 *
 *   node ocr-worker.mjs <list.txt>     list.txt: one PNG (8 bit, not interlaced) or PPM (P6) per line, UTF-8
 *
 * Prints "ready", then for each picture "page <base64 of {text, unsure, confidence}>"; "page " alone for one it could not read.
 * PANDESH_OCR_MODELS: folder with det.onnx, rec.onnx, rec.yml. PANDESH_OCR_ORT: folder that holds onnxruntime-node and onnxruntime-common
 * (its onnxruntime.dll must be 1.17 or newer: 1.14 ends the process on the page-finding model). PANDESH_OCR_THREADS: default 8.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const DET_SIDE = 1728; // longest side for finding text: enough for 6 pt print on A4, and half the memory of the full page
const REC_H = 48;
const MAX_REC_W = 3200;

/** An 8-bit PNG as RGB. */
export function readPng(buf) {
  let at = 8; let w = 0; let h = 0; let type = 2; let palette = null; const parts = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at); const name = buf.toString('latin1', at + 4, at + 8); const data = buf.subarray(at + 8, at + 8 + len);
    if (name === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG'); }
    else if (name === 'PLTE') palette = data; else if (name === 'IDAT') parts.push(data); else if (name === 'IEND') break;
    at += len + 12;
  }
  const n = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]; if (!n || !w || !h) throw new Error('unsupported PNG');
  const raw = zlib.inflateSync(Buffer.concat(parts)); const stride = w * n; const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y += 1) {
    const f = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const row = y * stride; const up = row - stride;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= n ? px[row + i - n] : 0; const b = y ? px[up + i] : 0; let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const c = y && i >= n ? px[up + i - n] : 0; const q = a + b - c; const pa = Math.abs(q - a); const pb = Math.abs(q - b); const pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + i] = raw[src + i] + p;
    }
  }
  if (type === 2) return { w, h, data: px };
  const out = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i += 1) {
    if (type === 3) { const c = px[i] * 3; out[i * 3] = palette[c]; out[i * 3 + 1] = palette[c + 1]; out[i * 3 + 2] = palette[c + 2]; continue; }
    const a = type === 6 ? px[i * 4 + 3] / 255 : type === 4 ? px[i * 2 + 1] / 255 : 1; // see-through parts are white paper
    for (let c = 0; c < 3; c += 1) out[i * 3 + c] = (type === 6 ? px[i * 4 + c] : px[i * n]) * a + 255 * (1 - a);
  }
  return { w, h, data: out };
}

/** A picture as RGB: PNG, or the raw pixels Poppler writes (P6). */
export function readPicture(buf) {
  if (buf.toString('latin1', 0, 2) !== 'P6') return readPng(buf);
  const m = /^P6\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\s/.exec(buf.toString('latin1', 0, 200)); if (!m) throw new Error('unsupported PPM');
  const w = Number(m[1]); const h = Number(m[2]); const data = new Uint8Array(buf.subarray(m[0].length, m[0].length + w * h * 3)); if (data.length !== w * h * 3) throw new Error('unsupported PPM');
  return { w, h, data };
}

/** The picture turned by a quarter, clockwise. */
export function turned(img) {
  const { w, h, data } = img; const out = new Uint8Array(data.length);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const s = (y * w + x) * 3; const d = (x * h + (h - 1 - y)) * 3; out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; }
  return { w: h, h: w, data: out };
}

/** The picture at another size; each new pixel is the mean of the ones it covers, so thin strokes survive. */
function shrunk(img, w, h) {
  const out = new Float32Array(w * h * 3); const fx = img.w / w; const fy = img.h / h;
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor(y * fy); const y1 = Math.max(y0 + 1, Math.min(img.h, Math.floor((y + 1) * fy)));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor(x * fx); const x1 = Math.max(x0 + 1, Math.min(img.w, Math.floor((x + 1) * fx))); let r = 0; let g = 0; let b = 0;
      for (let j = y0; j < y1; j += 1) for (let i = x0; i < x1; i += 1) { const p = (j * img.w + i) * 3; r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; }
      const n = (y1 - y0) * (x1 - x0); const d = (y * w + x) * 3; out[d] = r / n; out[d + 1] = g / n; out[d + 2] = b / n;
    }
  }
  return out;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hullOf(points) {
  const p = points.sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (p.length < 3) return p;
  const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(p), ...half([...p].reverse())];
}
/** The smallest rectangle around the points: centre, width along its text direction, height, angle within ±45°. */
export function smallestRect(points) {
  const hull = hullOf(points); let best = null;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]; const b = hull[(i + 1) % hull.length]; const t = Math.atan2(b[1] - a[1], b[0] - a[0]); const c = Math.cos(t); const s = Math.sin(t);
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
    for (const [x, y] of hull) { const u = x * c + y * s; const v = y * c - x * s; if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v; }
    const area = (x1 - x0 + 1) * (y1 - y0 + 1); if (best && best.area <= area) continue;
    const u = (x0 + x1) / 2; const v = (y0 + y1) / 2; best = { area, cx: u * c - v * s, cy: u * s + v * c, w: x1 - x0 + 1, h: y1 - y0 + 1, angle: t };
  }
  if (!best) return null;
  let { w, h, angle } = best;
  while (angle > Math.PI / 4) { angle -= Math.PI / 2; [w, h] = [h, w]; }
  while (angle <= -Math.PI / 4) { angle += Math.PI / 2; [w, h] = [h, w]; }
  return { cx: best.cx, cy: best.cy, w, h, angle };
}

/** The lines of text in the model's map (values 0..1), as rectangles in map pixels. */
export function boxesIn(map, w, h) {
  const seen = new Uint8Array(w * h); const stack = new Int32Array(w * h); const out = [];
  for (let start = 0; start < w * h; start += 1) {
    if (seen[start] || map[start] <= 0.2) continue;
    let top = 0; let n = 0; let sum = 0; const rows = new Map(); stack[top++] = start; seen[start] = 1;
    while (top) {
      const at = stack[--top]; const y = (at / w) | 0; const x = at - y * w; n += 1; sum += map[at];
      const r = rows.get(y); if (!r) rows.set(y, [x, x]); else if (x < r[0]) r[0] = x; else if (x > r[1]) r[1] = x;
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j += 1) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i += 1) { const q = j * w + i; if (!seen[q] && map[q] > 0.2) { seen[q] = 1; stack[top++] = q; } }
    }
    if (n < 12 || sum / n < 0.45) continue;
    const pts = []; for (const [y, [a, b]] of rows) pts.push([a, y], [b, y]);
    const r = smallestRect(pts); if (!r || Math.min(r.w, r.h) < 3) continue;
    const grow = (r.w * r.h * 1.4) / (2 * (r.w + r.h)); out.push({ ...r, w: r.w + 2 * grow, h: r.h + 2 * grow });
  }
  return out;
}

/** One line cut out of the page, upright and 48 pixels high, as the reading model wants it (blue, green, red; -1..1). */
function lineTensor(img, b) {
  const w = Math.max(16, Math.min(MAX_REC_W, Math.ceil((b.w / b.h) * REC_H))); const c = Math.cos(b.angle); const s = Math.sin(b.angle); const out = new Float32Array(3 * REC_H * w);
  const sub = Math.max(1, Math.min(4, Math.round(b.h / REC_H))); // several samples per pixel where the page is finer than 48 px
  for (let y = 0; y < REC_H; y += 1) for (let x = 0; x < w; x += 1) {
    let r = 0; let g = 0; let bl = 0;
    for (let j = 0; j < sub; j += 1) for (let i = 0; i < sub; i += 1) {
      const u = ((x + (i + 0.5) / sub) / w - 0.5) * b.w; const v = ((y + (j + 0.5) / sub) / REC_H - 0.5) * b.h;
      const px = Math.min(img.w - 1.001, Math.max(0, b.cx + u * c - v * s - 0.5)); const py = Math.min(img.h - 1.001, Math.max(0, b.cy + u * s + v * c - 0.5));
      const x0 = px | 0; const y0 = py | 0; const fx = px - x0; const fy = py - y0; const p = (y0 * img.w + x0) * 3; const q = p + img.w * 3; const d = img.data;
      const mix = (k) => (d[p + k] * (1 - fx) + d[p + 3 + k] * fx) * (1 - fy) + (d[q + k] * (1 - fx) + d[q + 3 + k] * fx) * fy;
      r += mix(0); g += mix(1); bl += mix(2);
    }
    const n = sub * sub * 127.5; const at = y * w + x; out[at] = bl / n - 1; out[REC_H * w + at] = g / n - 1; out[2 * REC_H * w + at] = r / n - 1;
  }
  return { w, data: out };
}

/** The model's guesses, step by step, as text with how sure it was of each character. */
export function decode(probs, steps, classes, dict) {
  let text = ''; const sure = []; let last = 0;
  for (let t = 0; t < steps; t += 1) {
    let k = 0; let p = -1; for (let i = t * classes, j = 0; j < classes; i += 1, j += 1) if (probs[i] > p) { p = probs[i]; k = j; }
    if (k && k !== last) { const ch = k <= dict.length ? dict[k - 1] : ' '; for (let i = 0; i < ch.length; i += 1) sure.push(p); text += ch; }
    last = k;
  }
  return { text, sure };
}

/** The characters the reading model knows, from its own description file. */
export function dictOf(yml) {
  const out = []; let on = false;
  for (const line of yml.split(/\r?\n/)) {
    if (/^\s*character_dict:/.test(line)) { on = true; continue; }
    if (!on) continue;
    const m = /^\s*- (.*)$/.exec(line); if (!m) { if (line.trim()) break; continue; }
    let v = m[1]; if (/^'.*'$/s.test(v)) v = v.slice(1, -1).replace(/''/g, "'"); else if (/^".*"$/s.test(v)) v = JSON.parse(v);
    out.push(v);
  }
  return out;
}

/** Figures of a line that the model was not sure of. */
export function unsureIn(text, sure, under = 0.9) {
  const out = []; for (const m of text.matchAll(/\d(?:[\d.,:/-]*\d)?/g)) { let low = 1; for (let i = m.index; i < m.index + m[0].length; i += 1) low = Math.min(low, sure[i]); if (low < under) out.push(m[0]); }
  return out;
}

/** Lines in reading order: what stands side by side stays on one line (a label and its amount), wide columns of running text one after the other. */
export function inOrder(items, width) {
  if (!items.length) return '';
  const angles = items.filter((i) => i.w > i.h * 3).map((i) => i.angle).sort((a, b) => a - b); const t = angles.length ? angles[angles.length >> 1] : 0; const c = Math.cos(t); const s = Math.sin(t);
  const all = items.map((i) => ({ ...i, x: i.cx * c + i.cy * s, y: i.cy * c - i.cx * s }));
  const rowsOf = (list) => {
    const rows = [];
    for (const i of [...list].sort((a, b) => a.y - b.y)) { const r = rows.find((q) => Math.abs(q.y - i.y) < 0.5 * Math.min(q.h, i.h)); if (r) { r.items.push(i); r.y = r.items.reduce((n, q) => n + q.y, 0) / r.items.length; } else rows.push({ y: i.y, h: i.h, items: [i] }); }
    return rows.sort((a, b) => a.y - b.y).map((r) => r.items.sort((a, b) => a.x - b.x));
  };
  const write = (list) => rowsOf(list).map((r) => r.map((i, n) => { const p = r[n - 1]; const gap = p ? i.x - i.w / 2 - (p.x + p.w / 2) : 0; return `${p ? (gap > 1.2 * i.h ? '   ' : ' ') : ''}${i.text}`; }).join('')).join('\n');
  // Two columns of running text: at least 8 long lines on each side of a gap that nothing between them crosses.
  const long = all.filter((i) => i.w > width * 0.28 && i.w < width * 0.6);
  for (let x = width * 0.35; x <= width * 0.65; x += width * 0.01) {
    const left = long.filter((i) => i.x + i.w / 2 < x + i.h); const right = long.filter((i) => i.x - i.w / 2 > x - i.h); if (left.length < 8 || right.length < 8 || left.length + right.length < long.length) continue;
    const top = Math.min(...left.map((i) => i.y), ...right.map((i) => i.y)) - 1; const bottom = Math.max(...left.map((i) => i.y), ...right.map((i) => i.y)) + 1; const body = all.filter((i) => i.y >= top && i.y <= bottom);
    if (body.some((i) => i.x - i.w / 2 < x - i.h && i.x + i.w / 2 > x + i.h)) continue;
    return [write(all.filter((i) => i.y < top)), write(body.filter((i) => i.x < x)), write(body.filter((i) => i.x >= x)), write(all.filter((i) => i.y > bottom))].filter(Boolean).join('\n');
  }
  return write(all);
}

export async function openReader({ models, ort, threads = 8 }) {
  const opts = { intraOpNumThreads: threads, interOpNumThreads: 1 };
  const det = await ort.InferenceSession.create(path.join(models, 'det.onnx'), opts); const rec = await ort.InferenceSession.create(path.join(models, 'rec.onnx'), opts);
  const dict = dictOf(fs.readFileSync(path.join(models, 'rec.yml'), 'utf8'));
  const run = async (s, data, dims) => { const o = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, dims) }); return o[s.outputNames[0]]; };
  const find = async (img) => {
    const f = Math.min(1, DET_SIDE / Math.max(img.w, img.h)); const w = Math.max(32, Math.round((img.w * f) / 32) * 32); const h = Math.max(32, Math.round((img.h * f) / 32) * 32);
    const small = shrunk(img, w, h); const n = w * h; const x = new Float32Array(n * 3); const mean = [0.485, 0.456, 0.406]; const std = [0.229, 0.224, 0.225];
    for (let i = 0; i < n; i += 1) for (let c = 0; c < 3; c += 1) x[c * n + i] = (small[i * 3 + 2 - c] / 255 - mean[c]) / std[c];
    const map = (await run(det, x, [1, 3, h, w])).data; const fx = img.w / w; const fy = img.h / h;
    return boxesIn(map, w, h).map((b) => ({ cx: b.cx * fx, cy: b.cy * fy, w: b.w * fx, h: b.h * fy, angle: b.angle }));
  };
  const readLine = async (img, b) => { const t = lineTensor(img, b); const o = await run(rec, t.data, [1, 3, REC_H, t.w]); return decode(o.data, o.dims[1], o.dims[2], dict); };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return async function read(file) {
    let img = readPicture(file); let boxes = await find(img);
    // A page that lies on its side: its lines are found upright. Upside down: the lines read badly, and well the other way round.
    if (boxes.length && boxes.filter((b) => b.h > b.w * 1.5).length > boxes.length * 0.6) { img = turned(img); boxes = await find(img); }
    const probe = [...boxes].sort((a, b) => b.w - a.w).slice(0, 4); const sureOf = async (list, i) => { const all = []; for (const b of list) all.push(mean((await readLine(i, b)).sure)); return mean(all); };
    if (probe.length) { const now = await sureOf(probe, img); if (now < 0.85) { const over = await sureOf(probe.map((b) => ({ ...b, angle: b.angle + Math.PI })), img); if (over > now + 0.1) { img = turned(turned(img)); boxes = await find(img); } } }
    const items = []; const unsure = []; const sure = [];
    for (const b of boxes) {
      const upright = b.h > b.w * 1.5 ? { ...b, w: b.h, h: b.w, angle: b.angle - Math.PI / 2 } : b; const r = await readLine(img, upright); const text = r.text.trim();
      if (!text || mean(r.sure) < 0.5) continue; // a logo or a stain
      items.push({ ...b, text }); sure.push(...r.sure); unsure.push(...unsureIn(r.text, r.sure));
    }
    return { text: inOrder(items, img.w), unsure: [...new Set(unsure)], confidence: mean(sure) };
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = process.env.PANDESH_OCR_ORT; const ort = createRequire(import.meta.url)(path.join(root, 'onnxruntime-node'));
    const read = await openReader({ models: process.env.PANDESH_OCR_MODELS, ort, threads: Number(process.env.PANDESH_OCR_THREADS) || Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2))) });
    console.log('ready');
    for (const f of fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(Boolean)) {
      try { console.log(`page ${Buffer.from(JSON.stringify(await read(fs.readFileSync(f)))).toString('base64')}`); } catch { console.log('page '); }
    }
  } catch (e) { console.error(String(e?.message ?? e)); process.exitCode = 1; }
}
