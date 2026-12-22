/**
 * The panda of the first run: the real #21 with his wand when his model is on this PC (the host's avatar library and the
 * existing avatar engine, unchanged), else a picture of the same #21. Owner 2026-12-22: never another character.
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
  /** True once the 3D panda is on screen; false when his picture stands in. */
  onKind?: (real: boolean) => void;
  /** Filled with the way to ask where the tip of his wand is (fractions of his box); null while no wand is in his paw. */
  tip?: React.MutableRefObject<(() => { x: number; y: number } | null) | null>;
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

export function SetupPanda({ motion, idle, cue, onKind, tip }: PandaProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const timers = useRef<number[]>([]);
  const [kind, setKind] = useState<'waking' | 'real' | 'still'>('waking');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        // His wand comes along: without it the light of a spell would start in the air (owner 2026-12-22: "stars from his mouth").
        const [bytes, prop] = await Promise.all([modelBytes(), api?.loadAvatarProp?.('21').catch(() => null) ?? null]);
        if (!bytes) throw new Error('no model');
        const mod = await loadStage3d();
        if (!live || !canvas.current) return;
        const e = await mod.createAvatarEngine(canvas.current, bytes, { reducedMotion: motion === 'still', sway: false, maxTextureSize: motion === 'light' ? 1024 : 2048, maxFps: motion === 'light' ? 24 : 60, prop });
        if (!live) { e.dispose(); return; }
        engine.current = e; if (tip) tip.current = () => e.tipAt(); setKind('real'); onKind?.(true);
      } catch { if (live) { setKind('still'); onKind?.(false); } }
    })();
    const onSize = () => engine.current?.resize();
    window.addEventListener('resize', onSize);
    return () => { live = false; window.removeEventListener('resize', onSize); timers.current.forEach((t) => window.clearTimeout(t)); engine.current?.dispose(); engine.current = null; if (tip) tip.current = null; };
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
      <canvas ref={canvas} hidden={kind === 'still'} />
      {kind === 'still' && <StillPanda act={cue?.name ?? null} />}
      <div className="ub-panda-floor" />
    </div>
  );
}

/**
 * A small #21 who pulls the progress bar along on a rope (owner 2026-12-22). He stands where the real progress is: when a step cannot
 * be measured he keeps pulling on the spot. The same model, drawn small and slowly; without it (or without 3D) the bar stands alone.
 */
export function TugPanda({ percent, motion }: { percent: number; motion: Motion }) {
  const canvas = useRef<HTMLCanvasElement>(null); const engine = useRef<AvatarEngine | null>(null); const [here, setHere] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const bytes = await modelBytes(); if (!bytes) return;
        const mod = await loadStage3d(); if (!live || !canvas.current) return;
        const e = await mod.createAvatarEngine(canvas.current, bytes, { reducedMotion: motion === 'still', sway: false, maxTextureSize: 512, maxFps: motion === 'light' ? 15 : 30 });
        if (!live) { e.dispose(); return; }
        engine.current = e; e.playLoop(['walk'], 'pull', true); e.setFacing(Math.PI / 2); setHere(true);
        if (motion === 'still') window.setTimeout(() => engine.current?.setMaxFps(0), 600);
      } catch { /* the bar says the same without him */ }
    })();
    return () => { live = false; engine.current?.dispose(); engine.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className={`ub-tug${here ? ' is-here' : ''}`} style={{ left: `calc((100% - 62px) * ${Math.max(0, Math.min(100, percent)) / 100})` }} aria-hidden="true"><i /><canvas ref={canvas} /></div>;
}

/** The same #21 as a picture, for a PC that cannot show him in 3D. Without his picture there is only the light: never another panda. */
function StillPanda({ act }: { act: PandaCue | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let live = true; void api?.loadPortrait?.('21').then((u) => { if (live) setSrc(u); }).catch(() => undefined); return () => { live = false; }; }, []);
  return <div className={`ub-still${act ? ` do-${act}` : ''}`}>{src && <img src={src} alt="" />}</div>;
}
