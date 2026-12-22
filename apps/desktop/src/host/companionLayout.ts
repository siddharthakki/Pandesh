/**
 * Where the desktop panda and its chat panel sit on screen (pure; tested in apps/desktop/test/desktopCompanion.test.ts).
 *
 * The panda box sits at the owner's pin and never moves when the panel opens or closes. The panel goes on the side
 * with room, bottom-aligned with the panda, kept inside the display's work area (never under the taskbar). The window
 * is the box around both; the renderer places the panda and the panel inside it at the offsets given here.
 */
export interface Rect { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }

export const PANDA_SIZE = { width: 180, height: 240 } as const;
export const PANEL_SIZE = { width: 380, height: 540 } as const;
export const PANEL_GAP = 8;
/** Room kept above the panda for his speech bubble. Click-through like the rest of the window's empty parts. */
export const BUBBLE_ROOM = 84;

/** Panda size presets (roadmap R8): the scale factor applied to the panda box; the window follows. Unset = normal. */
export const PANDA_SCALES = { small: 0.8, normal: 1, large: 1.25 } as const;
export type PandaSize = keyof typeof PANDA_SCALES;

/** The scale factor of a size preset; an unknown or unset preset is normal. */
export function pandaSizeScale(size: PandaSize | undefined): number {
  return PANDA_SCALES[(size ?? 'normal') as PandaSize] ?? 1;
}

const right = (r: Rect) => r.x + r.width;
const bottom = (r: Rect) => r.y + r.height;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Bottom right of the work area, just above the taskbar. */
export function defaultPin(workArea: Rect): Point {
  return { x: right(workArea) - PANDA_SIZE.width - 24, y: bottom(workArea) - PANDA_SIZE.height };
}

/** The work area the pin belongs to: the one holding the panda's centre, else the nearest. */
export function workAreaFor(pin: Point, workAreas: readonly Rect[]): Rect {
  if (workAreas.length === 0) throw new Error('no display');
  const cx = pin.x + PANDA_SIZE.width / 2; const cy = pin.y + PANDA_SIZE.height / 2;
  const inside = workAreas.find((a) => cx >= a.x && cx < right(a) && cy >= a.y && cy < bottom(a));
  if (inside) return inside;
  const dist = (a: Rect) => Math.hypot(clamp(cx, a.x, right(a)) - cx, clamp(cy, a.y, bottom(a)) - cy);
  return [...workAreas].sort((a, b) => dist(a) - dist(b))[0]!;
}

/** A pin moved fully onto a display (a saved pin from a monitor that is gone, or a drop half off screen). */
export function clampPin(pin: Point, workAreas: readonly Rect[], scale = 1): Point {
  const a = workAreaFor(pin, workAreas);
  return {
    x: Math.round(clamp(pin.x, a.x, right(a) - PANDA_SIZE.width * scale)),
    y: Math.round(clamp(pin.y, a.y, bottom(a) - PANDA_SIZE.height * scale)),
  };
}

export interface CompanionLayout {
  window: Rect;
  /** The panda box, relative to the window. */
  panda: Point;
  /** The panel box relative to the window, or null when closed. */
  panel: (Point & { width: number; height: number }) | null;
  side: 'left' | 'right' | null;
  /** How much of the room above the panda is really on screen: less than BUBBLE_ROOM when he is near the top. */
  headroom: number;
}

export function companionLayout(pin: Point, workArea: Rect, open: boolean, scale = 1): CompanionLayout {
  const pandaAbs: Rect = { x: pin.x, y: pin.y, width: PANDA_SIZE.width * scale, height: PANDA_SIZE.height * scale };
  const headroom = Math.round(clamp(pin.y - workArea.y, 0, BUBBLE_ROOM));
  // Closed, the window keeps one size wherever he is: a walk only moves it. Near the top, the spare room is off screen.
  if (!open) return { window: { ...pandaAbs, y: pandaAbs.y - BUBBLE_ROOM, height: pandaAbs.height + BUBBLE_ROOM }, panda: { x: 0, y: BUBBLE_ROOM }, panel: null, side: null, headroom };

  const height = Math.min(PANEL_SIZE.height, workArea.height);
  const width = Math.min(PANEL_SIZE.width, workArea.width);
  const roomRight = right(workArea) - right(pandaAbs) - PANEL_GAP;
  const roomLeft = pandaAbs.x - workArea.x - PANEL_GAP;
  const side: 'left' | 'right' = roomRight >= width ? 'right' : roomLeft >= width ? 'left' : roomRight >= roomLeft ? 'right' : 'left';
  let px = side === 'right' ? right(pandaAbs) + PANEL_GAP : pandaAbs.x - PANEL_GAP - width;
  px = clamp(px, workArea.x, right(workArea) - width);
  // Bottom-aligned with the panda, then kept inside the work area.
  const py = clamp(bottom(pandaAbs) - height, workArea.y, bottom(workArea) - height);
  const panelAbs: Rect = { x: px, y: py, width, height };

  const x0 = Math.min(pandaAbs.x, panelAbs.x); const y0 = Math.min(pandaAbs.y - headroom, panelAbs.y);
  const x1 = Math.max(right(pandaAbs), right(panelAbs)); const y1 = Math.max(bottom(pandaAbs), bottom(panelAbs));
  return {
    window: { x: Math.round(x0), y: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0) },
    panda: { x: Math.round(pandaAbs.x - x0), y: Math.round(pandaAbs.y - y0) },
    panel: { x: Math.round(panelAbs.x - x0), y: Math.round(panelAbs.y - y0), width, height },
    side,
    headroom,
  };
}

/** Roaming: the next spot of a short walk along the panda's own height, within ±range px of the pin, on screen. */
export function roamTarget(pin: Point, current: Point, workArea: Rect, random: () => number, range = 220, scale = 1): Point {
  const away = Math.abs(current.x - pin.x) > 8;
  if (away) return { x: pin.x, y: pin.y }; // walk back home
  const minX = Math.max(workArea.x, pin.x - range); const maxX = Math.min(right(workArea) - PANDA_SIZE.width * scale, pin.x + range);
  if (maxX - minX < 100) return { x: pin.x, y: pin.y };
  let x = Math.round(minX + random() * (maxX - minX));
  // Too small a step reads as a twitch: at least 100 px (about a second of walking), to whichever side has the room.
  if (Math.abs(x - pin.x) < 100) {
    const left = pin.x - 120; const rightStep = pin.x + 120;
    const preferLeft = x < pin.x;
    if (preferLeft && left >= minX) x = left;
    else if (!preferLeft && rightStep <= maxX) x = rightStep;
    else if (left >= minX) x = left;
    else if (rightStep <= maxX) x = rightStep;
    else return { x: pin.x, y: pin.y };
  }
  return { x, y: pin.y };
}
