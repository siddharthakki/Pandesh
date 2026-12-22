/**
 * The light of the first run on one 2D canvas: particles that gather into the wordmark, drift, circle the panda during
 * the scan and burst from the wand; and the neon that runs along the window's edge. No WebGL and no blur filters, so it
 * stays cheap beside the panda's own 3D canvas.
 */
import type { Motion } from './unboxingModel';

export type FieldScene = 'dark' | 'gather' | 'drift' | 'orbit' | 'leave';
export interface MagicField {
  scene(next: FieldScene): void;
  /** Sparks at a point (CSS px); the edge brightens with them. */
  burst(x: number, y: number, strength?: number): void;
  /** Where the wordmark stands, so the particles form exactly under the real text. */
  word(el: HTMLElement | null): void;
  /** The middle of the circle for `orbit` (CSS px). */
  centre(x: number, y: number): void;
  resize(): void;
  dispose(): void;
}
export interface FieldOptions { motion: Motion; /** Each drawn frame's length in ms, for the too-slow check. */ onFrame?: (ms: number) => void }

const COLOURS = ['64,232,214', '150,120,255', '226,240,255', '92,200,255'] as const;
const COUNT: Record<Motion, number> = { full: 1300, light: 240, still: 90 };
const AMBIENT: Record<Motion, number> = { full: 170, light: 70, still: 90 };
interface P { x: number; y: number; vx: number; vy: number; s: number; c: number; r: number; a: number; tx: number; ty: number }
interface Spark { x: number; y: number; vx: number; vy: number; s: number; c: number; life: number; max: number }

