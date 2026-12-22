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
import { SpeechBubble } from './SpeechBubble';
import { runFor, useRuns } from '../runStore';
import { loadStage3d } from '../stage/loadStage3d';
import type { AvatarEngine } from '../stage/engine/avatarEngine';
import { COMPANION_CLIPS, COMPANION_VARIANTS, nextVariant, PREEMPTING_MODES, QUICK_ACTIONS, TAP_COOLDOWN_MS, celebrateFor, chimeOnEnter, companionFps, dragHintVisible, quickActionsVisible, sizeScale, WAND_HOLD_MAX_MS, wandCueMs, wandStepMs, settledOutcome, travelYaw, wandOutcomeCue, wandPlan, type QuickAction, type WandCueName, companionMode, isDrag, lifeClips, reduceVoice, tapLine, type CompanionMode, type VoiceReports } from '../avatar/companionModel';

/** The host's speech service as voice.ts uses it (local TTS: Kokoro, Piper or Voice Studio). */
const speech = api as unknown as { speakText?: (text: string) => Promise<{ wavBase64: string; cancelled?: boolean }>; markPlaybackFinished?: () => Promise<void> };

const PANDA_W = 180;
const PANDA_H = 240;
const TURN_HOLD_MS = 500;
const STATE_WORD: Record<CompanionMode, string> = { idle: '', roaming: '', listening: 'Listening', speaking: 'Speaking', thinking: 'Thinking', working: 'Working', waiting: 'Needs you' };

