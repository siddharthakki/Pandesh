/**
 * The spells, on their own canvas above the glass: light gathers at the wand, flies to the step it starts, keeps flowing
 * while that step really runs, and bursts in slow motion with falling petals when it is really done.
 *
 * It draws what it is told and knows nothing about setup. With nothing to show it stops drawing altogether.
 */
import type { Motion } from './unboxingModel';

export type Point = { x: number; y: number };
export interface SpellLayer {
  /** Light gathers for this long at a place that is asked for in every frame: the wand moves while it does. */
  charge(at: () => Point | null, ms: number): void;
  /** A bolt from the wand to its target. */
  bolt(from: Point, to: Point, strength?: number): void;
  /** Light flows from one place to another until called with null. The places are asked for again and again: a panel may move. */
  stream(path: { from: () => Point | null; to: () => Point | null } | null): void;
  /** The payoff: a slow-motion burst with rings, and petals when it is a big one. */
  burst(at: Point, petals: number): void;
  /** The spell comes apart: everything in the air falls and fades. */
  fizzle(at: Point): void;
  resize(): void;
  dispose(): void;
}

const RGB = ['64,232,214', '160,128,255', '236,246,255', '255,170,214'] as const;
interface Mote { a: Point; b: Point; bend: number; t: number; speed: number; s: number; c: number; wob: number }
interface Bit { x: number; y: number; vx: number; vy: number; s: number; c: number; life: number; max: number; g: number }
interface Petal { x: number; y: number; vy: number; s: number; r: number; spin: number; sway: number; life: number; max: number }
interface Ring { x: number; y: number; life: number; max: number; to: number }

/** A point on the arc from a to b, lifted sideways by `bend`. */
const arc = (a: Point, b: Point, bend: number, t: number): Point => {
  const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2 - Math.hypot(b.x - a.x, b.y - a.y) * bend; const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * mx + t * t * b.x, y: u * u * a.y + 2 * u * t * my + t * t * b.y };
};

