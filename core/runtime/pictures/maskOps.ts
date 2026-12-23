/**
 * Changing one part of a picture, number by number. A mask says how much of each pixel may change (0 = not at all, 255 = fully).
 * Every function here leaves a pixel with mask 0 exactly as it was; checkEdit proves it on the file that was written.
 */
import type { Pixels } from './png';

export type Mask = Uint8Array;
export interface Box { x: number; y: number; w: number; h: number }

export function maskOf(p: Pixels): Mask { const m = new Uint8Array(p.width * p.height); for (let i = 0; i < m.length; i++) m[i] = p.data[i * 4]; return m; }
export function maskPixels(m: Mask, width: number, height: number): Pixels { const data = Buffer.alloc(m.length * 4); for (let i = 0; i < m.length; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = m[i]; data[i * 4 + 3] = 255; } return { width, height, data }; }
export const invert = (m: Mask): Mask => m.map((v) => 255 - v);
/** The share of the picture that is mostly inside the mask, 0 to 1. */
export function share(m: Mask): number { let n = 0; for (let i = 0; i < m.length; i++) if (m[i] >= 128) n++; return m.length ? n / m.length : 0; }

export function boxOf(m: Mask, width: number, height: number, from = 1): Box | null {
  let x0 = width; let y0 = height; let x1 = -1; let y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (m[y * width + x] >= from) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
/** A box with some surroundings, inside the picture. */
export function widen(b: Box, by: number, width: number, height: number): Box {
  const x = Math.max(0, Math.floor(b.x - by)); const y = Math.max(0, Math.floor(b.y - by));
  return { x, y, w: Math.min(width, Math.ceil(b.x + b.w + by)) - x, h: Math.min(height, Math.ceil(b.y + b.h + by)) - y };
}
export function crop(p: Pixels, b: Box): Pixels { const data = Buffer.alloc(b.w * b.h * 4); for (let y = 0; y < b.h; y++) p.data.copy(data, y * b.w * 4, ((b.y + y) * p.width + b.x) * 4, ((b.y + y) * p.width + b.x + b.w) * 4); return { width: b.w, height: b.h, data }; }
export function cropMask(m: Mask, width: number, b: Box): Mask { const o = new Uint8Array(b.w * b.h); for (let y = 0; y < b.h; y++) o.set(m.subarray((b.y + y) * width + b.x, (b.y + y) * width + b.x + b.w), y * b.w); return o; }
/** A mask made for a part of the picture, in its place in the whole one. */
export function placeMask(part: Mask, b: Box, width: number, height: number): Mask { const m = new Uint8Array(width * height); for (let y = 0; y < b.h; y++) m.set(part.subarray(y * b.w, (y + 1) * b.w), (b.y + y) * width + b.x); return m; }

function slide(m: Mask, width: number, height: number, r: number, across: boolean, max: boolean): Mask {
  const o = new Uint8Array(m.length); const n = across ? width : height; const lines = across ? height : width; const step = across ? 1 : width;
  for (let l = 0; l < lines; l++) {
    const at = across ? l * width : l; let sum = 0;
    if (max) { let last = -1e9; let next = 0; /* 255 only matters for growing: distance to the nearest strong pixel */ const strong: number[] = []; for (let i = 0; i < n; i++) if (m[at + i * step] >= 128) strong.push(i); for (let i = 0; i < n; i++) { while (next < strong.length && strong[next] <= i) last = strong[next++]; const d = Math.min(i - last, next < strong.length ? strong[next] - i : 1e9); o[at + i * step] = Math.max(m[at + i * step], d <= r ? 255 : 0); } continue; }
    for (let i = -r; i <= r; i++) sum += m[at + Math.min(n - 1, Math.max(0, i)) * step];
    for (let i = 0; i < n; i++) { o[at + i * step] = Math.round(sum / (2 * r + 1)); sum += m[at + Math.min(n - 1, i + r + 1) * step] - m[at + Math.max(0, i - r) * step]; }
  }
  return o;
}
/** Everything within r pixels of the thing belongs to the mask too. */
export function grow(m: Mask, width: number, height: number, r: number): Mask { return r < 1 ? m : slide(slide(m, width, height, r, true, true), width, height, r, false, true); }
/** A soft edge r pixels wide. */
export function soften(m: Mask, width: number, height: number, r: number): Mask { if (r < 1) return m; const h = Math.max(1, Math.round(r / 2)); return slide(slide(slide(slide(m, width, height, h, true, false), width, height, h, false, false), width, height, h, true, false), width, height, h, false, false); }

/**
 * Keeps the thing and drops specks: the connected parts of at least a twentieth of the largest one, with their soft edge. A
 * value below 10 is no edge but noise of the model and counts as nothing, so that the rest of the picture stays untouched.
 */
export function tidy(m: Mask, width: number, height: number, within?: Box): Mask {
  const label = new Int32Array(m.length); const size: number[] = [0]; const stack = new Int32Array(m.length);
  const inside = (i: number) => !within || (i % width >= within.x && i % width < within.x + within.w && i >= within.y * width && i < (within.y + within.h) * width);
  for (let s = 0; s < m.length; s++) {
    if (label[s] || m[s] < 128 || !inside(s)) continue;
    const k = size.length; let n = 0; let top = 0; stack[top++] = s; label[s] = k;
    while (top) { const i = stack[--top]; n++; const x = i % width; for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) if (j >= 0 && j < m.length && !label[j] && m[j] >= 128 && inside(j)) { label[j] = k; stack[top++] = j; } }
    size.push(n);
  }
  const least = Math.max(...size) / 20; const keep = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) if (label[i] && size[label[i]] >= least) keep[i] = 255;
  const near = grow(keep, width, height, Math.max(2, Math.round(Math.max(width, height) / 300)));
  return m.map((v, i) => (near[i] && v >= 10 && inside(i) ? (v > 245 ? 255 : v) : 0));
}

