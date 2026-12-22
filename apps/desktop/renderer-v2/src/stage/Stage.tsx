/**
 * Build 264 "Pandesh Stage": the voice-first screen. A full-window 3D scene (orb + the owner's brain) with a thin
 * overlay: what was heard and said, cards that fly out of the star they came from, running tasks next to the orb,
 * and a clear "hands on" frame whenever Pandesh is driving an app.
 *
 * Drive it only through a StageController (stageModel.ts). The component never talks to Core.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { loadStage3d } from './loadStage3d';
import { captionOf, type StageController } from './stageModel';
import type { StageCard, StageGraph, StageMode, StageNode, StageState } from './stageTypes';
import { useBrainExplorer } from './useBrainExplorer';
import { STAGE_CSS } from './stageStyles';
import { PandaAvatar } from '../avatar/PandaAvatar';

export interface StageProps {
  controller: StageController;
  graph: StageGraph;
  /** Where stage3d.js lives (default: next to the page). */
  engineSrc?: string;
  onAction?: (cardId: string, actionId: string) => void;
  /** Build 271: the owner closed a card (✕). Without it the card is simply taken off the Stage. */
  onDismiss?: (cardId: string) => void;
  /** Room #395: whether a card has an item to open, and opening it (Room message, worker, routine, mission…). */
  canOpen?: (card: StageCard) => boolean;
  onOpenCard?: (cardId: string) => void;
  /** Build 271: stop the task that is running now (the Stop button in the task list). */
  onStopRun?: () => void;
  onClose?: () => void;
  /** A star was clicked: show what it is (the host turns it into a card, opens the mail, the file, …). */
  onOpenNode?: (node: StageNode) => void;
  /** Extra controls (the demo puts Replay / Mic here). */
  toolbar?: ReactNode;
  /** Build 285: what the stars are, with real counts (bottom-left). */
  legend?: ReactNode;
  /** The phrase the loaded wake model listens for; without one the sleeping Stage names none. */
  wakePhrase?: string;
  /** Build 286: the running matrix (routines, missions, workers), a column on the left. */
  matrix?: ReactNode;
  /** Build 265: the way to the rest of Pandesh (Chat, Work, Settings), beside the name. */
  menu?: ReactNode;
  /** Build 265: a text box under the captions, for typing to Pandesh without leaving the Stage. */
  composer?: ReactNode;
  /** Build 270: earlier messages of the conversation, oldest first; shown faintly above the captions. */
  history?: Array<{ id: string; who: 'you' | 'pandesh'; text: string }>;
  /** Build 270: tasks running right now, circling the orb. Tapping one offers Stop (when `onStopSatellite` is given). */
  satellites?: Array<{ id: string; label: string; sub?: string }>;
  onStopSatellite?: (id: string) => void;
  onOpenSatellite?: (id: string) => void;
  /**
   * Build 279: the one full answer, readable in place (owner 2026-12-05: "I cannot comprehend it" — a cut-off heading, a clamped
   * card and a two-line caption were the only ways to read a reply). It opens by itself when a new answer arrives, scrolls, and
   * collapses back to the ambient Stage; while it is open the captions do not repeat it.
   */
  answer?: { id: string; body: ReactNode; meta?: string } | null;
  onCloseAnswer?: () => void;
  /** Build 279: open an earlier Pandesh reply (from the history) in the answer panel. */
  onOpenHistory?: (id: string) => void;
}

const MOOD_WORD: Record<StageState['mood'], string> = { idle: 'Resting', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', working: 'Working' };
const CARD_ICON: Record<StageCard['kind'], string> = { mail: '✉', calendar: '◷', file: '▤', image: '▣', web: '◍', decision: '?', task: '✓', text: '❝', code: '⌘', app: '▢' };
const TRAIL_MS = 1600;
const NL = String.fromCharCode(10);
const KIND_WORD: Record<StageNode['kind'], string> = { person: 'Person', mail: 'Mail', file: 'File', task: 'Task', note: 'Note', skill: 'Skill', event: 'Event', folder: 'Folder', app: 'App' };

function useStageState(c: StageController): StageState {
  const [s, setS] = useState(c.getState());
  useEffect(() => c.subscribe(setS), [c]);
  return s;
}

function lastWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const sp = cut.indexOf(' ');
  return '… ' + (sp > 0 ? cut.slice(sp + 1) : cut);
}

