// Render quality. The office shares the GPU with local models (Ollama), so the default is light:
// no post-processing, no soft shadows, 1x resolution, 30 frames per second, nothing drawn while hidden.
// Add ?hq to the address for the full look.
import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';

export const LITE = typeof location === 'undefined' || !new URLSearchParams(location.search).has('hq');
const FPS = 30;

/** In light mode the canvas uses frameloop="demand"; this asks for at most FPS frames a second, and none while the page is hidden. */
export function FrameCap() {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (!LITE) return undefined;
    let timer = null;
    const start = () => { if (!timer && !document.hidden) timer = setInterval(() => invalidate(), 1000 / FPS); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener('visibilitychange', onVis);
    start();
    return () => { stop(); document.removeEventListener('visibilitychange', onVis); };
  }, [invalidate]);
  return null;
}
