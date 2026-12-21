/**
 * Exploring the brain: wheel / pinch to zoom, drag to turn, hover for a name card, click to pick a star and open it,
 * name labels on the biggest stars once you are close. Keys: + / - zoom, 0 overview, Esc lets go of a picked star.
 *
 * Owner input only: nothing here lights stars up (that stays reserved for what Pandesh really read).
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { StageController } from './stageModel';
import type { StageGraph, StageNode } from './stageTypes';

export const LABEL_COUNT = 14;
/** Labels show once zoomed in this far (or while a star is picked). */
export const LABEL_ZOOM = 1.3;
const DRAG_PX = 5;

export interface BrainExplorer {
  hover: { node: StageNode } | null;
  picked: StageNode | null;
  /** True when not at the overview (zoomed or a star picked): shows the Overview button. */
  explored: boolean;
  overview(): void;
  tooltipRef: RefObject<HTMLDivElement | null>;
  labelsRef: RefObject<HTMLDivElement | null>;
}

export function useBrainExplorer(
  controller: StageController,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  graph: StageGraph,
  onOpenNode?: (node: StageNode) => void,
): BrainExplorer {
  const nodes = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const [hover, setHover] = useState<{ node: StageNode } | null>(null);
  const [picked, setPicked] = useState<StageNode | null>(null);
  const [explored, setExplored] = useState(false);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const labelsRef = useRef<HTMLDivElement | null>(null);
  const hoverId = useRef<string | null>(null);
  const pickedId = useRef<string | null>(null);
  const openRef = useRef(onOpenNode); openRef.current = onOpenNode;

  const syncExplored = () => { const e = controller.engine; setExplored(Boolean(e && (Math.abs(e.getZoom() - 1) > 0.02 || pickedId.current))); };
  const pick = (id: string | null) => {
    pickedId.current = id; controller.engine?.select(id);
    const node = id ? nodes.get(id) ?? null : null;
    setPicked(node); syncExplored();
    if (node) openRef.current?.(node);
  };
  const overview = () => { pickedId.current = null; setPicked(null); controller.engine?.resetView(); setExplored(false); };

  // Pointer and wheel on the canvas.
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; moved: boolean } | null = null;
    let pinch = 0;
    const local = (e: PointerEvent | WheelEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const onWheel = (e: WheelEvent) => { e.preventDefault(); controller.engine?.zoomBy(Math.exp(-e.deltaY * 0.0015)); syncExplored(); };
    const onDown = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, local(e));
      if (pointers.size === 1) down = { ...local(e), moved: false };
      if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e); const engine = controller.engine; if (!engine) return;
      const prev = pointers.get(e.pointerId);
      if (prev) {
        pointers.set(e.pointerId, p);
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (pinch > 0) engine.zoomBy(d / pinch); pinch = d; if (down) down.moved = true; syncExplored(); return;
        }
        if (down && (down.moved || Math.hypot(p.x - down.x, p.y - down.y) > DRAG_PX)) {
          down.moved = true; engine.orbit(p.x - prev.x, p.y - prev.y); canvas.style.cursor = 'grabbing';
          if (hoverId.current) { hoverId.current = null; setHover(null); }
          return;
        }
      }
      engine.hold();
      const id = engine.pick(p.x, p.y);
      if (id !== hoverId.current) { hoverId.current = id; const node = id ? nodes.get(id) : undefined; setHover(node ? { node } : null); }
      canvas.style.cursor = id ? 'pointer' : 'grab';
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId); pinch = 0;
      if (down && !down.moved && pointers.size === 0) { const p = local(e); pick(controller.engine?.pick(p.x, p.y) ?? hoverId.current); }
      if (pointers.size === 0) { down = null; canvas.style.cursor = hoverId.current ? 'pointer' : 'grab'; }
    };
    const onLeave = () => { if (hoverId.current) { hoverId.current = null; setHover(null); } };
    const onDbl = () => overview();
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp); canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('dblclick', onDbl);
    canvas.style.cursor = 'grab'; canvas.style.touchAction = 'none';
    return () => {
      canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave); canvas.removeEventListener('dblclick', onDbl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, canvasRef, nodes]);

  // Keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input,textarea,[contenteditable="true"]')) return;
      if (document.body.classList.contains('stage-panel')) return; // Build 266: keys belong to the glass panel while it is open
      const engine = controller.engine; if (!engine) return;
      if (e.key === '+' || e.key === '=') { engine.zoomBy(1.25); syncExplored(); }
      else if (e.key === '-' || e.key === '_') { engine.zoomBy(0.8); syncExplored(); }
      else if (e.key === '0') overview();
      else if (e.key === 'Escape' && pickedId.current) { e.stopImmediatePropagation(); pick(null); }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, nodes]);

  // Per frame: the tooltip follows its star; name labels on the biggest stars when close.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const engine = controller.engine;
      const tip = tooltipRef.current;
      if (engine) engine.hover(hoverId.current);
      if (engine && tip && hoverId.current) {
        const s = engine.nodeScreen(hoverId.current);
        if (s) tip.style.transform = `translate(${Math.round(s.x + 16)}px, ${Math.round(s.y - 12)}px)`;
      }
      const box = labelsRef.current;
      if (engine && box) {
        const show = engine.getZoom() >= LABEL_ZOOM || pickedId.current !== null;
        const o = engine.orbScreen();
        const list = show ? engine.labelled(LABEL_COUNT + 6).filter((l) => Math.hypot(l.x - o.x, l.y - o.y) > o.r * 1.05 && l.id !== hoverId.current) : [];
        // No two labels on the same spot (the bigger star wins), and no two with the same name next to each other.
        const placed: Array<{ x: number; y: number }> = [];
        const kept = list.filter((l) => { if (placed.some((q) => Math.abs(q.y - l.y) < 16 && Math.abs(q.x - l.x) < 130)) return false; placed.push(l); return true; }).slice(0, LABEL_COUNT);
        while (box.children.length < LABEL_COUNT) { const d = document.createElement('div'); d.className = 'pstage-label'; box.appendChild(d); }
        for (let i = 0; i < LABEL_COUNT; i++) {
          const el = box.children[i] as HTMLElement; const l = kept[i];
          if (!l) { el.style.opacity = '0'; continue; }
          const n = nodes.get(l.id);
          if (el.dataset.id !== l.id) { el.dataset.id = l.id; el.textContent = n?.label ?? l.id; el.dataset.kind = n?.kind ?? ''; }
          el.style.opacity = l.id === pickedId.current ? '1' : '0.82';
          el.style.transform = `translate(${Math.round(l.x + 8 + l.size * 0.25)}px, ${Math.round(l.y - 8)}px)`;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [controller, nodes]);

  return { hover, picked, explored, overview, tooltipRef, labelsRef };
}
