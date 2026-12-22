/**
 * renderer/v2/stage-demo.html: the Stage on its own, playing the scripted demo. "Mic" drives the orb from the real
 * microphone level (local only; nothing is recorded or sent).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage } from '../Stage';
import { createStageController } from '../stageModel';
import { demoGraph } from './demoGraph';
import { DEMO_SCENES, runDemo, type DemoRun, type DemoScene } from './demoScript';
import type { StageCard, StageNode } from '../stageTypes';

const OPEN_KIND: Record<StageNode['kind'], StageCard['kind']> = { person: 'text', mail: 'mail', file: 'file', task: 'task', note: 'text', skill: 'text', event: 'calendar', folder: 'file', app: 'app' };

function DemoApp() {
  const controller = useMemo(() => createStageController(), []);
  const graph = useMemo(() => demoGraph(), []);
  const run = useRef<DemoRun | null>(null);
  const [mic, setMic] = useState<{ stop(): void } | null>(null);
  const [micError, setMicError] = useState('');

  const [scene, setScene] = useState<DemoScene>(() => (new URLSearchParams(location.search).get('scene') as DemoScene) || 'all');
  const start = (which: DemoScene = scene) => {
    run.current?.cancel();
    controller.dispatch({ type: 'sleep' });
    for (const c of controller.getState().cards) controller.dispatch({ type: 'uncard', id: c.id });
    for (const t of controller.getState().tasks) controller.dispatch({ type: 'task', task: { ...t, state: 'done' } });
    run.current = runDemo(controller, which);
  };
  useEffect(() => { const t = window.setTimeout(start, 600); return () => { window.clearTimeout(t); run.current?.cancel(); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleMic = async () => {
    if (mic) { mic.stop(); setMic(null); return; }
    try {
      run.current?.cancel();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize); let raf = 0;
      controller.dispatch({ type: 'wake' }); controller.dispatch({ type: 'mood', mood: 'listening' });
      controller.dispatch({ type: 'say', text: '' }); controller.dispatch({ type: 'heard', text: '(listening to your microphone: the orb follows your voice)' });
      const tick = () => {
        an.getByteTimeDomainData(buf); let sum = 0;
        for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
        controller.dispatch({ type: 'level', value: Math.min(1, Math.sqrt(sum / buf.length) * 5) });
        raf = requestAnimationFrame(tick);
      };
      tick();
      setMicError('');
      setMic({ stop: () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); void ctx.close(); controller.dispatch({ type: 'level', value: 0 }); controller.dispatch({ type: 'mood', mood: 'idle' }); } });
    } catch (err) { setMicError(err instanceof Error ? err.message : String(err)); }
  };

  return (
    <Stage
      wakePhrase="Hey Pandesh"
      controller={controller}
      graph={graph}
      onAction={(cardId, actionId) => run.current?.answer(cardId, actionId)}
      onOpenNode={(node) => controller.dispatch({ type: 'card', card: {
        id: `open:${node.id}`, kind: OPEN_KIND[node.kind], sourceNodeId: node.id,
        meta: `${node.kind}${node.when ? ` · ${node.when}` : ''}`, title: node.label, body: node.summary,
      } })}
      toolbar={<>
        <select aria-label="Demo scene" value={scene} onChange={(e) => { const v = e.target.value as DemoScene; setScene(v); start(v); }}>
          {DEMO_SCENES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <button type="button" onClick={() => start()}>Replay</button>
        <button type="button" onClick={() => void toggleMic()} title={micError || 'Drive the orb with your microphone'}>{mic ? 'Mic on' : 'Mic'}</button>
      </>}
    />
  );
}

createRoot(document.getElementById('root')!).render(<DemoApp />);
