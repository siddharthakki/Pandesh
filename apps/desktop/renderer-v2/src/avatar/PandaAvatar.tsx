/**
 * The panda avatar on the Stage: Pandesh's mascot (#21 by default) as a 3D, animated character that follows Pandesh's
 * real state (resting, listening, thinking, speaking, working) and greets, celebrates and waves on real moments.
 * The owner can switch to another panda of the lineup or hide it; both choices are remembered on this computer.
 *
 * The models are private and stay outside the repo: the host lists and reads them (window.desktop.listAvatars /
 * loadAvatar). With no models found, or outside the desktop app, nothing is shown.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type AvatarEntry } from '../bridge';
import { loadStage3d } from '../stage/loadStage3d';
import type { AvatarEngine } from '../stage/engine/avatarEngine';
import type { StageState } from '../stage/stageTypes';
import { stageMoveDue } from './propModel';
import { AVATAR_STATE_WORD, chosenAvatar, cueFor, type AvatarState } from './avatarModel';

const CHOICE_KEY = 'pandesh.avatar.id';
const HIDDEN_KEY = 'pandesh.avatar.hidden';

const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private mode */ } };

export interface PandaAvatarProps {
  state: Pick<StageState, 'mood' | 'awake' | 'tasks'>;
  engineSrc?: string;
}

