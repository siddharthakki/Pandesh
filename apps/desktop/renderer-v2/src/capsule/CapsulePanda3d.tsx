/**
 * The capsule header's role panda in 3D (the companion's avatar engine, low fps, hard cap on simultaneous capsules).
 * It renders nothing while it has no 3D slot or the model is missing, so the caller keeps showing the flat portrait.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../bridge';
import { loadStage3d } from '../stage/loadStage3d';
import type { AvatarEngine } from '../stage/engine/avatarEngine';
import type { CapsuleStateKind } from './capsuleModel';
import {
  CAPSULE_3D_TEXTURE, LEASE_KEY, LEASE_RENEW_MS, FRESH_SIGNATURE, SIGNATURE_MS, capsule3dFps, capsuleClipPlan, claimSlot, justCompleted, parseLeases, releaseSlot, roleAvatarId, signatureFor, signaturePlayed, signatureWait,
} from './capsulePanda3dModel';

const OWNER = `w${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** Try to hold a slot; renewed on a timer, released on unmount. */
function useSlot(wanted: boolean): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    if (!wanted) { setGranted(false); return; }
    const attempt = () => {
      try {
        const r = claimSlot(parseLeases(localStorage.getItem(LEASE_KEY)), OWNER, Date.now());
        localStorage.setItem(LEASE_KEY, JSON.stringify(r.leases));
        setGranted(r.granted);
      } catch { setGranted(false); }
    };
    attempt();
    const t = window.setInterval(attempt, LEASE_RENEW_MS);
    return () => {
      window.clearInterval(t);
      try { localStorage.setItem(LEASE_KEY, JSON.stringify(releaseSlot(parseLeases(localStorage.getItem(LEASE_KEY)), OWNER))); } catch { /* ignore */ }
    };
  }, [wanted]);
  return granted;
}

export function CapsulePanda3d({ panda, role, kind, onReady }: { panda: string; role: string; kind: CapsuleStateKind; onReady?: (ready: boolean) => void }) {
  const avatarId = roleAvatarId(panda);
  const slot = useSlot(avatarId !== null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<AvatarEngine | null>(null);
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [offscreen, setOffscreen] = useState(false);
  const [moving, setMoving] = useState(false);
  const prevKind = useRef<CapsuleStateKind | null>(null);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => { const e = entries[entries.length - 1]; if (e) setOffscreen(!e.isIntersecting); });
    io.observe(c);
    return () => io.disconnect();
  }, [slot]);

  // The model: loaded only while this capsule holds a slot; a failure just leaves the portrait.
  useEffect(() => {
    if (!slot || !avatarId) return;
    let live = true;
    void (async () => {
      try {
        const [mod, bytes, prop] = await Promise.all([loadStage3d('stage3d.js'), api.loadAvatar?.(avatarId, 'stage') ?? Promise.resolve(null), api.loadAvatarProp?.(avatarId).catch(() => null) ?? Promise.resolve(null)]);
        if (!live || !canvasRef.current || !bytes) return;
        const e = await mod.createAvatarEngine(canvasRef.current, bytes, {
          sway: false, maxFps: 0, maxTextureSize: CAPSULE_3D_TEXTURE, prop,
          reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
        });
        if (!live) { e.dispose(); return; }
        engine.current = e;
        setReady(true);
      } catch { /* the portrait stays */ }
    })();
    return () => { live = false; engine.current?.dispose(); engine.current = null; setReady(false); };
  }, [slot, avatarId]);

  useEffect(() => {
    const e = engine.current;
    if (!ready || !e) return;
    const plan = capsuleClipPlan(kind, justCompleted(prevKind.current, kind));
    e.playLoop(plan.loop, plan.label, true);
    if (plan.once) e.playOnce(plan.once, 'celebrating');
    prevKind.current = kind;
  }, [ready, kind]);

  // At work: his own move with his tool at the start and at most twice more; only while someone can see it. The count is kept
  // in a ref, so hiding the window or losing the 3D slot does not start it over.
  const moves = useRef(FRESH_SIGNATURE);
  useEffect(() => {
    moves.current = signatureFor(moves.current, kind);
    const e = engine.current;
    const signature = e?.signature;
    if (!ready || !e || !signature || kind !== 'working' || hidden || offscreen) return;
    let end = 0; let next = 0;
    const plan = () => {
      const wait = signatureWait(moves.current, Date.now());
      if (wait !== null) next = window.setTimeout(move, wait);
    };
    const move = () => {
      moves.current = signaturePlayed(moves.current, Date.now());
      setMoving(true); e.playOnce([signature], 'working');
      window.clearTimeout(end); end = window.setTimeout(() => setMoving(false), SIGNATURE_MS);
      plan();
    };
    plan();
    return () => { window.clearTimeout(next); window.clearTimeout(end); setMoving(false); };
  }, [ready, kind, hidden, offscreen]);

  useEffect(() => { onReady?.(ready); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { engine.current?.setMaxFps(capsule3dFps({ hidden, offscreen, kind, moving })); }, [ready, hidden, offscreen, kind, moving]);

  if (!slot || !avatarId) return null;
  return <canvas ref={canvasRef} className={`pcap-face3d${ready ? ' ready' : ''}`} width={112} height={112} role="img" aria-label={`Panda: ${role}`} title={role} />;
}
