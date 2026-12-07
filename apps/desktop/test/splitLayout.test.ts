import { describe, expect, it } from 'vitest';
import { HANDLE_PX, MIN_CHAT_PX, MIN_PANE_PX, MIN_PANEL_PX, PANEL_MARGIN_PX, canSplit, clampPaneWidth, clampPanelWidth, defaultPaneWidth, effectivePaneWidth } from '../renderer-v2/src/splitLayout';

describe('split layout helpers', () => {
  it('splits only when both minimums and the handle fit', () => {
    expect(canSplit(MIN_CHAT_PX + MIN_PANE_PX + HANDLE_PX)).toBe(true);
    expect(canSplit(MIN_CHAT_PX + MIN_PANE_PX + HANDLE_PX - 1)).toBe(false);
  });
  it('clamps so the chat keeps its minimum and the pane its own', () => {
    expect(clampPaneWidth(5000, 1000)).toBe(1000 - MIN_CHAT_PX - HANDLE_PX);
    expect(clampPaneWidth(10, 1000)).toBe(MIN_PANE_PX);
    expect(clampPaneWidth(Number.NaN, 1000)).toBe(MIN_PANE_PX);
  });
  it('default gives the chat about 45% when narrow and 40% when wide, within the minimums', () => {
    const narrow = defaultPaneWidth(900);
    expect(narrow).toBeGreaterThanOrEqual(MIN_PANE_PX);
    expect((900 - narrow) / 900).toBeGreaterThanOrEqual(0.44);
    const wide = defaultPaneWidth(1600);
    expect(Math.abs((1600 - wide) / 1600 - 0.4)).toBeLessThan(0.01);
    expect(1600 - wide).toBeGreaterThanOrEqual(MIN_CHAT_PX);
  });
  it('uses the saved width clamped to the current area, else the default', () => {
    expect(effectivePaneWidth(null, 1200)).toBe(defaultPaneWidth(1200));
    expect(effectivePaneWidth(0, 1200)).toBe(defaultPaneWidth(1200));
    expect(effectivePaneWidth(700, 1200)).toBe(700);
    expect(effectivePaneWidth(900, 800)).toBe(800 - MIN_CHAT_PX - HANDLE_PX);
  });

  it('keeps the floating panel between its minimum and the window minus a margin', () => {
    expect(clampPanelWidth(5000, 1600, 20)).toBe(1600 - 20 - PANEL_MARGIN_PX);
    expect(clampPanelWidth(100, 1600, 20)).toBe(MIN_PANEL_PX);
    expect(clampPanelWidth(900, 1600, 20)).toBe(900);
    expect(clampPanelWidth(Number.NaN, 1600, 20)).toBe(MIN_PANEL_PX);
    expect(clampPanelWidth(900, 400, 20)).toBe(MIN_PANEL_PX);
  });
});