export function createSpellLayer(canvas: HTMLCanvasElement, motion: Motion): SpellLayer | null {
  const g = motion === 'still' ? null : canvas.getContext('2d');
  if (!g) return null;
  const rich = motion === 'full'; const dpr = Math.min(window.devicePixelRatio || 1, rich ? 1.5 : 1);
  let w = 1; let h = 1; let raf = 0; let last = 0; let gone = false; let slow = 0; let owed = 0;
  let motes: Mote[] = []; let bits: Bit[] = []; let petals: Petal[] = []; let rings: Ring[] = [];
  let flow: Parameters<SpellLayer['stream']>[0] = null; let gather: { from: () => Point | null; at: Point; left: number; all: number } | null = null;
  const rnd = (a: number, b: number) => a + Math.random() * (b - a);
  const dots = RGB.map((rgb) => {
    const c = document.createElement('canvas'); c.width = 32; c.height = 32; const k = c.getContext('2d');
    if (k) { const f = k.createRadialGradient(16, 16, 0, 16, 16, 16); f.addColorStop(0, 'rgba(255,255,255,1)'); f.addColorStop(0.2, `rgba(${rgb},.9)`); f.addColorStop(0.5, `rgba(${rgb},.2)`); f.addColorStop(1, `rgba(${rgb},0)`); k.fillStyle = f; k.fillRect(0, 0, 32, 32); }
    return c;
  });
  const size = () => { w = canvas.clientWidth || window.innerWidth; h = canvas.clientHeight || window.innerHeight; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); g.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  const dot = (c: number, x: number, y: number, r: number, a: number) => { g.globalAlpha = Math.max(0, Math.min(1, a)); g.drawImage(dots[c], x - r, y - r, r * 2, r * 2); };
  const splash = (at: Point, n: number, fast: number, life: number, gravity: number) => { for (let i = 0; i < n; i += 1) { const a = Math.random() * Math.PI * 2; const v = fast * Math.random() ** 0.6; bits.push({ x: at.x, y: at.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: rnd(3, 12), c: Math.floor(Math.random() * 4), life: 0, max: rnd(life * 0.45, life), g: gravity }); } };

  const step = (dt: number) => {
    if (gather) { gather.at = gather.from() ?? gather.at;
      gather.left -= dt; const k = 1 - Math.max(0, gather.left) / gather.all; owed += dt * (rich ? 130 : 40) * (0.3 + k);
      while (owed > 1) { owed -= 1; const a = Math.random() * Math.PI * 2; const d = rnd(70, 210); motes.push({ a: { x: gather.at.x + Math.cos(a) * d, y: gather.at.y + Math.sin(a) * d }, b: gather.at, bend: rnd(-0.5, 0.5), t: 0, speed: rnd(1.6, 2.6), s: rnd(2, 6), c: Math.floor(Math.random() * 3), wob: 0 }); }
      if (gather.left <= 0) gather = null;
    } else if (flow) {
      const from = flow.from(); const to = flow.to(); owed += dt * (rich ? 62 : 20);
      while (owed > 1) { owed -= 1; if (from && to) motes.push({ a: from, b: to, bend: rnd(0.1, 0.3), t: 0, speed: rnd(0.55, 0.95), s: rnd(2, 6.5), c: Math.floor(Math.random() * 3), wob: rnd(4, 16) }); }
    }
    for (const m of motes) m.t += m.speed * dt * (0.45 + m.t * 1.2);
    motes = motes.filter((m) => m.t < 1);
    // Slow motion: just after a payoff the burst almost hangs in the air.
    slow = Math.max(0, slow - dt); const s = slow > 0 ? 0.3 : 1;
    for (const b of bits) { const d = dt * s; b.life += d; const drag = Math.exp(-d * 1.9); b.vx *= drag; b.vy = b.vy * drag + b.g * d; b.x += b.vx * d; b.y += b.vy * d; }
    bits = bits.filter((b) => b.life < b.max);
    for (const r of rings) r.life += dt * (slow > 0 ? 0.6 : 1); rings = rings.filter((r) => r.life < r.max);
    for (const p of petals) { p.life += dt; p.y += p.vy * dt; p.x += Math.sin(p.life * 1.3 + p.sway) * 34 * dt; p.r += p.spin * dt; } petals = petals.filter((p) => p.life < p.max && p.y < h + 20);
  };
  const draw = () => {
    g.clearRect(0, 0, w, h); g.globalCompositeOperation = 'lighter';
    for (const m of motes) { const p = arc(m.a, m.b, m.bend, m.t); const o = m.wob ? Math.sin(m.t * 14 + m.speed * 20) * m.wob * (1 - m.t) : 0; dot(m.c, p.x, p.y + o, m.s * (0.6 + m.t * 0.7), Math.min(1, m.t * 7) * 0.95); }
    if (gather) { const k = 1 - gather.left / gather.all; const pulse = 1 + 0.16 * Math.sin(k * 34); dot(0, gather.at.x, gather.at.y, (16 + 56 * k) * pulse, 0.7); dot(2, gather.at.x, gather.at.y, (7 + 20 * k) * pulse, 1); }
    for (const b of bits) { const k = 1 - b.life / b.max; dot(b.c, b.x, b.y, b.s * (0.4 + k * 0.7), k); }
    for (const r of rings) { if (r.life <= 0) continue; const k = r.life / r.max; const e = 1 - (1 - k) ** 3; g.globalAlpha = (1 - k) * 0.65; g.strokeStyle = 'rgb(150,250,238)'; g.lineWidth = 1 + 5 * (1 - k); g.beginPath(); g.arc(r.x, r.y, r.to * e, 0, Math.PI * 2); g.stroke(); }
    g.globalCompositeOperation = 'source-over';
    for (const p of petals) { g.globalAlpha = Math.min(1, p.life * 2, (p.max - p.life) * 1.2) * 0.85; g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.scale(1, 0.35 + 0.65 * Math.abs(Math.cos(p.r * 0.8))); g.fillStyle = p.s > 6.5 ? '#ffc4de' : '#e7a7ff'; g.beginPath(); g.moveTo(0, -p.s); g.bezierCurveTo(p.s, -p.s * 0.6, p.s * 0.8, p.s * 0.7, 0, p.s); g.bezierCurveTo(-p.s * 0.8, p.s * 0.7, -p.s, -p.s * 0.6, 0, -p.s); g.fill(); g.restore(); }
    g.globalAlpha = 1;
  };
  const busy = () => Boolean(flow || gather || motes.length || bits.length || petals.length || rings.length);
  const tick = (now: number) => {
    if (gone) return;
    if (!busy()) { raf = 0; last = 0; owed = 0; g.clearRect(0, 0, w, h); return; }
    raf = requestAnimationFrame(tick);
    if (!rich && now - last < 31) return;
    let left = last ? Math.min((now - last) / 1000, 0.2) : 0.016; last = now;
    while (left > 0) { step(Math.min(left, 0.034)); left -= 0.034; }
    draw();
  };
  const wake = () => { if (!raf && !gone) raf = requestAnimationFrame(tick); };

  return {
    charge(from, ms) { const at = from(); if (!at) return; gather = { from, at, left: ms / 1000, all: ms / 1000 }; wake(); },
    bolt(from, to, strength = 1) {
      const n = Math.round((rich ? 90 : 26) * strength); const bend = rnd(0.16, 0.26);
      for (let i = 0; i < n; i += 1) { const k = i / n; motes.push({ a: from, b: to, bend: bend + rnd(-0.03, 0.03) * k, t: 0.001, speed: 3.1 - k * 1.7, s: (12 - k * 9) * (0.6 + strength * 0.4), c: i < n * 0.2 ? 2 : i % 3, wob: k * 14 }); }
      splash(from, Math.round(n * 0.4), 240, 0.7, 40); wake();
    },
    stream(path) { flow = path; if (path) wake(); },
    burst(at, count) {
      slow = 0.9; splash(at, rich ? 190 : 50, 760, 2.4, 60);
      for (let i = 0; i < 3; i += 1) rings.push({ x: at.x, y: at.y, life: -i * 0.16, max: 1.3, to: 130 + i * 110 });
      const n = Math.round(rich ? count : count / 3);
      for (let i = 0; i < n; i += 1) petals.push({ x: Math.random() * w, y: rnd(-h * 0.8, h * 0.55), vy: rnd(70, 150), s: rnd(4, 9), r: rnd(0, 6), spin: rnd(-1.8, 1.8), sway: rnd(0, 6), life: 0, max: rnd(6, 10) });
      wake();
    },
    fizzle(at) { flow = null; gather = null; for (const m of motes) { const p = arc(m.a, m.b, m.bend, m.t); bits.push({ x: p.x, y: p.y, vx: rnd(-20, 20), vy: 10, s: m.s, c: 1, life: 0, max: rnd(0.6, 1.3), g: 260 }); } motes = []; splash(at, 14, 90, 0.9, 220); wake(); },
    resize: size,
    dispose() { gone = true; cancelAnimationFrame(raf); },
  };
}