export function createMagicField(canvas: HTMLCanvasElement, o: FieldOptions): MagicField | null {
  const g = canvas.getContext('2d');
  if (!g) return null;
  const still = o.motion === 'still';
  const dpr = Math.min(window.devicePixelRatio || 1, o.motion === 'full' ? 1.5 : 1);
  let w = 1; let h = 1; let raf = 0; let gone = false; let last = 0; let time = 0;
  let mode: FieldScene = 'dark'; let since = 0;
  let cx = 0; let cy = 0; let drawn = still ? 1 : 0; let flash = 0;
  const parts: P[] = []; let sparks: Spark[] = [];

  // One soft dot per colour, drawn once and stamped.
  const dots = COLOURS.map((rgb) => {
    const c = document.createElement('canvas'); c.width = 32; c.height = 32; const k = c.getContext('2d');
    if (k) { const f = k.createRadialGradient(16, 16, 0, 16, 16, 16); f.addColorStop(0, `rgba(${rgb},1)`); f.addColorStop(0.22, `rgba(${rgb},.75)`); f.addColorStop(0.5, `rgba(${rgb},.16)`); f.addColorStop(1, `rgba(${rgb},0)`); k.fillStyle = f; k.fillRect(0, 0, 32, 32); }
    return c;
  });
  const rnd = (a: number, b: number) => a + Math.random() * (b - a);

  const size = () => {
    w = canvas.clientWidth || window.innerWidth; h = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!cx) { cx = w / 2; cy = h * 0.55; }
  };
  size();
  for (let i = 0; i < COUNT[o.motion]; i += 1) {
    const ambient = i < AMBIENT[o.motion];
    const ang = Math.random() * Math.PI * 2; const d = Math.max(w, h) * rnd(0.5, 0.95);
    const x = ambient ? Math.random() * w : w / 2 + Math.cos(ang) * d; const y = ambient ? Math.random() * h : h / 2 + Math.sin(ang) * d;
    parts.push({ x, y, vx: 0, vy: 0, s: ambient ? rnd(2, 9) : rnd(2.6, 5.4), c: Math.floor(Math.random() * 4), r: Math.random(), a: still ? 0.5 : 0, tx: Number.NaN, ty: 0 });
  }

  /** Points along the real wordmark: the same font, size and spacing as the element, read from an offscreen canvas. */
  const setWord = (el: HTMLElement | null) => {
    if (!el || o.motion !== 'full') return;
    const box = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (box.width < 10 || box.height < 10) return;
    const c = document.createElement('canvas'); c.width = Math.ceil(box.width); c.height = Math.ceil(box.height);
    const k = c.getContext('2d', { willReadFrequently: true }); if (!k) return;
    k.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; k.textBaseline = 'alphabetic'; k.fillStyle = '#fff';
    try { (k as unknown as { letterSpacing: string }).letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing; } catch { /* older engine: the points sit a little tighter */ }
    // Where CSS puts the baseline: the font's own box, centred in the line.
    const m = k.measureText('H'); const base = (box.height + m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;
    k.fillText(el.textContent ?? '', 0, base);
    const px = k.getImageData(0, 0, c.width, c.height).data; const pts: Array<[number, number]> = [];
    for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) if (px[(y * c.width + x) * 4 + 3] > 120) pts.push([x, y]);
    if (!pts.length) return;
    for (let i = AMBIENT.full; i < parts.length; i += 1) { const [x, y] = pts[Math.floor(Math.random() * pts.length)]; parts[i].tx = box.left + x + rnd(-0.6, 0.6); parts[i].ty = box.top + y + rnd(-0.6, 0.6); }
  };

  // ---- The edge: a rounded rectangle walked by distance, starting at the top middle ----
  const inset = 9; const rad = 20;
  const edge = (t: number): [number, number] => {
    const W = w - inset * 2; const H = h - inset * 2; const arc = (Math.PI * rad) / 2;
    const sides = [W / 2 - rad, arc, H - 2 * rad, arc, W - 2 * rad, arc, H - 2 * rad, arc, W / 2 - rad];
    let d = (((t % 1) + 1) % 1) * sides.reduce((a, b) => a + b, 0); let i = 0;
    while (i < 8 && d > sides[i]) { d -= sides[i]; i += 1; }
    const L = inset; const T = inset; const R = L + W; const B = T + H; const a = d / rad;
    switch (i) {
      case 0: return [L + W / 2 + d, T];
      case 1: return [R - rad + Math.sin(a) * rad, T + rad - Math.cos(a) * rad];
      case 2: return [R, T + rad + d];
      case 3: return [R - rad + Math.cos(a) * rad, B - rad + Math.sin(a) * rad];
      case 4: return [R - rad - d, B];
      case 5: return [L + rad - Math.sin(a) * rad, B - rad + Math.cos(a) * rad];
      case 6: return [L, B - rad - d];
      case 7: return [L + rad - Math.cos(a) * rad, T + rad - Math.sin(a) * rad];
      default: return [L + rad + d, T];
    }
  };
  const perimeter = () => 2 * (w - inset * 2 + h - inset * 2) - (8 - 2 * Math.PI) * rad;
  /** The edge from one distance to another as one smooth line (a point every few pixels, so the corners stay round). */
  const trace = (from: number, to: number) => {
    const n = Math.max(2, Math.ceil((Math.abs(to - from) * perimeter()) / 7));
    g.beginPath(); for (let i = 0; i <= n; i += 1) { const [x, y] = edge(from + ((to - from) * i) / n); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
  };
  const drawEdge = () => {
    if (drawn <= 0) return;
    g.lineCap = 'butt'; g.lineJoin = 'round';
    const paint = g.createLinearGradient(0, 0, w, h);
    paint.addColorStop(0, 'rgb(64,232,214)'); paint.addColorStop(0.5, 'rgb(150,120,255)'); paint.addColorStop(1, 'rgb(92,200,255)');
    g.strokeStyle = paint; trace(-drawn / 2, drawn / 2);
    g.globalAlpha = still ? 0.6 : 0.26 + flash * 0.6; g.lineWidth = 1.3; g.stroke();
    const glow = still ? 0.12 : 0.05 + flash * 0.2; g.globalAlpha = glow; g.lineWidth = 9; g.stroke(); g.globalAlpha = glow * 0.5; g.lineWidth = 20; g.stroke(); g.globalAlpha = 1;
    if (still) return;
    // Two lights chase each other; while the edge is still being drawn they lead it from the top.
    const lap = Math.max(0, time - 2.2) / 13;
    const heads: Array<[number, number]> = drawn < 1 ? [[drawn / 2, 1], [-drawn / 2, -1]] : [[0.5 + lap, 1], [lap, 1]];
    heads.forEach(([head, dir], i) => {
      g.strokeStyle = i ? 'rgb(166,134,255)' : 'rgb(84,240,222)'; const len = Math.min(0.17, drawn / 2);
      // The tail: ever shorter lines on top of each other, all ending at the head, so it brightens towards it without seams.
      const layers = o.motion === 'full' ? 12 : 6;
      for (let k = 1; k <= layers; k += 1) {
        trace(head - dir * len * (1 - (k - 1) / layers) ** 1.6, head);
        g.globalAlpha = 1.5 / layers; g.lineWidth = 1.9; g.stroke(); g.globalAlpha = 0.34 / layers; g.lineWidth = 9; g.stroke();
      }
      g.globalAlpha = 1; const [x, y] = edge(head); g.drawImage(dots[i ? 1 : 0], x - 16, y - 16, 32, 32); g.drawImage(dots[2], x - 6, y - 6, 12, 12);
    });
  };

  const step = (dt: number) => {
    time += dt; since += dt; flash *= Math.exp(-dt * 2.4);
    if (mode !== 'dark' && drawn < 1) drawn = Math.min(1, drawn + dt / 1.9);
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]; const ambient = i < AMBIENT[o.motion]; let want = 0;
      if (mode === 'leave') {
        const dx = w * 0.93 - p.x; const dy = h * 0.95 - p.y; const pull = 1.2 + since * 5;
        p.vx += (dx * pull - p.vx * 2.4 - dy * 0.8) * dt; p.vy += (dy * pull - p.vy * 2.4 + dx * 0.5) * dt; want = Math.hypot(dx, dy) < 26 ? 0 : 0.8;
      } else if (mode === 'orbit' && i % 3 === 0) {
        const lane = 0.75 + p.r * 0.5; const a = p.r * 40 + time * (0.7 + p.r * 0.7); const R = Math.min(w, h) * 0.3 * lane;
        p.vx += ((cx + Math.cos(a) * R - p.x) * 9 - p.vx * 5) * dt; p.vy += ((cy + Math.sin(a) * R * 0.26 - p.y) * 9 - p.vy * 5) * dt; want = 0.75;
      } else if (ambient) {
        p.vx += (Math.sin(time * 0.3 + p.r * 30) * 7 - p.vx) * dt; p.vy += (-5 - p.s * 1.2 - p.vy) * dt; want = 0.16 + 0.3 * Math.abs(Math.sin(time * 0.7 + p.r * 20));
        if (p.y < -10) { p.y = h + 8; p.x = Math.random() * w; } if (p.x < -10) p.x = w + 8; if (p.x > w + 10) p.x = -8;
      } else if (mode === 'gather' && !Number.isNaN(p.tx)) {
        // They arrive one after another, hold the word while the real text fades in, then let go.
        if (since < 2.7) { const go = Math.max(0, since - p.r * 0.5); const k = Math.min(46, 6 + go * 34); p.vx += ((p.tx - p.x) * k - p.vx * (4 + go * 6)) * dt; p.vy += ((p.ty - p.y) * k - p.vy * (4 + go * 6)) * dt; want = Math.min(0.95, 0.2 + go); }
        else { p.vx += Math.sin(p.r * 60) * 50 * dt; p.vy += (-30 * p.r - 8) * dt; want = 0; }
      }
      p.x += p.vx * dt; p.y += p.vy * dt; p.a += ((mode === 'dark' ? 0 : want) - p.a) * Math.min(1, dt * 3.2);
    }
    for (const s of sparks) { s.life += dt; s.vx *= Math.exp(-dt * 1.7); s.vy = s.vy * Math.exp(-dt * 1.7) + 70 * dt; s.x += s.vx * dt; s.y += s.vy * dt; }
    sparks = sparks.filter((s) => s.life < s.max);
  };
  const draw = () => {
    g.clearRect(0, 0, w, h); g.globalCompositeOperation = 'lighter';
    for (const p of parts) { if (p.a < 0.012) continue; g.globalAlpha = p.a; g.drawImage(dots[p.c], p.x - p.s, p.y - p.s, p.s * 2, p.s * 2); }
    for (const s of sparks) { const k = 1 - s.life / s.max; g.globalAlpha = k; const r = s.s * (0.4 + k * 0.6); g.drawImage(dots[s.c], s.x - r, s.y - r, r * 2, r * 2); }
    g.globalAlpha = 1; drawEdge(); g.globalCompositeOperation = 'source-over';
  };
  const tick = (now: number) => {
    if (gone) return;
    raf = requestAnimationFrame(tick);
    if (o.motion === 'light' && now - last < 31) return;
    const ms = last ? now - last : 16; last = now;
    if (ms < 400) o.onFrame?.(ms);
    // A slow frame is caught up in small steps, so the light keeps time with the sound and the words.
    let left = Math.min(ms / 1000, 0.25); while (left > 0) { step(Math.min(left, 0.034)); left -= 0.034; }
    draw();
  };
  if (still) draw(); else raf = requestAnimationFrame(tick);

  return {
    scene(next) { if (next !== mode) { mode = next; since = 0; if (still) draw(); } },
    burst(x, y, strength = 1) {
      if (still) return;
      flash = Math.min(1, flash + 0.75 * strength);
      const n = Math.round((o.motion === 'full' ? 130 : 36) * strength);
      for (let i = 0; i < n; i += 1) { const a = Math.random() * Math.PI * 2; const v = rnd(40, 520) * (0.6 + 0.4 * strength); sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 70, s: rnd(3, 11), c: Math.floor(Math.random() * 4), life: 0, max: rnd(0.6, 1.7) }); }
    },
    word: setWord,
    centre(x, y) { cx = x; cy = y; },
    resize() { size(); if (still) draw(); },
    dispose() { gone = true; cancelAnimationFrame(raf); },
  };
}
