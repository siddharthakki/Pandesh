/**
 * The desktop panda's page (renderer/v2/companion.html): the rigged #21 and, after a click, the chat beside him.
 *
 * Shared, not copied: the panel is the app's own Chat over the same snapshot, bridge, run store and Core as the main
 * window, so the conversation, its approvals and its activity are the same ones.
 * Motion runs on the panda's own frame loop; snapshots and events only change which state he is in.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useSnapshot, type CompanionView } from '../bridge';
import { Chat } from '../Chat';
import { runFor, useRuns } from '../runStore';
import { loadStage3d } from '../stage/loadStage3d';
import type { AvatarEngine } from '../stage/engine/avatarEngine';
import { COMPANION_CLIPS, COMPANION_VARIANTS, celebrateFor, companionFps, companionMode, isDrag, type CompanionMode, type ReportedVoice } from '../avatar/companionModel';

const PANDA_W = 180;
const PANDA_H = 240;
const TURN_HOLD_MS = 500;
const STATE_WORD: Record<CompanionMode, string> = { idle: '', roaming: '', listening: 'Listening', speaking: 'Speaking', thinking: 'Thinking', working: 'Working', waiting: 'Needs you' };

export function CompanionApp() {
  const { snapshot, error, refresh } = useSnapshot();
  useRuns();
  const [view, setView] = useState<CompanionView | null>(null);
  const [voices, setVoices] = useState<Record<string, ReportedVoice>>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const [cueOn, setCueOn] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const ignoring = useRef(true);
  const press = useRef<{ x: number; y: number; moved: number; dragged: boolean } | null>(null);

  // The host's view of the window (layout, panel, walking) and the voice of every Pandesh window.
  useEffect(() => {
    void api.companionGetState?.().then(setView).catch(() => undefined);
    const offView = api.onCompanionState?.(setView);
    const offVoice = api.onVoiceEvent?.((e) => {
      if (e.kind === 'renderer_voice' && typeof e.window === 'string' && typeof e.state === 'string') setVoices((v) => ({ ...v, [e.window as string]: e.state as ReportedVoice }));
    });
    const onVis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => { offView?.(); offVoice?.(); document.removeEventListener('visibilitychange', onVis); };
  }, []);

  // The model: loaded once for this window and kept across panel open/close.
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [mod, bytes] = await Promise.all([loadStage3d('stage3d.js'), api.loadAvatar?.('21', 'companion') ?? Promise.resolve(null)]);
        if (!live || !canvasRef.current) return;
        if (!bytes) throw new Error('No companion model in the avatar folder');
        const e = await mod.createAvatarEngine(canvasRef.current, bytes, { sway: false, hitTest: true, maxFps: 30, maxTextureSize: 1024, reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false });
        if (!live) { e.dispose(); return; }
        engine.current = e;
        e.playOnce(COMPANION_CLIPS.greeting, 'greeting');
        setStatus('ready');
      } catch (err) { if (live) { setStatus('error'); setProblem(err instanceof Error ? err.message : String(err)); } }
    })();
    return () => { live = false; engine.current?.dispose(); engine.current = null; };
  }, []);

  // Real signals → the panda's state.
  const run = runFor(snapshot?.attemptId);
  const mode = companionMode({
    voice: Object.values(voices),
    replyPlaying: Boolean(snapshot?.speaking),
    running: Boolean(snapshot?.running),
    awaitingApproval: Boolean(snapshot?.awaitingApproval),
    runPhase: snapshot?.running ? run?.phase ?? null : null,
    walking: Boolean(view?.walking),
  });
  // A variant (look_around while waiting, …) gives way at once; a gesture (cheer, greet) still plays out.
  useEffect(() => { const e = engine.current; if (status === 'ready' && e) e.playLoop(COMPANION_CLIPS[mode], mode, e.label().endsWith('-variant')); }, [mode, status]);
  // A long wait or think gets its variant now and then.
  useEffect(() => {
    const variant = COMPANION_VARIANTS[mode];
    if (status !== 'ready' || !variant) return;
    const t = window.setInterval(() => engine.current?.playOnce(variant, `${mode}-variant`), 9000);
    return () => window.clearInterval(t);
  }, [mode, status]);
  // The host stops walks while Pandesh is busy.
  useEffect(() => { void api.companionSetBusy?.(mode !== 'idle' && mode !== 'roaming').catch(() => undefined); }, [mode]);

  // A turn that just completed: a cheer.
  const lastTurn = useRef<{ attemptId: string | null; outcome: string | null } | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const next = { attemptId: snapshot.attemptId, outcome: snapshot.lastTurnOutcome };
    if (celebrateFor(lastTurn.current, next)) cue(COMPANION_CLIPS.celebrating, 'celebrating');
    lastTurn.current = next;
  }, [snapshot?.attemptId, snapshot?.lastTurnOutcome]); // eslint-disable-line react-hooks/exhaustive-deps

  // Walking: face the way he goes, with a turn when the direction changes.
  const lastDir = useRef(0);
  useEffect(() => {
    const d = view?.direction ?? 0;
    const e = engine.current;
    if (!e) return;
    // A short turn into the new direction, then the walk itself (a full 3.8 s turn clip would hide the walk).
    if (d !== 0 && d !== lastDir.current) e.playOnce(COMPANION_CLIPS.turning, 'turning', TURN_HOLD_MS);
    e.setFacing(d === 0 ? 0 : d * Math.PI / 2);
    lastDir.current = d;
  }, [view?.direction, status]);

  // Frame budget: full while moving, less while resting, none while hidden.
  useEffect(() => { engine.current?.setMaxFps(companionFps({ hidden, mode, cue: cueOn, dragging })); }, [hidden, mode, cueOn, dragging, status]);

  const cue = (prefs: readonly string[], label: string) => {
    engine.current?.playOnce(prefs, label);
    setCueOn(true);
    window.setTimeout(() => setCueOn(false), 4000);
  };

  // Click-through: the window takes the mouse only over the panda's own pixels or the open panel.
  const overSomething = (clientX: number, clientY: number): boolean => {
    const panel = panelRef.current?.getBoundingClientRect();
    if (panel && clientX >= panel.left && clientX <= panel.right && clientY >= panel.top && clientY <= panel.bottom) return true;
    const c = canvasRef.current?.getBoundingClientRect();
    if (!c || !engine.current || clientX < c.left || clientX > c.right || clientY < c.top || clientY > c.bottom) return false;
    return engine.current.opaqueAt(clientX - c.left, clientY - c.top);
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (press.current) return;
      const want = !overSomething(e.clientX, e.clientY);
      if (want !== ignoring.current) { ignoring.current = want; void api.companionSetIgnoreMouse?.(want); }
    };
    const onLeave = () => { if (!press.current && !ignoring.current) { ignoring.current = true; void api.companionSetIgnoreMouse?.(true); } };
    window.addEventListener('mousemove', onMove);
    document.addEventListener('mouseleave', onLeave);
    return () => { window.removeEventListener('mousemove', onMove); document.removeEventListener('mouseleave', onLeave); };
  }, [view?.open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Click vs drag on the panda itself.
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const c = e.currentTarget.getBoundingClientRect();
    if (!engine.current?.opaqueAt(e.clientX - c.left, e.clientY - c.top)) return;
    press.current = { x: e.screenX, y: e.screenY, moved: 0, dragged: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = press.current;
    if (!p) return;
    const dx = e.screenX - p.x; const dy = e.screenY - p.y;
    p.x = e.screenX; p.y = e.screenY; p.moved += Math.abs(dx) + Math.abs(dy);
    if (!p.dragged && isDrag(p.moved)) { p.dragged = true; setDragging(true); }
    if (p.dragged && (dx || dy)) void api.companionDrag?.(dx, dy);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = press.current;
    press.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!p) return;
    if (p.dragged) { setDragging(false); void api.companionDrop?.().then(setView); return; }
    const opening = !view?.open;
    cue(opening ? COMPANION_CLIPS.greeting : COMPANION_CLIPS.goodbye, opening ? 'greeting' : 'goodbye');
    void api.companionSetPanel?.(opening).then(setView);
  };

  const layout = view?.layout;
  const pandaStyle = useMemo(() => ({ left: layout?.panda.x ?? 0, top: layout?.panda.y ?? 0, width: PANDA_W, height: PANDA_H }), [layout?.panda.x, layout?.panda.y]);
  const word = STATE_WORD[mode];

  return (
    <div className="pcomp">
      <div className="pcomp-panda" style={pandaStyle}>
        <canvas ref={canvasRef} className="pcomp-canvas" width={PANDA_W} height={PANDA_H} aria-label="Pandesh. Click to open the chat, drag to move."
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onContextMenu={(e) => { e.preventDefault(); void api.companionMenu?.(); }} />
        {status === 'error' ? <span className="pcomp-note" role="status">{problem}</span> : null}
        {word && status === 'ready' ? <span className="pcomp-state" aria-live="polite">{word}</span> : null}
      </div>
      {view?.open && layout?.panel ? (
        <div ref={panelRef} className="pcomp-panel" style={{ left: layout.panel.x, top: layout.panel.y, width: layout.panel.width, height: layout.panel.height }} aria-label="Chat with Pandesh">
          <header className="pcomp-head">
            <span>Pandesh</span>
            <span className="grow" />
            <button type="button" className="btn ghost" onClick={() => void api.companionOpenMain?.()}>Open app</button>
            <button type="button" className="btn ghost" aria-label="Tuck the chat away" onClick={() => { cue(COMPANION_CLIPS.goodbye, 'goodbye'); void api.companionSetPanel?.(false).then(setView); }}>✕</button>
          </header>
          <div className="pcomp-chat">
            <Chat snapshot={snapshot} snapshotError={error} refresh={refresh} narrow openConversationId={null}
              onOpenPalette={() => void api.companionOpenMain?.()} onOpenBoard={() => void api.companionOpenMain?.()} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

