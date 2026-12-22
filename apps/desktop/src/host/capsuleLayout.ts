/**
 * Where task windows go (owner 2026-12-22: "the windows should open properly", not in a pile). Pure geometry, no Electron.
 *
 * A window takes a free spot that covers nothing. When there is none, the windows the person has not placed by hand share the
 * screen in a grid, smaller if needed. A window placed by hand is never moved; it is only something to stay clear of.
 */
import type { Rect } from './companionLayout';

export interface Size { width: number; height: number }
export const TIDY_GAP = 16;
/** Sizes tried from comfortable to smallest: the grid keeps the largest that fits everybody. */
const SCALES = [1, 0.92, 0.84, 0.76, 0.68, 0.6];

const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
export const covers = (r: Rect, others: readonly Rect[]): number => others.reduce((sum, o) => sum + overlap(r, o), 0);

/** The cells of a grid for windows of this size, from the right edge inwards, top to bottom. */
function cells(area: Rect, size: Size): Rect[] {
  const cols = Math.max(1, Math.floor((area.width - TIDY_GAP) / (size.width + TIDY_GAP)));
  const rows = Math.max(1, Math.floor((area.height - TIDY_GAP) / (size.height + TIDY_GAP)));
  const out: Rect[] = [];
  for (let c = 0; c < cols; c += 1) for (let r = 0; r < rows; r += 1) out.push({ x: area.x + area.width - (c + 1) * (size.width + TIDY_GAP), y: area.y + TIDY_GAP + r * (size.height + TIDY_GAP), ...size });
  return out;
}

const sizes = (area: Rect, want: Size, min: Size): Size[] => {
  const out: Size[] = [];
  for (const s of SCALES) {
    const size = { width: Math.round(Math.min(area.width - 2 * TIDY_GAP, Math.max(min.width, want.width * s))), height: Math.round(Math.min(area.height - 2 * TIDY_GAP, Math.max(min.height, want.height * s))) };
    if (!out.some((o) => o.width === size.width && o.height === size.height)) out.push(size);
  }
  return out;
};

/** A spot for one more window that covers none of `taken`, at the wanted size; null when there is none. */
export function freeSpot(area: Rect, taken: readonly Rect[], want: Size): Rect | null {
  const size = { width: Math.min(want.width, area.width - 2 * TIDY_GAP), height: Math.min(want.height, area.height - 2 * TIDY_GAP) };
  const xs = new Set(cells(area, size).map((c) => c.x));
  const ys = new Set(cells(area, size).map((c) => c.y));
  // Also right beside and below what is already there, so a free strip between two windows is found.
  for (const t of taken) { xs.add(t.x - TIDY_GAP - size.width); xs.add(t.x + t.width + TIDY_GAP); ys.add(t.y); ys.add(t.y + t.height + TIDY_GAP); ys.add(t.y - TIDY_GAP - size.height); }
  for (const x of [...xs].sort((a, b) => b - a)) for (const y of [...ys].sort((a, b) => a - b)) {
    if (x < area.x || y < area.y || x + size.width > area.x + area.width || y + size.height > area.y + area.height) continue;
    const r = { x, y, ...size };
    if (covers(r, taken) === 0) return r;
  }
  return null;
}

/**
 * Places for `count` windows together. The largest size whose cells hold everybody without covering a hand-placed window wins; when
 * no size manages that, the smallest one, covering as little as possible, and never two of these windows on one another while
 * there are enough cells. Beyond that the extra ones step down from the last cell.
 */
export function tile(area: Rect, count: number, obstacles: readonly Rect[], want: Size, min: Size): Rect[] {
  if (count <= 0) return [];
  let best: Rect[] = [];
  for (const size of sizes(area, want, min)) {
    const all = cells(area, size).map((c) => ({ c, bad: covers(c, obstacles) }));
    const clear = all.filter((x) => x.bad === 0).map((x) => x.c);
    if (clear.length >= count) return clear.slice(0, count);
    best = [...all].sort((a, b) => a.bad - b.bad).map((x) => x.c);
  }
  const out = best.slice(0, count);
  for (let i = out.length; i < count; i += 1) {
    const last = out[i - 1]!;
    out.push({ ...last, x: Math.max(area.x, last.x - 28), y: Math.min(area.y + area.height - last.height, last.y + 28) });
  }
  return out;
}

/** How many windows fit at their smallest without covering each other or a hand-placed one; at least one. */
export function capacity(area: Rect, handPlaced: readonly Rect[], min: Size): number {
  return Math.max(1, cells(area, min).filter((c) => covers(c, handPlaced) === 0).length);
}
