/**
 * The panda avatar's 3D engine (three.js, MIT): one rigged, animated GLB on a transparent canvas. Ships inside
 * renderer/v2/stage3d.js with the Stage engine, so the window's start-up never pays for it.
 *
 * The GLB comes as bytes from the host (window.desktop.loadAvatar): no fetch, no network, the window's CSP unchanged.
 * Which clip plays for which state is decided in avatar/avatarModel.ts; this file only plays it, with cross-fades,
 * and returns to the current mood after a one-off gesture.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { cueHoldMs, isCue, pickClip, type AvatarCue, type AvatarState } from '../../avatar/avatarModel';
import type { StageMood } from '../stageTypes';

export interface AvatarEngineOptions {
  reducedMotion?: boolean;
  /** Textures larger than this are drawn down to it on load (the #21 basecolor is 8K: 256 MB of GPU memory as is). */
  maxTextureSize?: number;
  /** Demo/debug only: puts the three.js internals on window.__pandeshAvatar. */
  debug?: boolean;
}

export interface AvatarEngine {
  readonly clips: readonly string[];
  /** The looping state (the Stage's mood). During a gesture it takes effect when the gesture ends. */
  setMood(mood: StageMood): void;
  /** A one-off gesture (greeting, celebrating, goodbye), then back to the mood. */
  cue(cue: AvatarCue): void;
  /** The clip playing now and the state it plays for. */
  playing(): { state: AvatarState; clip: string | null };
  resize(): void;
  dispose(): void;
}

const FADE_S = 0.35;

function parseGlb(bytes: Uint8Array): Promise<{ scene: any; animations: any[] }> {
  // A copy into a fresh ArrayBuffer: the IPC buffer may be a view into a larger one.
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const loader = new GLTFLoader();
  // Embedded images become blob: URLs. GLTFLoader's default ImageBitmapLoader fetch()es them, which the window's CSP
  // (no connect-src) refuses, leaving the panda untextured. An <img> is allowed (img-src blob:), so load them that way.
  loader.register((parser: any) => { parser.textureLoader = new THREE.TextureLoader(parser.options.manager); return { name: 'pandesh_img_textures' }; });
  return new Promise((resolve, reject) => loader.parse(buffer, '', resolve, (err: unknown) => reject(err instanceof Error ? err : new Error(String(err)))));
}

const TEXTURE_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap'] as const;

function shrinkTextures(root: any, max: number): void {
  const seen = new Set<any>();
  root.traverse((o: any) => {
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) for (const key of TEXTURE_KEYS) {
      const tex = m[key];
      if (!tex || seen.has(tex)) continue;
      seen.add(tex);
      const img = tex.image as { width?: number; height?: number; close?: () => void } | undefined;
      if (!img?.width || !img.height || Math.max(img.width, img.height) <= max) continue;
      const scale = max / Math.max(img.width, img.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img as CanvasImageSource, 0, 0, canvas.width, canvas.height);
      img.close?.(); // an ImageBitmap's memory goes now, not at the next GC
      tex.image = canvas;
      tex.needsUpdate = true;
    }
  });
}

export async function createAvatarEngine(canvas: HTMLCanvasElement, bytes: Uint8Array, options: AvatarEngineOptions = {}): Promise<AvatarEngine> {
  const gltf = await parseGlb(bytes);
  const model = gltf.scene;
  shrinkTextures(model, options.maxTextureSize ?? 2048);
  model.traverse((o: any) => { if (o.isMesh) o.frustumCulled = false; }); // skinned bounds lag the pose

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x2a2238, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.5, 3, 2.5); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9db4ff, 1.4); rim.position.set(-2, 2, -2.5); scene.add(rim);

  // Stand the model on the ground, centred, and frame it whole (head room for jumps and cheers).
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));
  const turn = new THREE.Group(); turn.add(model); scene.add(turn);
  const height = size.y || 1;
  const camera = new THREE.PerspectiveCamera(28, 1, height / 100, height * 50);
  const frame = () => {
    const w = canvas.clientWidth || 1; const h = canvas.clientHeight || 1;
    camera.aspect = w / h;
    const fitH = height * 1.18; const fitW = Math.max(size.x, size.z) * 1.6;
    const vfov = THREE.MathUtils.degToRad(camera.fov);
    const distH = fitH / 2 / Math.tan(vfov / 2);
    const distW = fitW / 2 / Math.tan(vfov / 2) / camera.aspect;
    const dist = Math.max(distH, distW);
    camera.position.set(0, height * 0.55, dist);
    camera.lookAt(0, height * 0.5, 0);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  frame();

  const mixer = new THREE.AnimationMixer(model);
  const clips: any[] = gltf.animations ?? [];
  const names = clips.map((c) => c.name as string);
  const byName = new Map<string, any>(clips.map((c) => [c.name, c]));

  let mood: StageMood = 'idle';
  let state: AvatarState = 'idle';
  let currentClip: string | null = null;
  let currentAction: any = null;
  let cueTimer = 0;

  const play = (next: AvatarState) => {
    const name = pickClip(next, names);
    window.clearTimeout(cueTimer);
    state = next;
    canvas.dataset.state = next;
    if (!name) { canvas.dataset.clip = ''; return; }
    if (name === currentClip && !isCue(next)) { canvas.dataset.clip = name; return; }
    const action = mixer.clipAction(byName.get(name));
    action.reset();
    if (isCue(next)) { action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; }
    else action.setLoop(THREE.LoopRepeat, Infinity);
    action.enabled = true;
    action.setEffectiveWeight(1);
    if (currentAction && currentAction !== action) action.crossFadeFrom(currentAction, FADE_S, false);
    action.play();
    currentAction = action; currentClip = name;
    canvas.dataset.clip = name;
    // A gesture never holds the panda for long (cheer runs 12 s): back to the mood after at most CUE_MAX_S of real time.
    if (isCue(next)) cueTimer = window.setTimeout(() => { if (isCue(state)) play(mood); }, cueHoldMs(byName.get(name).duration));
  };
  mixer.addEventListener('finished', (e: { action: unknown }) => { if (e.action === currentAction && isCue(state)) play(mood); });
  play('idle');

  if (options.debug) (window as unknown as { __pandeshAvatar?: unknown }).__pandeshAvatar = { model, renderer, scene, camera, mixer };

  const clock = new THREE.Clock();
  let raf = 0; let disposed = false;
  const tick = () => {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    // Clamped so a hidden window coming back does not jump, loose enough that slow frames stay near real time.
    const dt = Math.min(clock.getDelta(), 0.25);
    mixer.update(dt);
    // A slow, small sway so a resting panda still reads as alive (off with reduced motion).
    if (!options.reducedMotion) turn.rotation.y = Math.sin(clock.elapsedTime * 0.25) * 0.18;
    renderer.render(scene, camera);
  };
  tick();

  return {
    clips: names,
    setMood(next) { mood = next; if (!isCue(state)) play(next); },
    cue(c) { play(c); },
    playing: () => ({ state, clip: currentClip }),
    resize: frame,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(cueTimer);
      mixer.stopAllAction();
      model.traverse((o: any) => {
        o.geometry?.dispose?.();
        const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of mats) { for (const k of TEXTURE_KEYS) m[k]?.dispose?.(); m.dispose?.(); }
      });
      renderer.dispose();
    },
  };
}
