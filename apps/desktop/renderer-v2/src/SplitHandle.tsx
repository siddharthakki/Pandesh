import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HANDLE_PX, KEY_STEP_PX, MIN_PANE_PX, MIN_PANEL_PX, canSplit, clampPaneWidth, clampPanelWidth, effectivePaneWidth, maxPaneWidth, readSavedPaneWidth, readSavedPanelWidth, savePaneWidth, savePanelWidth, type PanelMode } from './splitLayout';

/** Whether the floating panel shows a side pane (Workshop or Activity) beside the chat: it then has its own, wider width. */
const panelMode = (el: HTMLElement | null): PanelMode => (el?.querySelector('.ws-panel:not([data-mode="full"]), .tl') ? 'wide' : 'plain');
const VAR: Record<PanelMode, string> = { plain: '--stage-panel-w', wide: '--stage-panel-w-wide' };

/**
 * The floating Stage panel's right edge: drag it (or use the arrow keys) to make the whole panel wider or narrower.
 * The width is remembered separately with and without a side pane open; double-click returns to the default, which
 * follows the window size.
 */
export function PanelEdge({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  const [dragging, setDragging] = useState(false);
  const raf = useRef(0);
  const live = useRef(0);
  const mode = useRef<PanelMode>('plain');

  // Apply both saved widths once, clamped to this window; re-clamp when the window shrinks.
  useEffect(() => {
    const apply = () => {
      const el = target.current; if (!el) return;
      for (const m of ['plain', 'wide'] as const) {
        const saved = readSavedPanelWidth(m);
        if (saved == null) el.style.removeProperty(VAR[m]); else el.style.setProperty(VAR[m], `${clampPanelWidth(saved, window.innerWidth, el.getBoundingClientRect().left)}px`);
      }
    };
    apply();
    window.addEventListener('resize', apply);
    return () => { window.removeEventListener('resize', apply); if (raf.current) cancelAnimationFrame(raf.current); };
  }, [target]);

  const set = (px: number) => {
    const el = target.current; if (!el) return;
    live.current = clampPanelWidth(px, window.innerWidth, el.getBoundingClientRect().left);
    if (!raf.current) raf.current = requestAnimationFrame(() => { raf.current = 0; target.current?.style.setProperty(VAR[mode.current], `${live.current}px`); });
  };
  const commit = () => { savePanelWidth(mode.current, live.current); target.current?.style.setProperty(VAR[mode.current], `${live.current}px`); window.dispatchEvent(new Event('resize')); };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !target.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    mode.current = panelMode(target.current);
    live.current = Math.round(target.current.getBoundingClientRect().width);
    setDragging(true);
    e.preventDefault();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !target.current) return;
    set(e.clientX - target.current.getBoundingClientRect().left);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0; }
    setDragging(false);
    commit();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = target.current; if (!el) return;
    const step = e.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX;
    const w = el.getBoundingClientRect().width;
    const next = e.key === 'ArrowRight' ? w + step : e.key === 'ArrowLeft' ? w - step : e.key === 'Home' ? MIN_PANEL_PX : e.key === 'End' ? Number.POSITIVE_INFINITY : null;
    if (next == null) return;
    e.preventDefault();
    mode.current = panelMode(el);
    live.current = clampPanelWidth(next, window.innerWidth, el.getBoundingClientRect().left);
    commit();
  };
  const reset = () => {
    const el = target.current; if (!el) return;
    const m = panelMode(el);
    savePanelWidth(m, null); el.style.removeProperty(VAR[m]); window.dispatchEvent(new Event('resize'));
  };

  return (
    <div
      className={`panel-edge${dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the panel. Drag, or use the arrow keys; Home and End jump to the limits; double-click resets."
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      onDoubleClick={reset}
    />
  );
}

/**
 * Resizable split between the chat column and the side pane. `reserved` is the width of any fixed pane that sits
 * to the right of the resizable one. While dragging, only a CSS variable on the wrapper changes (once per animation
 * frame); React state is updated when the drag or key press ends.
 */
export function useSidePaneSplit(active: boolean, reserved: number) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState(0);
  const [saved, setSaved] = useState<number | null>(() => readSavedPaneWidth());
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setArea(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => { const w = entries[0]?.contentRect.width; if (w != null) setArea(Math.round(w)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const avail = Math.max(0, area - reserved);
  // Until the first measurement there is no basis to split: behave as before.
  const split = active && area > 0 && canSplit(avail);
  const cramped = active && area > 0 && !split;
  const width = split ? effectivePaneWidth(saved, avail) : 0;

  const setVar = useCallback((px: number) => { wrapRef.current?.style.setProperty('--split-w', `${px}px`); }, []);
  useEffect(() => { if (split) setVar(width); }, [split, width, setVar]);

  const commit = useCallback((px: number) => { const v = clampPaneWidth(px, avail); setSaved(v); savePaneWidth(v); setVar(v); }, [avail, setVar]);
  const reset = useCallback(() => { setSaved(null); savePaneWidth(null); }, []);

  return { wrapRef, split, cramped, width, avail, reserved, dragging, setDragging, setVar, commit, reset };
}

type Split = ReturnType<typeof useSidePaneSplit>;

export function SplitHandle({ s }: { s: Split }) {
  const raf = useRef(0);
  const live = useRef(s.width);
  const handleRef = useRef<HTMLDivElement>(null);

  const apply = (px: number) => {
    live.current = clampPaneWidth(px, s.avail);
    handleRef.current?.setAttribute('aria-valuenow', String(live.current));
    if (!raf.current) raf.current = requestAnimationFrame(() => { raf.current = 0; s.setVar(live.current); });
  };
  useEffect(() => () => { if (raf.current) cancelAnimationFrame(raf.current); }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = s.width;
    s.setDragging(true);
    e.preventDefault();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!s.dragging || !s.wrapRef.current) return;
    // The Stage panel draws its content zoomed (0.9): pointer positions are screen pixels, the width is CSS pixels.
    const box = s.wrapRef.current.getBoundingClientRect();
    const scale = s.wrapRef.current.clientWidth > 0 ? box.width / s.wrapRef.current.clientWidth : 1;
    apply((box.right - e.clientX) / scale - s.reserved - HANDLE_PX / 2);
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!s.dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0; }
    s.setDragging(false);
    s.commit(live.current);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX;
    // The handle is the pane's left edge: Left moves it left (pane wider), Right moves it right (pane narrower).
    const next = e.key === 'ArrowLeft' ? s.width + step : e.key === 'ArrowRight' ? s.width - step : e.key === 'Home' ? MIN_PANE_PX : e.key === 'End' ? maxPaneWidth(s.avail) : null;
    if (next == null) return;
    e.preventDefault();
    s.commit(next);
  };

  return (
    <div
      ref={handleRef}
      className={`split-handle${s.dragging ? ' dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side pane. Arrow keys move it, Home and End jump to the limits, double-click resets."
      aria-valuemin={MIN_PANE_PX}
      aria-valuemax={maxPaneWidth(s.avail)}
      aria-valuenow={s.width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      onDoubleClick={s.reset}
    />
  );
}
