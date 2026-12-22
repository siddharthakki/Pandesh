/**
 * The panda of the first run: the real #21 with his wand when his model is on this PC (the host's avatar library and the
 * existing avatar engine, unchanged), else a panda drawn right here, so the first run looks finished on every PC.
 *
 * He acts only on what the wizard tells him: a cue per real event (../avatar/companionModel.ts picks the clips).
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../bridge';
import { chosenAvatar } from '../avatar/avatarModel';
import { COMPANION_CLIPS, WAND_CLIP_SECONDS, wandPlan } from '../avatar/companionModel';
import { loadStage3d } from '../stage/loadStage3d';
import type { AvatarEngine } from '../stage/engine/avatarEngine';
import type { Motion } from './unboxingModel';

/**
 * entrance: wand up, a cast, a greeting. begin: wand up and a cast, because something the person asked for has begun.
 * payoff / triumph: it is really done (a cast, then a heart, or a cheer for the last one). fail: it is not.
 */
export type PandaCue = 'entrance' | 'begin' | 'payoff' | 'triumph' | 'fail' | 'goodbye';
export interface PandaProps {
  motion: Motion;
  /** What he does between cues: waiting for the person, watching a scan, or minding a long job. */
  idle: 'rest' | 'look' | 'work';
  cue: { name: PandaCue; n: number } | null;
  /** True once the 3D panda is on screen; false when the drawn one stands in. */
  onKind?: (real: boolean) => void;
}

const LOOPS: Record<PandaProps['idle'], readonly string[]> = { rest: COMPANION_CLIPS.idle, look: ['look_around', ...COMPANION_CLIPS.thinking], work: COMPANION_CLIPS.waiting };

async function modelBytes(): Promise<Uint8Array | null> {
  if (!api?.loadAvatar) return null;
  // The companion's own model first: it is the one with the wand and its clips.
  const own = await api.loadAvatar('21', 'companion');
  if (own) return own;
  const id = chosenAvatar(null, ((await api.listAvatars?.()) ?? []).map((a) => a.id));
  return id ? api.loadAvatar(id, 'companion') : null;
}

export function SetupPanda({ motion, idle, cue, onKind }: PandaProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const timers = useRef<number[]>([]);
  const [kind, setKind] = useState<'waking' | 'real' | 'drawn'>('waking');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const bytes = await modelBytes();
        if (!bytes) throw new Error('no model');
        const mod = await loadStage3d();
        if (!live || !canvas.current) return;
        const e = await mod.createAvatarEngine(canvas.current, bytes, { reducedMotion: motion === 'still', sway: false, maxTextureSize: motion === 'light' ? 1024 : 2048, maxFps: motion === 'light' ? 24 : 60 });
        if (!live) { e.dispose(); return; }
        engine.current = e; setKind('real'); onKind?.(true);
      } catch { if (live) { setKind('drawn'); onKind?.(false); } }
    })();
    const onSize = () => engine.current?.resize();
    window.addEventListener('resize', onSize);
    return () => { live = false; window.removeEventListener('resize', onSize); timers.current.forEach((t) => window.clearTimeout(t)); engine.current?.dispose(); engine.current = null; };
    // The model is loaded once; a later motion change only changes how often it is drawn (below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Still: one settled pose, then no more frames.
  useEffect(() => {
    const e = engine.current; if (!e) return;
    if (motion !== 'still') { e.setMaxFps(motion === 'light' ? 24 : 60); return; }
    e.setMaxFps(60); const t = window.setTimeout(() => e.setMaxFps(0), 500);
    return () => window.clearTimeout(t);
  }, [motion, kind]);
  useEffect(() => { engine.current?.playLoop(LOOPS[motion === 'still' ? 'rest' : idle], idle); }, [idle, motion, kind]);
  useEffect(() => {
    const e = engine.current;
    if (!e || !cue || motion === 'still') return;
    timers.current.forEach((t) => window.clearTimeout(t)); timers.current = [];
    const raise = wandPlan('wand_start', e.clips); const cast = wandPlan('wand', e.clips);
    const plan: Array<readonly string[]> = cue.name === 'goodbye' ? [COMPANION_CLIPS.goodbye]
      : cue.name === 'entrance' ? [...raise.map((c) => [c]), ...cast.slice(0, 1).map((c) => [c]), COMPANION_CLIPS.greeting]
        : cue.name === 'begin' ? [...raise, ...cast].map((c) => [c])
          : cue.name === 'fail' ? wandPlan('wand_fail', e.clips).map((c) => [c])
            : [...cast.slice(0, 1).map((c) => [c]), cue.name === 'triumph' ? COMPANION_CLIPS.celebrating : ['heart_pose', ...COMPANION_CLIPS.celebrating]];
    let at = 0;
    for (const clips of plan) {
      const play = () => e.playOnce(clips, cue.name);
      if (at === 0) play(); else timers.current.push(window.setTimeout(play, at));
      at += Math.max(0, (WAND_CLIP_SECONDS[clips[0]] ?? 1.4) * 1000 - 100);
    }
    // A cue given while the model was still loading: `kind` runs this again once he is there.
  }, [cue, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`ub-panda is-${kind}`} data-panda={kind} aria-hidden="true">
      <div className="ub-panda-light" />
      <canvas ref={canvas} hidden={kind === 'drawn'} />
      {kind === 'drawn' && <DrawnPanda key={cue ? `${cue.name}${cue.n}` : 'rest'} act={cue?.name ?? null} />}
      <div className="ub-panda-floor" />
    </div>
  );
}