export function Stage({ controller, graph, engineSrc, onAction, onDismiss, canOpen, onOpenCard, onStopRun, onClose, onOpenNode, toolbar, legend, wakePhrase, matrix, menu, composer, history, satellites, onStopSatellite, onOpenSatellite, answer, onCloseAnswer, onOpenHistory }: StageProps) {
  const [satPicked, setSatPicked] = useState<string | null>(null);
  const [answerOpen, setAnswerOpen] = useState(true);
  const answerBodyRef = useRef<HTMLDivElement>(null);
  // A new answer opens the panel, scrolled to its top.
  useEffect(() => { if (answer) { setAnswerOpen(true); answerBodyRef.current?.scrollTo?.({ top: 0 }); } }, [answer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const showAnswer = Boolean(answer && answerOpen);
  const state = useStageState(controller);
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trailRef = useRef<SVGSVGElement>(null);
  const handsBeamRef = useRef<SVGPathElement>(null);
  const cardEls = useRef(new Map<string, HTMLElement>());
  const seenCards = useRef(new Set<string>());
  const trails = useRef<Array<{ cardId: string; nodeId?: string; until: number; path: SVGPathElement }>>([]);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const brain = useBrainExplorer(controller, canvasRef, graph, onOpenNode);

  // Engine: load once, attach to the controller, follow the window size.
  useEffect(() => {
    let disposed = false;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    loadStage3d(engineSrc).then((mod) => {
      if (disposed || !canvasRef.current) return;
      const debug = new URLSearchParams(location.search).has('debug');
      const engine = mod.createStageEngine(canvasRef.current, { graph, reducedMotion, debug });
      controller.attach(engine);
      setReady(true);
    }).catch((err: unknown) => setEngineError(err instanceof Error ? err.message : String(err)));
    const onResize = () => controller.engine?.resize();
    window.addEventListener('resize', onResize);
    return () => {
      disposed = true;
      window.removeEventListener('resize', onResize);
      const e = controller.engine; controller.attach(null); e?.dispose();
    };
    // The graph is set once here; later graphs go through engine.setGraph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, engineSrc]);

  useEffect(() => { if (ready) controller.engine?.setGraph(graph); }, [graph, ready, controller]);

  // Per frame: orb position as CSS variables, trails from stars to cards, the hands beam.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const engine = controller.engine; const root = rootRef.current;
      if (engine && root) {
        const o = engine.orbScreen();
        root.style.setProperty('--orb-x', `${o.x}px`); root.style.setProperty('--orb-y', `${o.y}px`); root.style.setProperty('--orb-r', `${o.r}px`);
        root.classList.toggle('narrow', !o.wide);
        const now = performance.now();
        trails.current = trails.current.filter((t) => {
          const card = cardEls.current.get(t.cardId);
          const from = (t.nodeId && engine.nodeScreen(t.nodeId)) || o;
          if (!card || now > t.until) { t.path.remove(); return false; }
          const r = card.getBoundingClientRect(); const rr = root.getBoundingClientRect();
          const tx = r.right - rr.left; const ty = r.top - rr.top + Math.min(40, r.height / 2);
          const mx = (from.x + tx) / 2; const my = Math.min(from.y, ty) - 60;
          t.path.setAttribute('d', `M${from.x},${from.y} Q${mx},${my} ${tx},${ty}`);
          t.path.style.opacity = String(Math.max(0, (t.until - now) / TRAIL_MS));
          return true;
        });
        const beam = handsBeamRef.current; const hands = root.querySelector<HTMLElement>('.pstage-hands');
        if (beam && hands) {
          const h = hands.getBoundingClientRect(); const rr = root.getBoundingClientRect();
          const hx = h.left - rr.left + h.width / 2; const hy = h.bottom - rr.top;
          beam.setAttribute('d', `M${o.x},${o.y} C${o.x},${(o.y + hy) / 2} ${hx},${(o.y + hy) / 2} ${hx},${hy}`);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [controller]);

  // New cards fly out of their star (or the orb) into their slot, leaving a trail of light.
  useLayoutEffect(() => {
    const engine = controller.engine; const root = rootRef.current;
    for (const card of state.cards) {
      if (seenCards.current.has(card.id)) continue;
      seenCards.current.add(card.id);
      const el = cardEls.current.get(card.id);
      if (!el || !root) continue;
      const from = (card.sourceNodeId && engine?.nodeScreen(card.sourceNodeId)) || engine?.orbScreen();
      if (from) {
        const r = el.getBoundingClientRect(); const rr = root.getBoundingClientRect();
        const dx = from.x - (r.left - rr.left + r.width / 2); const dy = from.y - (r.top - rr.top + r.height / 2);
        el.animate([
          { transform: `translate(${dx}px, ${dy}px) scale(0.08)`, opacity: 0, filter: 'blur(6px)' },
          { transform: `translate(${dx * 0.25}px, ${dy * 0.25}px) scale(0.7)`, opacity: 0.9, filter: 'blur(1px)', offset: 0.6 },
          { transform: 'none', opacity: 1, filter: 'none' },
        ], { duration: 900, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      if (trailRef.current) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('class', `pstage-trail k-${card.kind}`);
        trailRef.current.appendChild(path);
        trails.current.push({ cardId: card.id, nodeId: card.sourceNodeId, until: performance.now() + TRAIL_MS, path });
      }
    }
    for (const id of [...seenCards.current]) if (!state.cards.some((c) => c.id === id)) seenCards.current.delete(id);
  }, [state.cards, controller]);

  // Esc: close (when the host gives a way out).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const setMode = (mode: StageMode) => controller.dispatch({ type: 'mode', mode });
  const running = state.tasks.filter((t) => t.state === 'running');

  return (
    <div ref={rootRef} className={`pstage mood-${state.mood} mode-${state.mode}${state.awake ? ' awake' : ''}${state.hands ? ' hands-on' : ''}${showAnswer ? ' answer-open' : ''}${matrix ? ' has-matrix' : ''}`} role="application" aria-label="Pandesh Stage">
      <style>{STAGE_CSS}</style>
      <canvas ref={canvasRef} className="pstage-canvas" aria-hidden="true" />
      <svg ref={trailRef} className="pstage-trails" aria-hidden="true">
        <path ref={handsBeamRef} className="pstage-beam" />
      </svg>

      <div ref={brain.labelsRef} className="pstage-labels" aria-hidden="true" />
      {brain.hover ? (
        <div ref={brain.tooltipRef} className={`pstage-tip k-${brain.hover.node.kind}`} role="tooltip">
          {KIND_WORD[brain.hover.node.kind]} · {brain.hover.node.label}
          {brain.hover.node.when ? ` · ${brain.hover.node.when}` : ''}
        </div>
      ) : null}
      {brain.explored ? (
        <button type="button" className="pstage-overview" onClick={brain.overview} title="Back to the whole brain (0)">
          {brain.picked ? <>◉ {brain.picked.label} · </> : null}Overview
        </button>
      ) : null}

      {legend ? <div className="pstage-legend">{legend}</div> : null}
      <PandaAvatar state={state} engineSrc={engineSrc} />
      {matrix ? <aside className="pstage-matrix" aria-label="Running on its own">{matrix}</aside> : null}
      <header className="pstage-top">
        <div className="pstage-brand">
          <span className="pstage-word">PANDESH</span>
          <span className="pstage-mood" aria-live="polite">{MOOD_WORD[state.mood]}</span>
          {state.model ? <span className="pstage-model">{state.model}</span> : null}
        </div>
        {menu}
        <div className="pstage-controls">
          {toolbar}
          <div className="pstage-modes" role="radiogroup" aria-label="Stage mode">
            {(['talk', 'focus', 'away'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={state.mode === m} className={state.mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {m === 'talk' ? 'Talk' : m === 'focus' ? 'Focus' : 'Away'}
              </button>
            ))}
          </div>
          {onClose ? <button type="button" className="pstage-close" onClick={onClose} aria-label="Close the Stage">✕</button> : null}
        </div>
      </header>

      {state.hands ? (
        <div className="pstage-hands" role="status">
          <span className="dot" aria-hidden="true" /> Pandesh is driving <b>{state.hands}</b>
          <span className="hint">say “stop” to take over</span>
        </div>
      ) : null}

      <section className="pstage-cards" aria-label="What Pandesh is showing you">
        {state.cards.map((card) => (
          <article
            key={card.id}
            ref={(el) => { if (el) cardEls.current.set(card.id, el); else cardEls.current.delete(card.id); }}
            className={`pstage-card k-${card.kind}${canOpen?.(card) ? ' can-open' : ''}`}
            onClick={canOpen?.(card) ? (e) => { if (!(e.target as HTMLElement).closest('button, a, input, textarea, select')) onOpenCard?.(card.id); } : undefined}
          >
            <button type="button" className="pstage-card-x" aria-label={`Close: ${card.title}`} title={card.kind === 'decision' ? 'Hide this card (it still waits in Work)' : 'Close'}
              onClick={() => (onDismiss ? onDismiss(card.id) : controller.dispatch({ type: 'uncard', id: card.id }))}>✕</button>
            <div className="pstage-card-meta"><span className="ic" aria-hidden="true">{CARD_ICON[card.kind]}</span>{card.meta ?? card.kind}</div>
            <h3>{canOpen?.(card) ? <button type="button" className="pstage-card-open" onClick={() => onOpenCard?.(card.id)} title="Open it">{card.title}</button> : card.title}</h3>
            {card.imageUrl ? <img src={card.imageUrl} alt="" /> : null}
            {card.body && card.kind === 'code' ? (
              <pre className="pstage-code">{card.body.split(NL).slice(0, 14).map((line, i) => (
                <span key={i} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('✗') ? 'fail' : line.startsWith('✓') ? 'pass' : ''}>{line}{NL}</span>
              ))}</pre>
            ) : card.body ? <p>{card.body}</p> : null}
            {card.actions?.length ? (
              <div className="pstage-card-actions">
                {card.actions.map((a) => (
                  <button key={a.id} type="button" className={a.primary ? 'primary' : ''} onClick={() => onAction?.(card.id, a.id)}>{a.label}</button>
                ))}
              </div>
            ) : null}
          </article>
        ))}
      </section>

      {answer && showAnswer ? (
        <section className="pstage-answer" aria-label="Pandesh's answer">
          <header>
            <span className="meta">{answer.meta ?? 'Answer'}</span>
            <span className="grow" />
            <button type="button" onClick={() => setAnswerOpen(false)} title="Back to the Stage; the answer stays one click away">Collapse</button>
            {onCloseAnswer ? <button type="button" className="x" aria-label="Close the answer" title="Close" onClick={onCloseAnswer}>✕</button> : null}
          </header>
          <div ref={answerBodyRef} className="pstage-answer-body" tabIndex={0}>{answer.body}</div>
        </section>
      ) : null}

      {state.tasks.length ? (
        <ul className="pstage-tasks" aria-label="Tasks">
          {state.tasks.map((t) => (
            <li key={t.id} className={`t-${t.state}`}>
              <span className="pip" aria-hidden="true" />
              <span className="title">{t.title}</span>
              {t.progress ? <span className="prog">{t.progress}</span> : null}
              {t.state !== 'running' ? <button type="button" className="x" aria-label={`Clear: ${t.title}`} title="Clear" onClick={() => controller.dispatch({ type: 'untask', id: t.id })}>✕</button> : null}
            </li>
          ))}
          {onStopRun && state.tasks.some((t) => t.state === 'running') ? (
            <li className="t-stop"><button type="button" onClick={onStopRun}>Stop this task</button></li>
          ) : null}
        </ul>
      ) : null}

      {satellites?.length ? (
        <div className="pstage-orbit" aria-label="Tasks running now">
          {satellites.slice(0, 6).map((s, i, all) => (
            <div key={s.id} className="pstage-sat" style={{ ['--a' as string]: `${(360 / all.length) * i - 90}deg` }}>
              <div className="spin">
                <button type="button" className={`chip${satPicked === s.id ? ' picked' : ''}`} onClick={() => setSatPicked(satPicked === s.id ? null : s.id)} title={s.label}>
                  <span className="pip" aria-hidden="true" /><span className="l">{s.label}</span>{s.sub ? <span className="s">{s.sub}</span> : null}
                </button>
                {satPicked === s.id ? (
                  <span className="sat-menu">
                    {onOpenSatellite ? <button type="button" onClick={() => { setSatPicked(null); onOpenSatellite(s.id); }}>Open</button> : null}
                    {onStopSatellite ? <button type="button" className="stop" onClick={() => { setSatPicked(null); onStopSatellite(s.id); }}>Stop</button> : null}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <footer className="pstage-captions">
        {history?.length ? (
          <ol className="pstage-history" aria-label="Earlier in this conversation">
            {history.map((m) => (
              <li key={m.id} className={m.who}>
                <span>{m.who === 'you' ? 'You' : 'Pandesh'}</span>
                {m.who === 'pandesh' && onOpenHistory
                  ? <button type="button" className="open" title="Read this answer in full" onClick={() => onOpenHistory(m.id)}>{m.text}</button>
                  : m.text}
              </li>
            ))}
          </ol>
        ) : null}
        <div aria-live="polite">
          {state.heard ? <p className="heard"><span>You</span>{lastWords(state.heard, 140)}</p> : null}
          {/* Build 279: one canonical answer. While the panel shows it, the caption does not repeat it; collapsed, a short gist and the way back. */}
          {state.said && !showAnswer ? <p className={`said${state.mood === 'speaking' ? ' live' : ''}`}>{state.mood === 'speaking' || state.mood === 'thinking' ? lastWords(state.said, 160) : captionOf(state.said)}</p> : null}
          {answer && !answerOpen ? <button type="button" className="pstage-answer-show" onClick={() => setAnswerOpen(true)}>Show the full answer</button> : null}
          {!state.awake && !state.heard && wakePhrase ? <p className="sleep-hint">Say <b>“{wakePhrase}”</b></p> : null}
          {running.length && state.mode === 'away' ? <p className="away-line">{running.length} task{running.length > 1 ? 's' : ''} running</p> : null}
        </div>
        {composer}
      </footer>

      {engineError ? <div className="pstage-error" role="alert">The 3D view could not start: {engineError}</div> : null}
    </div>
  );
}
