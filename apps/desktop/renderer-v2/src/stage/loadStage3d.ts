/**
 * Loads the Stage's three.js engine (renderer/v2/stage3d.js) the first time the Stage opens.
 * A same-folder script, so the window's CSP (script-src 'self') is unchanged and nothing comes from the network.
 */
import type { createStageEngine } from './engine/stageEngine';
import type { createAvatarEngine } from './engine/avatarEngine';

/** The Stage's orb and brain, and (same script) the panda avatar. */
export interface Stage3DModule { createStageEngine: typeof createStageEngine; createAvatarEngine: typeof createAvatarEngine }

let loading: Promise<Stage3DModule> | null = null;

export function loadStage3d(src = 'stage3d.js'): Promise<Stage3DModule> {
  const ready = (window as unknown as { PandeshStage3D?: Stage3DModule }).PandeshStage3D;
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;
  loading = new Promise<Stage3DModule>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      const mod = (window as unknown as { PandeshStage3D?: Stage3DModule }).PandeshStage3D;
      if (mod) resolve(mod); else reject(new Error('the Stage engine script loaded but did not start'));
    };
    script.onerror = () => { loading = null; reject(new Error('the Stage engine (stage3d.js) could not be loaded')); };
    document.head.appendChild(script);
  });
  return loading;
}