/** An original panda in a few shapes: scarf, robe and a wand with a star. The wand arm is its own group so it can cast. */
function DrawnPanda({ act }: { act: PandaCue | null }) {
  return (
    <svg className={`ub-drawn${act ? ` do-${act}` : ''}`} viewBox="0 0 300 400" focusable="false">
      <defs>
        <radialGradient id="ub-fur" cx=".42" cy=".3" r=".8"><stop offset="0" stopColor="#fff" /><stop offset=".62" stopColor="#dfe6f7" /><stop offset="1" stopColor="#8f9cc9" /></radialGradient>
        <radialGradient id="ub-ink" cx=".4" cy=".25" r=".9"><stop offset="0" stopColor="#3a3f5c" /><stop offset="1" stopColor="#0c0e1a" /></radialGradient>
        <linearGradient id="ub-robe" x1="0" y1="0" x2=".5" y2="1"><stop offset="0" stopColor="#3b2f78" /><stop offset="1" stopColor="#141033" /></linearGradient>
        <linearGradient id="ub-scarf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6af5e2" /><stop offset="1" stopColor="#138f97" /></linearGradient>
        <radialGradient id="ub-star" cx=".5" cy=".5" r=".5"><stop offset="0" stopColor="#fff" /><stop offset=".3" stopColor="#8ffcec" stopOpacity=".8" /><stop offset="1" stopColor="#40e8d6" stopOpacity="0" /></radialGradient>
      </defs>
      <ellipse cx="116" cy="372" rx="34" ry="17" fill="url(#ub-ink)" /><ellipse cx="184" cy="372" rx="34" ry="17" fill="url(#ub-ink)" />
      <path d="M150 196c56 0 78 60 84 158-30 18-138 18-168 0 6-98 28-158 84-158z" fill="url(#ub-robe)" />
      <path d="M66 354c30 18 138 18 168 0l1 8c-32 19-138 19-170 0z" fill="#d9b26a" />
      <g fill="#f0cf8a"><circle cx="112" cy="300" r="2.4" /><circle cx="186" cy="282" r="2" /><circle cx="128" cy="332" r="1.8" /><circle cx="176" cy="328" r="2.6" /><path d="M150 262a17 17 0 1 0 14 27 21 21 0 0 1-14-27z" /></g>
      <path d="M84 226c-26 16-36 46-32 74 10 8 24 6 30-4 0-22 6-38 20-50z" fill="url(#ub-ink)" />
      <g className="ub-drawn-head">
        <circle cx="78" cy="62" r="28" fill="url(#ub-ink)" /><circle cx="222" cy="62" r="28" fill="url(#ub-ink)" />
        <ellipse cx="150" cy="122" rx="94" ry="84" fill="url(#ub-fur)" />
        <path d="M140 44c4-20 22-24 30-16-10 2-12 8-12 14 8-6 18-4 20 2-10 0-16 6-22 10z" fill="#f4f7ff" />
        <ellipse cx="110" cy="122" rx="25" ry="30" transform="rotate(24 110 122)" fill="url(#ub-ink)" /><ellipse cx="190" cy="122" rx="25" ry="30" transform="rotate(-24 190 122)" fill="url(#ub-ink)" />
        <g className="ub-drawn-eyes"><circle cx="114" cy="121" r="13" fill="#eafffb" /><circle cx="186" cy="121" r="13" fill="#eafffb" /><circle cx="116" cy="122" r="8.5" fill="#0e7f86" /><circle cx="184" cy="122" r="8.5" fill="#0e7f86" /><circle cx="117" cy="122" r="4.6" fill="#041318" /><circle cx="183" cy="122" r="4.6" fill="#041318" /><circle cx="120" cy="118" r="2.8" fill="#fff" /><circle cx="186" cy="118" r="2.8" fill="#fff" /></g>
        <ellipse cx="150" cy="149" rx="10" ry="7" fill="#141726" /><path d="M150 156v6m0 0c-6 9-17 8-21 2m21-2c6 9 17 8 21 2" fill="none" stroke="#141726" strokeWidth="3.4" strokeLinecap="round" />
      </g>
      <path d="M86 196c36 24 92 24 128 0 8 10 6 22-4 28-34 18-86 18-120 0-10-6-12-18-4-28z" fill="url(#ub-scarf)" /><path d="M104 224c-10 26-8 48-20 66 14 4 30 0 36-8 4-20 6-34 10-50z" fill="url(#ub-scarf)" />
      <g className="ub-drawn-wand">
        <path d="M212 228c22 4 40-6 50-26 10-4 20 4 20 14-10 34-36 52-66 48z" fill="url(#ub-ink)" />
        <path d="M262 214l20-74" stroke="#c9a15c" strokeWidth="6" strokeLinecap="round" /><circle className="ub-drawn-glow" cx="284" cy="130" r="44" fill="url(#ub-star)" />
        <path d="M284 112l5 13 13 5-13 5-5 13-5-13-13-5 13-5z" fill="#fff" />
      </g>
    </svg>
  );
}