/** new inside the mask, original outside, mixed at the soft edge. Where the mask is 0 the original bytes are copied. */
export function putBack(original: Pixels, changed: Pixels, m: Mask): Pixels {
  const data = Buffer.from(original.data);
  for (let i = 0; i < m.length; i++) { const a = m[i]; if (!a) continue; const d = i * 4; for (let c = 0; c < 3; c++) data[d + c] = Math.round((original.data[d + c] * (255 - a) + changed.data[d + c] * a) / 255); }
  return { ...original, data };
}

// ---- colour ----
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
const back = (l: number): number => { const v = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(v * 255))); };
/** Lightness and the two colour axes of OKLab: equal steps look equal, so shading survives a change of colour. */
export function toLab(r: number, g: number, b: number): [number, number, number] {
  const R = LINEAR[r]; const G = LINEAR[g]; const B = LINEAR[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B); const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B); const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function fromLab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3; const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3; const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [back(Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)), back(Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)), back(Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))];
}
export function hexLab(hex: string): [number, number, number] { return toLab(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)); }
const middle = (l: number[]): number => { const s = l.sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

/**
 * The thing in another colour, with its own light and shadow: the middle brightness and strength of colour move to the wanted
 * ones, everything lighter or darker keeps its distance. A shine without colour stays a shine.
 */
export function recolor(p: Pixels, m: Mask, hex: string): Pixels {
  const [L1, a1, b1] = hexLab(hex); const C1 = Math.hypot(a1, b1); const Ls: number[] = []; const Cs: number[] = [];
  const step = Math.max(1, Math.floor(m.length / 400_000));
  for (let i = 0; i < m.length; i += step) if (m[i] >= 200) { const [L, a, b] = toLab(p.data[i * 4], p.data[i * 4 + 1], p.data[i * 4 + 2]); Ls.push(L); Cs.push(Math.hypot(a, b)); }
  const L0 = middle(Ls); const C0 = middle(Cs); const data = Buffer.from(p.data);
  // A colourful wish moves the brightness three quarters of the way (dark blue stays readable as cloth or china); black, white and grey go all the way.
  const Lt = C1 > 0.05 ? L0 + (L1 - L0) * 0.75 : L1;
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue; const d = i * 4; const [L, a, b] = toLab(p.data[d], p.data[d + 1], p.data[d + 2]); const C = Math.hypot(a, b);
    const Ln = L <= L0 ? (L0 > 0.02 ? L * (Lt / L0) : Lt) : 1 - (1 - L) * ((1 - Lt) / Math.max(0.02, 1 - L0));
    const strength = C0 > 0.04 ? Math.min(1.25, C / C0) : 1 - Math.max(0, Math.min(1, (L - L0 - 0.18) / 0.2));
    const dim = Math.min(1, Ln / Math.max(0.05, Lt)) ** 0.5; const k = C1 * strength * dim / (C1 || 1);
    const [r, g, bl] = fromLab(Ln, a1 * k, b1 * k); data[d] = r; data[d + 1] = g; data[d + 2] = bl;
  }
  return putBack(p, { ...p, data }, m);
}