export function CompanionApp() {
  const { snapshot, error, refresh } = useSnapshot();
  useRuns();
  const [view, setView] = useState<CompanionView | null>(null);
  const [voices, setVoices] = useState<VoiceReports>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const [cueOn, setCueOn] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const hintXRef = useRef<HTMLButtonElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const ignoring = useRef(true);
  const press = useRef<{ x: number; y: number; moved: number; dragged: boolean } | null>(null);

  // The host's view of the window (layout, panel, walking) and the voice of every Pandesh window.
  useEffect(() => {
    void api.companionGetState?.().then(setView).catch(() => undefined);
    const offView = api.onCompanionState?.(setView);
    const offVoice = api.onVoiceEvent?.((e) => {
      setVoices((v) => reduceVoice(v, e));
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
        const [mod, bytes, prop] = await Promise.all([loadStage3d('stage3d.js'), api.loadAvatar?.('21', 'companion') ?? Promise.resolve(null), api.loadAvatarProp?.('21').catch(() => null) ?? Promise.resolve(null)]);
        if (!live || !canvasRef.current) return;
        if (!bytes) throw new Error('No companion model in the avatar folder');
        const e = await mod.createAvatarEngine(canvasRef.current, bytes, { sway: false, hitTest: true, maxFps: 30, maxTextureSize: 1024, prop, reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false });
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
  // A real state (listening, speaking, thinking, working, waiting) ends any decorative one-off at once; a variant always gives way.
  useEffect(() => {
    const e = engine.current;
    if (status === 'ready' && e) {
      const life = lifeClips(mode, view?.gait, view?.act?.clip);
      if (life) e.playLoop(life, mode === 'roaming' ? `roaming-${view?.gait ?? 'walk'}` : `life-${view?.act?.clip}`, e.label().endsWith('-variant'));
      else e.playLoop(COMPANION_CLIPS[mode], mode, PREEMPTING_MODES.has(mode) || e.label().endsWith('-variant'));
    }
    if (mode === 'listening') stopTap(); // never talk into an open microphone
  }, [mode, status, view?.gait, view?.act?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (hidden) stopTap(); }, [hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  // A long wait or think gets a different variant now and then.
  const recentVariants = useRef<string[]>([]);
  useEffect(() => {
    const variant = COMPANION_VARIANTS[mode];
    if (status !== 'ready' || !variant) return;
    let timer = 0;
    const plan = () => {
      const next = nextVariant(variant, recentVariants.current);
      timer = window.setTimeout(() => {
        recentVariants.current = [...recentVariants.current, next.clips[0]!].slice(-2);
        engine.current?.playOnce(next.clips, `${mode}-variant`);
        plan();
      }, next.afterMs);
    };
    plan();
    return () => window.clearTimeout(timer);
  }, [mode, status]);
  // The host stops walks while Pandesh is busy.
  useEffect(() => { void api.companionSetBusy?.(mode !== 'idle' && mode !== 'roaming').catch(() => undefined); }, [mode]);

  // A turn that just completed: a cheer. After a wand cast, a failed or cancelled turn gets the fizzle instead, never a cheer.
  const wandPending = useRef(false);
  const wandTimers = useRef<number[]>([]);
  const lastTurn = useRef<{ attemptId: string | null; outcome: string | null } | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    const next = { attemptId: snapshot.attemptId, outcome: snapshot.lastTurnOutcome };
    const settled = settledOutcome(lastTurn.current, next);
    if (celebrateFor(lastTurn.current, next)) cue(COMPANION_CLIPS.celebrating, 'celebrating');
    else if (wandOutcomeCue(wandPending.current, settled)) playWand('wand_fail');
    if (settled) wandPending.current = false;
    lastTurn.current = next;
  }, [snapshot?.attemptId, snapshot?.lastTurnOutcome]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Needs you" (roadmap R4): a soft two-note chime for the moment he lands on 'waiting', and a badge that keeps
  // showing while the approval still waits. The chime is a transition — muted by default, on only when the owner
  // turned it on in the panda's right-click menu — so a page that opens already waiting stays quiet until it changes.
  const prevMode = useRef<CompanionMode | null>(null);
  const chimeAudio = useRef<AudioContext | null>(null);
  const playChime = () => {
    try {
      const Ctor = window.AudioContext;
      if (!Ctor) return;
      const ctx = chimeAudio.current ?? new Ctor();
      chimeAudio.current = ctx;
      const now = ctx.currentTime;
      for (const [freq, at] of [[659.25, 0], [880, 0.16]] as Array<[number, number]>) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + at);
        gain.gain.exponentialRampToValueAtTime(0.045, now + at + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.55);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(now + at); osc.stop(now + at + 0.6);
      }
    } catch { /* no audio device or autoplay blocked it: the badge still shows */ }
  };
  useEffect(() => {
    const prev = prevMode.current;
    prevMode.current = mode;
    if (chimeOnEnter(prev, mode, { chime: Boolean(view?.chime) })) playChime();
  }, [mode, view?.chime]); // eslint-disable-line react-hooks/exhaustive-deps
  // Clicking him while he waits opens the panel and lands on the approval that needs the owner.
  const approvalFocus = useRef(false);
  useEffect(() => {
    if (!approvalFocus.current || !view?.open || mode !== 'waiting') return;
    approvalFocus.current = false;
    const t = window.setTimeout(() => {
      document.querySelector('.pcomp-panel section.approval')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 400); // the panel animates in; give it a beat before scrolling
    return () => window.clearTimeout(t);
  }, [view?.open, mode]);

  // Walking: face the way he goes, with a turn when the direction changes.
  const lastDir = useRef(0);
  useEffect(() => {
    const d = view?.direction ?? 0;
    const e = engine.current;
    if (!e) return;
    // A short turn into the new direction, then the walk itself (a full 3.8 s turn clip would hide the walk).
    if (d !== 0 && d !== lastDir.current) e.playOnce(COMPANION_CLIPS.turning, 'turning', TURN_HOLD_MS);
    e.setFacing(travelYaw({ walking: Boolean(view?.walking), direction: d, gait: view?.gait, canFly: e.clips.includes('fly') }));
    lastDir.current = d;
  }, [view?.direction, view?.walking, view?.gait, status]);

  // The host's one-off asks: the wand swoosh (cast_a_spell) and a short line. Each plays once per new nonce; the first view
  // this page sees only sets the baseline, so a reload never replays an old one.
  const seen = useRef<{ cue: number; notice: number } | null>(null);
  const [noticeText, setNoticeText] = useState('');
  // Roadmap R11: the last host notice the page actually saw (nonce-gated), so a tap can react to it.
  const noticeCtx = useRef<{ text: string; at: number } | null>(null);
  useEffect(() => {
    if (!view) return;
    const now = { cue: view.cue?.nonce ?? 0, notice: view.notice?.nonce ?? 0 };
    const before = seen.current;
    seen.current = now;
    if (!before) return;
    if (now.cue !== before.cue && view.cue?.name) playWand(view.cue.name);
    if (now.notice !== before.notice && view.notice?.text) {
      setNoticeText(view.notice.text);
      noticeCtx.current = { text: view.notice.text, at: Date.now() };
      window.setTimeout(() => setNoticeText((t) => (t === view.notice?.text ? '' : t)), 4000);
    }
  }, [Boolean(view), view?.cue?.nonce, view?.notice?.nonce]); // the first view must set the baseline even without a cue, or the first cue is taken for it. // eslint-disable-line react-hooks/exhaustive-deps

  // Frame budget: full while moving, less while resting, none while hidden.
  useEffect(() => { engine.current?.setMaxFps(companionFps({ hidden, mode, cue: cueOn, dragging })); }, [hidden, mode, cueOn, dragging, status]);

  // The wand's clips in order (raise and hold; cast then put away; fizzle), each started just before the last ends so the panda does not drop back to idle between them.
  const playWand = (name: WandCueName) => {
    const e = engine.current;
    if (!e) return;
    wandTimers.current.forEach((t) => window.clearTimeout(t));
    wandTimers.current = [];
    if (name === 'wand') wandPending.current = true;
    if (name === 'wand_fail') wandPending.current = false;
    const plan = wandPlan(name, e.clips);
    let at = 0;
    plan.forEach((clip, i) => {
      const play = () => e.playOnce([clip], name, clip === 'wand_hold' ? WAND_HOLD_MAX_MS : undefined);
      if (i === 0) play(); else wandTimers.current.push(window.setTimeout(play, at));
      at += wandStepMs(clip);
    });
    // The timer that would have ended the last cue was just cleared, so an empty plan ends it here.
    const busyMs = wandCueMs(plan);
    setCueOn(busyMs > 0);
    if (busyMs > 0) wandTimers.current.push(window.setTimeout(() => setCueOn(false), busyMs));
  };

  const cue = (prefs: readonly string[], label: string) => {
    engine.current?.playOnce(prefs, label);
    setCueOn(true);
    window.setTimeout(() => setCueOn(false), 4000);
  };

  // Click-through: the window takes the mouse only over the panda's own pixels or the open panel.
  const overSomething = (clientX: number, clientY: number): boolean => {
    const panel = panelRef.current?.getBoundingClientRect();
    if (panel && clientX >= panel.left && clientX <= panel.right && clientY >= panel.top && clientY <= panel.bottom) return true;
    const chips = chipsRef.current?.getBoundingClientRect();
    if (chips && clientX >= chips.left && clientX <= chips.right && clientY >= chips.top && clientY <= chips.bottom) return true;
    const x = hintXRef.current?.getBoundingClientRect();
    if (x && clientX >= x.left && clientX <= x.right && clientY >= x.top && clientY <= x.bottom) return true;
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

  // Bonus: the one-time drag-and-tap hint is dismissed on the first drag or tap (or via its ✕) and never shown again.
  const hintGone = useRef(false);
  const dismissHintOnce = () => { if (hintGone.current || view?.hintDismissed) return; hintGone.current = true; void api.companionHintDismissed?.().catch(() => undefined); };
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
    if (!p.dragged && isDrag(p.moved)) { p.dragged = true; setDragging(true); dismissHintOnce(); }
    if (p.dragged && (dx || dy)) void api.companionDrag?.(dx, dy);
  };
  // A deliberate tap: a short spoken reaction (cached per line, varied, muted on request, never over a reply or into a mic).
  const tapAudio = useRef<HTMLAudioElement | null>(null);
  const tapCache = useRef(new Map<string, string>());
  const lastLine = useRef<string | null>(null);
  const lastTapAt = useRef(0);
  const stopTap = () => {
    const a = tapAudio.current;
    if (!a) return;
    tapAudio.current = null; a.pause();
    void api.reportVoiceState?.('idle', 'tap').catch(() => undefined);
  };
  // One-tap actions on the closed panda (roadmap R8): every chip maps to an existing host action.
  const runQuickAction = (id: QuickAction['id']) => {
    if (id === 'newChat') void api.capsuleOpen?.(null);
    else if (id === 'menu') void api.companionMenu?.();
    else void api.companionOpenMain?.();
  };
  const sayTap = async () => {
    const now = Date.now();
    if (view?.muted || view?.tapVoice === false || now - lastTapAt.current < TAP_COOLDOWN_MS || tapAudio.current) return;
    const line = tapLine(mode, lastLine.current, Math.random, noticeCtx.current ? { notice: noticeCtx.current.text, noticeAt: noticeCtx.current.at } : undefined);
    if (!line || !speech.speakText) return;
    lastTapAt.current = now; lastLine.current = line;
    let made = false;
    try {
      let wav = tapCache.current.get(line);
      if (!wav) { const r = await speech.speakText(line); made = true; if (r.cancelled || !r.wavBase64) return; wav = r.wavBase64; tapCache.current.set(line, wav); }
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(wav), (c) => c.charCodeAt(0))], { type: 'audio/wav' }));
      const el = new Audio(url);
      tapAudio.current = el;
      const done = () => { URL.revokeObjectURL(url); if (tapAudio.current === el) { tapAudio.current = null; void api.reportVoiceState?.('idle', 'tap').catch(() => undefined); } };
      el.onended = done; el.onerror = done;
      void api.reportVoiceState?.('speaking', 'tap').catch(() => undefined);
      await el.play().catch(done);
    } catch { /* no voice service: the gesture alone answers */ } finally {
      if (made) void speech.markPlaybackFinished?.().catch(() => undefined);
    }
  };
  useEffect(() => () => stopTap(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = press.current;
    press.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!p) return;
    if (p.dragged) { setDragging(false); void api.companionDrop?.().then(setView); return; }
    const opening = !view?.open;
    if (opening && mode === 'waiting') approvalFocus.current = true;
    cue(opening ? COMPANION_CLIPS.greeting : COMPANION_CLIPS.goodbye, opening ? 'greeting' : 'goodbye');
    void sayTap();
    dismissHintOnce();
    void api.companionSetPanel?.(opening).then(setView);
  };

  const layout = view?.layout;
  const pandaStyle = useMemo(() => { const s = sizeScale(view?.size); return { left: layout?.panda.x ?? 0, top: layout?.panda.y ?? 0, width: PANDA_W * s, height: PANDA_H * s }; }, [layout?.panda.x, layout?.panda.y, view?.size]);
  const word = STATE_WORD[mode];

  return (
    <div className="pcomp">
      <div className="pcomp-panda" style={pandaStyle}>
        <canvas ref={canvasRef} className="pcomp-canvas" width={PANDA_W} height={PANDA_H} aria-label="Pandesh. Click to open the chat, drag to move."
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onContextMenu={(e) => { e.preventDefault(); void api.companionMenu?.(); }} />
        {status === 'error' ? <span className="pcomp-note" role="status">{problem}</span> : null}
        {word && status === 'ready' ? <span className="pcomp-state" aria-live="polite">{word}</span> : null}
        {mode === 'waiting' && status === 'ready' ? <span className="pcomp-badge" aria-hidden="true">!</span> : null}
        {status === 'ready' && noticeText ? (
          <SpeechBubble key={noticeText} role="status" headroom={layout?.headroom ?? 0}>{noticeText}</SpeechBubble>
        ) : dragHintVisible(status === 'ready', view?.hintDismissed, view?.open) ? (
          <SpeechBubble role="note" headroom={layout?.headroom ?? 0} onDismiss={dismissHintOnce} dismissLabel="Dismiss the drag-and-tap hint" dismissRef={hintXRef}>
            <b>Tap me to say hi!</b><br />Drag me anywhere.
          </SpeechBubble>
        ) : null}
      </div>
      {quickActionsVisible(view?.open) && layout ? (
        <div ref={chipsRef} className="pcomp-chips" style={{ left: layout.panda.x, top: layout.panda.y + PANDA_H * sizeScale(view?.size) - 30, width: PANDA_W * sizeScale(view?.size) }}>
          {QUICK_ACTIONS.map((a) => (
            <button key={a.id} type="button" className="pcomp-chip" title={a.label} aria-label={a.label} onClick={() => runQuickAction(a.id)}>{a.icon}</button>
          ))}
        </div>
      ) : null}
      {view?.open && layout?.panel ? (
        <div ref={panelRef} className="pcomp-panel" style={{ left: layout.panel.x, top: layout.panel.y, width: layout.panel.width, height: layout.panel.height }} aria-label="Chat with Pandesh">
          <header className="pcomp-head">
            <span>Pandesh</span>
            <span className="grow" />
            <button type="button" className="btn ghost" title="Start a new chat in its own window" onClick={() => void api.capsuleOpen?.(null)}>New window</button>
            <button type="button" className="btn ghost" onClick={() => void api.companionOpenMain?.()}>Open app</button>
            <button type="button" className="btn ghost" aria-label="Tuck the chat away" onClick={() => { cue(COMPANION_CLIPS.goodbye, 'goodbye'); void api.companionSetPanel?.(false).then(setView); }}>✕</button>
          </header>
          <div className="pcomp-chat">
            <Chat snapshot={snapshot} snapshotError={error} refresh={refresh} narrow openConversationId={null} workspace="companion"
              onOpenPalette={() => void api.companionOpenMain?.()} onOpenBoard={() => void api.companionOpenMain?.()} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

