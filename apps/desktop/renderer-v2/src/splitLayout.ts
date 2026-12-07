/** Resizable split between the chat column and the side pane (Workshop or Activity). Pure helpers, no DOM. */
export const MIN_CHAT_PX = 360;
export const MIN_PANE_PX = 320;
export const HANDLE_PX = 8;
export const KEY_STEP_PX = 24;
export const SPLIT_STORAGE_KEY = 'pandesh.v2.sidePaneWidth';

/** True when the area is wide enough for the chat minimum, the pane minimum and the handle. */
export function canSplit(areaWidth: number): boolean {
  return areaWidth >= MIN_CHAT_PX + MIN_PANE_PX + HANDLE_PX;
}

/** Widest the pane may be: the chat keeps its minimum. */
export function maxPaneWidth(areaWidth: number): number {
  return Math.max(MIN_PANE_PX, areaWidth - MIN_CHAT_PX - HANDLE_PX);
}

/** Keeps a pane width between its minimum and what leaves the chat its minimum. Non-finite input gives the minimum. */
export function clampPaneWidth(px: number, areaWidth: number): number {
  const v = Number.isFinite(px) ? px : MIN_PANE_PX;
  return Math.round(Math.min(maxPaneWidth(areaWidth), Math.max(MIN_PANE_PX, v)));
}

/** Default pane width: chat about 45% on narrower areas, about 40% on wide ones. */
export function defaultPaneWidth(areaWidth: number): number {
  const chatShare = areaWidth < 1100 ? 0.45 : 0.4;
  return clampPaneWidth(areaWidth * (1 - chatShare) - HANDLE_PX, areaWidth);
}

/** The width to use: the saved one clamped to the area, or the default when nothing valid is saved. */
export function effectivePaneWidth(saved: number | null | undefined, areaWidth: number): number {
  return saved != null && Number.isFinite(saved) && saved > 0 ? clampPaneWidth(saved, areaWidth) : defaultPaneWidth(areaWidth);
}

/** The floating Stage panel (chat over the galaxy): its own width, dragged at its right edge. */
export const MIN_PANEL_PX = 480;
export const PANEL_MARGIN_PX = 60;
export const PANEL_STORAGE_KEY = { plain: 'pandesh.v2.stagePanelWidth', wide: 'pandesh.v2.stagePanelWidthWithPane' } as const;
export type PanelMode = keyof typeof PANEL_STORAGE_KEY;

/** Keeps the panel between its minimum and the window minus a margin (the Room tab and the galaxy stay reachable). */
export function clampPanelWidth(px: number, viewportWidth: number, left = 20): number {
  const max = Math.max(MIN_PANEL_PX, viewportWidth - left - PANEL_MARGIN_PX);
  const v = Number.isFinite(px) ? px : MIN_PANEL_PX;
  return Math.round(Math.min(max, Math.max(MIN_PANEL_PX, v)));
}

export function readSavedPanelWidth(mode: PanelMode): number | null {
  try {
    const n = Number(localStorage.getItem(PANEL_STORAGE_KEY[mode]) ?? NaN);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

export function savePanelWidth(mode: PanelMode, px: number | null): void {
  try { if (px == null) localStorage.removeItem(PANEL_STORAGE_KEY[mode]); else localStorage.setItem(PANEL_STORAGE_KEY[mode], String(Math.round(px))); } catch { /* ignore */ }
}

export function readSavedPaneWidth(): number | null {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

export function savePaneWidth(px: number | null): void {
  try { if (px == null) localStorage.removeItem(SPLIT_STORAGE_KEY); else localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(px))); } catch { /* ignore */ }
}