/** Fills the hole with a smooth continuation of what is around it: the ground a drawing model starts from. */
export function fillHole(p: Pixels, m: Mask): Pixels {
  type Level = { w: number; h: number; v: Float32Array };
  const base: Level = { w: p.width, h: p.height, v: new Float32Array(p.width * p.height * 4) };
  for (let i = 0; i < m.length; i++) { const k = m[i] ? 0 : 1; base.v[i * 4] = p.data[i * 4] * k; base.v[i * 4 + 1] = p.data[i * 4 + 1] * k; base.v[i * 4 + 2] = p.data[i * 4 + 2] * k; base.v[i * 4 + 3] = k; }
  const levels = [base];
  while (levels.at(-1)!.w > 1 || levels.at(-1)!.h > 1) {
    const a = levels.at(-1)!; const w = Math.max(1, a.w >> 1); const h = Math.max(1, a.h >> 1); const v = new Float32Array(w * h * 4);
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) { const o = (Math.min(h - 1, y >> 1) * w + Math.min(w - 1, x >> 1)) * 4; const i = (y * a.w + x) * 4; for (let c = 0; c < 4; c++) v[o + c] += a.v[i + c]; }
    levels.push({ w, h, v });
  }
  for (let n = levels.length - 2; n >= 0; n--) {
    const a = levels[n]; const b = levels[n + 1];
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
      const i = (y * a.w + x) * 4; if (a.v[i + 3] > 0) continue;
      const fx = Math.max(0, Math.min(b.w - 1, (x + 0.5) / 2 - 0.5)); const fy = Math.max(0, Math.min(b.h - 1, (y + 0.5) / 2 - 0.5)); const x0 = Math.floor(fx); const y0 = Math.floor(fy); const x1 = Math.min(b.w - 1, x0 + 1); const y1 = Math.min(b.h - 1, y0 + 1); const tx = fx - x0; const ty = fy - y0;
      for (const [q, k] of [[y0 * b.w + x0, (1 - tx) * (1 - ty)], [y0 * b.w + x1, tx * (1 - ty)], [y1 * b.w + x0, (1 - tx) * ty], [y1 * b.w + x1, tx * ty]] as const) { const s = b.v[q * 4 + 3]; if (s > 0) for (let c = 0; c < 4; c++) a.v[i + c] += (c < 3 ? b.v[q * 4 + c] / s : 1) * k; }
    }
  }
  const data = Buffer.from(p.data);
  for (let i = 0; i < m.length; i++) if (m[i]) { const s = base.v[i * 4 + 3] || 1; for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(base.v[i * 4 + c] / s))); }
  return { ...p, data };
}

/** The thing alone: everything else see-through (or one plain colour). The colour of the old background is taken out of the soft edge. */
export function cutOut(p: Pixels, m: Mask, plain?: string): Pixels {
  const { width, height } = p; const data = Buffer.alloc(p.data.length); const bg = plain ? [1, 3, 5].map((k) => parseInt(plain.slice(k, k + 2), 16)) : null;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x; const d = i * 4; const a = Math.round((m[i] * p.data[d + 3]) / 255); let r = p.data[d]; let g = p.data[d + 1]; let b = p.data[d + 2];
    if (a && m[i] < 250) { let n = 0; let R = 0; let G = 0; let B = 0; for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++) for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++) { const k = v * width + u; if (m[k] >= 250) { R += p.data[k * 4]; G += p.data[k * 4 + 1]; B += p.data[k * 4 + 2]; n++; } } if (n) { r = Math.round(R / n); g = Math.round(G / n); b = Math.round(B / n); } }
    if (bg) { data[d] = Math.round((r * a + bg[0] * (255 - a)) / 255); data[d + 1] = Math.round((g * a + bg[1] * (255 - a)) / 255); data[d + 2] = Math.round((b * a + bg[2] * (255 - a)) / 255); data[d + 3] = 255; }
    // Nothing of the old background stays hidden in the file: a fully see-through pixel holds no colour.
    else if (a) { data[d] = r; data[d + 1] = g; data[d + 2] = b; data[d + 3] = a; }
  }
  return { ...p, data };
}

export interface EditCheck { sameSize: boolean; /** Pixels outside the mask that differ. */ outside: number; /** Mean difference inside, 0 to 255. */ inside: number; /** Share of the inside that differs clearly. */ changed: number }
/** Compares the written picture with the original: the size, everything outside the mask byte by byte, and how much changed inside. */
export function checkEdit(original: Pixels, result: Pixels, m: Mask): EditCheck {
  if (original.width !== result.width || original.height !== result.height) return { sameSize: false, outside: -1, inside: 0, changed: 0 };
  let outside = 0; let n = 0; let sum = 0; let big = 0;
  for (let i = 0; i < m.length; i++) {
    const d = i * 4; const e = Math.abs(original.data[d] - result.data[d]) + Math.abs(original.data[d + 1] - result.data[d + 1]) + Math.abs(original.data[d + 2] - result.data[d + 2]);
    if (!m[i]) { if (e || original.data[d + 3] !== result.data[d + 3]) outside++; } else if (m[i] >= 128) { n++; sum += e / 3; if (e > 45) big++; }
  }
  return { sameSize: true, outside, inside: n ? sum / n : 0, changed: n ? big / n : 0 };
}

/** A smaller copy (whole-number steps, averaged) whose longer side is at most `side`. */
export function shrink(p: Pixels, side: number): Pixels {
  const k = Math.ceil(Math.max(p.width, p.height) / side); if (k <= 1) return p;
  const width = Math.max(1, Math.floor(p.width / k)); const height = Math.max(1, Math.floor(p.height / k)); const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const s = [0, 0, 0, 0]; for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const i = ((y * k + v) * p.width + x * k + u) * 4; for (let c = 0; c < 4; c++) s[c] += p.data[i + c]; } for (let c = 0; c < 4; c++) data[(y * width + x) * 4 + c] = Math.round(s[c] / (k * k)); }
  return { width, height, data };
}