export function PandaAvatar({ state, engineSrc }: PandaAvatarProps) {
  const [pandas, setPandas] = useState<AvatarEntry[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() => read(HIDDEN_KEY) === '1');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState<{ state: AvatarState; clip: string | null }>({ state: 'idle', clip: null });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AvatarEngine | null>(null);
  const prev = useRef<Pick<StageState, 'awake' | 'tasks'> | null>(null);

  // The pandas the host found (none outside the desktop app).
  useEffect(() => {
    let live = true;
    if (!api?.listAvatars) return;
    api.listAvatars().then((list) => {
      if (!live) return;
      setPandas(list);
      setChosen(chosenAvatar(read(CHOICE_KEY), list.map((p) => p.id)));
    }).catch(() => { if (live) setPandas([]); });
    return () => { live = false; };
  }, []);

  // Load the chosen panda into its own engine; a switch disposes the old one.
  useEffect(() => {
    if (!chosen || hidden || !api?.loadAvatar) return;
    let live = true;
    setStatus('loading'); setError('');
    void (async () => {
      try {
        const [mod, bytes, prop] = await Promise.all([loadStage3d(engineSrc), api.loadAvatar!(chosen), api.loadAvatarProp?.(chosen).catch(() => null) ?? Promise.resolve(null)]);
        if (!live || !canvasRef.current) return;
        if (!bytes) throw new Error(`Panda #${chosen} is no longer in the avatar folder`);
        const engine = await mod.createAvatarEngine(canvasRef.current, bytes, { prop, reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, debug: new URLSearchParams(location.search).has('debug') });
        if (!live) { engine.dispose(); return; }
        engineRef.current = engine;
        engine.setMood(state.mood);
        setPlaying(engine.playing());
        setStatus('ready');
      } catch (err) {
        if (live) { setStatus('error'); setError(err instanceof Error ? err.message : String(err)); }
      }
    })();
    return () => { live = false; engineRef.current?.dispose(); engineRef.current = null; };
    // The mood at load time is applied above; later moods go through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, hidden, engineSrc]);

  // Mood → loop clip. Work after a rest starts with the specialist's own move with his tool, when he has one.
  const move = useRef<{ rested: boolean; lastAt: number | null }>({ rested: true, lastAt: null });
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.setMood(state.mood);
    if (state.mood === 'idle') move.current.rested = true;
    if (status === 'ready' && e.signature && stageMoveDue({ mood: state.mood, ...move.current, now: Date.now() })) {
      move.current = { rested: false, lastAt: Date.now() };
      e.playOnce([e.signature], 'working');
    }
    setPlaying(e.playing());
  }, [state.mood, status]);

  // Real moments → one-off gestures.
  useEffect(() => {
    const cue = cueFor(prev.current, { awake: state.awake, tasks: state.tasks });
    prev.current = { awake: state.awake, tasks: state.tasks };
    if (cue && engineRef.current) { engineRef.current.cue(cue); setPlaying(engineRef.current.playing()); }
  }, [state.awake, state.tasks]);

  // The label follows the engine (a gesture ends on its own).
  useEffect(() => {
    if (status !== 'ready') return;
    const t = window.setInterval(() => { const e = engineRef.current; if (e) setPlaying((p) => { const n = e.playing(); return n.state === p.state && n.clip === p.clip ? p : n; }); }, 400);
    return () => window.clearInterval(t);
  }, [status]);

  useEffect(() => {
    const onResize = () => engineRef.current?.resize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (pandas.length === 0) return null;

  const pick = (id: string) => { write(CHOICE_KEY, id); setChosen(id); };
  const toggle = () => { const next = !hidden; write(HIDDEN_KEY, next ? '1' : null); setHidden(next); };

  return (
    <aside className={`pavatar${hidden ? ' off' : ''}`} aria-label="Pandesh avatar">
      <style>{AVATAR_CSS}</style>
      {hidden ? null : (
        <div className="pavatar-view">
          <canvas key={chosen ?? ''} ref={canvasRef} className="pavatar-canvas" aria-hidden="true" />
          {status === 'loading' ? <span className="pavatar-note">Waking the panda…</span> : null}
          {status === 'error' ? <span className="pavatar-note err" role="status">{error}</span> : null}
          {status === 'ready' ? <span className="pavatar-state" aria-live="polite" title={playing.clip ?? ''}>{AVATAR_STATE_WORD[playing.state]}</span> : null}
        </div>
      )}
      <div className="pavatar-bar">
        {hidden ? null : (
          <select aria-label="Choose the panda" value={chosen ?? ''} onChange={(e) => pick(e.target.value)}>
            {pandas.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        )}
        <button type="button" onClick={toggle} aria-pressed={!hidden} title={hidden ? 'Show the panda' : 'Hide the panda'}>{hidden ? '🐼 Show' : 'Hide'}</button>
      </div>
    </aside>
  );
}

const AVATAR_CSS = `
.pavatar{position:absolute;right:26px;bottom:118px;z-index:3;width:230px;display:flex;flex-direction:column;align-items:stretch;gap:6px;pointer-events:none}
.pavatar.off{width:auto;align-items:flex-end}
.pavatar-view{position:relative;height:300px;pointer-events:none}
.pavatar-canvas{width:100%;height:100%;display:block;filter:drop-shadow(0 10px 18px rgba(0,0,0,.55))}
.pavatar-note{position:absolute;left:0;right:0;bottom:46%;text-align:center;font-size:12px;color:rgba(232,244,242,.6)}
.pavatar-note.err{color:#ffb4a8;bottom:40%;padding:0 8px}
.pavatar-state{position:absolute;left:50%;bottom:0;transform:translateX(-50%);font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;color:rgba(92,200,255,.8);background:rgba(10,18,26,.55);border:1px solid rgba(140,200,255,.18);border-radius:999px;padding:3px 10px;white-space:nowrap}
.pavatar-bar{display:flex;gap:6px;justify-content:center;pointer-events:auto;opacity:.55;transition:opacity .2s}
.pavatar:hover .pavatar-bar,.pavatar-bar:focus-within{opacity:1}
.pavatar-bar select,.pavatar-bar button{font:inherit;font-size:12px;color:#e6f4ff;background:rgba(10,18,26,.7);border:1px solid rgba(140,200,255,.22);border-radius:999px;padding:4px 10px;cursor:pointer}
.pavatar-bar select:focus-visible,.pavatar-bar button:focus-visible{outline:2px solid #5cc8ff;outline-offset:2px}
`;
