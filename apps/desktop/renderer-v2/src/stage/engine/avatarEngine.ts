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
import { CLIP_PREFS, cueHoldMs, type AvatarCue, type AvatarState } from '../../avatar/avatarModel';
import { pickFrom } from '../../avatar/companionModel';
import { FLY_CLIP, burstDue, holdsProp, within, type AvatarPropFiles } from '../../avatar/propModel';
import type { StageMood } from '../stageTypes';
import { attachProp, studioReflections, type HeldProp } from './pandaProps';
import { createPropEffects, type PropEffects } from './propEffects';

export interface AvatarEngineOptions {
  reducedMotion?: boolean;
  /** Textures larger than this are drawn down to it on load (the #21 basecolor is 8K: 256 MB of GPU memory as is). */
  maxTextureSize?: number;
  /** Demo/debug only: puts the three.js internals on window.__pandeshAvatar. */
  debug?: boolean;
  /** The slow idle sway (the Stage). The desktop companion turns the panda itself, so it switches this off. */
  sway?: boolean;
  /** Keep the drawn frame readable, so opaqueAt can tell the panda from the transparent space around it. */
  hitTest?: boolean;
  /** Frames per second at start (0 = paused). Default 60. */
  maxFps?: number;
  /** What he holds (the host's loadAvatarProp). Missing or broken: the panda is shown with an empty paw. */
  prop?: AvatarPropFiles | null;
}

export interface AvatarEngine {
  readonly clips: readonly string[];
  /** This specialist's own move, when his prop brought one. */
  readonly signature: string | null;
  /** The looping state (the Stage's mood). During a gesture it takes effect when the gesture ends. */
  setMood(mood: StageMood): void;
  /** A one-off gesture (greeting, celebrating, goodbye), then back to the mood. */
  cue(cue: AvatarCue): void;
  /** The clip playing now and the state it plays for. */
  playing(): { state: AvatarState; clip: string | null };
  /** A looping state by its clip preferences (the companion's modes). During a one-off it takes effect after it, unless interrupt. */
  playLoop(prefs: readonly string[], label: string, interrupt?: boolean): void;
  /** A one-off clip by its preferences, then back to the loop (held at most CUE_MAX_S, or holdMs when given; a clip shorter than holdMs repeats until then). */
  playOnce(prefs: readonly string[], label: string, holdMs?: number): void;
  /** The label of what plays now (a mood, a cue, a companion mode). */
  label(): string;
  /** Turn the panda to face this way (radians around the vertical axis, 0 = towards the viewer). */
  setFacing(yaw: number): void;
  /** Frame cap; 0 pauses drawing and animation until set again. */
  setMaxFps(fps: number): void;
  /** Whether the canvas pixel under this point (CSS px, canvas-relative) belongs to the panda. Needs hitTest. */
  opaqueAt(x: number, y: number): boolean;
  /** Where the tip of what he holds is on the canvas now (0..1 from the top left), or null while his paw is empty. */
  tipAt(): { x: number; y: number } | null;
  resize(): void;
  dispose(): void;
}

const FADE_S = 0.35;
/** Between the wand's own clips, which start where the one before ended. */
const CHAIN_FADE_S = 0.1;
/** How fast the air rushes past while he flies (panda heights per second). */
const FLY_WIND = 1.4;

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

interface Held { item: HeldProp; fx: PropEffects | null; spec: AvatarPropFiles['spec']; clips: any[]; side: -1 | 1; dispose(): void }

/** Loads what he holds and puts it in his paw. Any problem leaves the paw empty: a prop must never cost the owner the panda. */
async function holdProp(files: AvatarPropFiles, model: any, renderer: any, maxTexture: number): Promise<Held | null> {
  let reflections: any = null; let item: HeldProp | null = null; let fx: PropEffects | null = null;
  const dispose = () => { fx?.dispose(); item?.dispose(); reflections?.dispose(); };
  try {
    const [prop, moves] = await Promise.all([parseGlb(files.prop), files.clips ? parseGlb(files.clips) : null]);
    shrinkTextures(prop.scene, maxTexture);
    reflections = studioReflections(renderer);
    item = attachProp(model, prop.scene, files.spec, reflections.texture);
    fx = files.spec.fx ? createPropEffects(item.tip, files.spec.fx) : null;
    return { item, fx, spec: files.spec, clips: moves?.animations ?? [], side: /Left/.test(files.spec.bone) ? 1 : -1, dispose };
  } catch (err) {
    console.warn('The panda is shown without his prop:', err instanceof Error ? err.message : err);
    dispose();
    return null;
  }
}

export async function createAvatarEngine(canvas: HTMLCanvasElement, bytes: Uint8Array, options: AvatarEngineOptions = {}): Promise<AvatarEngine> {
  const gltf = await parseGlb(bytes);
  const model = gltf.scene;
  shrinkTextures(model, options.maxTextureSize ?? 2048);
  model.traverse((o: any) => { if (o.isMesh) o.frustumCulled = false; }); // skinned bounds lag the pose

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: Boolean(options.hitTest) });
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
  // Owner 2026-12-18 ("face is cut off" when he runs): some clips hold the body far off the standing pose (the run clip's
  // hips sit 0.27 forward), so side-on he stood half outside his window. Each frame the body is kept centred on what is
  // actually drawn: the middle of his head, hips and feet.
  const keyBones = ['HeadTop_End', 'Head', 'Hips', 'LeftFoot', 'RightFoot'].map((n) => model.getObjectByName(`mixamorig${n}`) ?? model.getObjectByName(`mixamorig:${n}`)).filter(Boolean) as any[];
  const bonePos = new THREE.Vector3();
  const keepCentred = (dt: number) => {
    if (keyBones.length < 2) return;
    turn.updateMatrixWorld(true);
    let lo = Infinity, hi = -Infinity;
    for (const b of keyBones) { b.getWorldPosition(bonePos); const x = bonePos.x - turn.position.x; if (x < lo) lo = x; if (x > hi) hi = x; }
    const target = -(lo + hi) / 2;
    turn.position.x += (target - turn.position.x) * Math.min(1, dt * 10);
  };
  const height = size.y || 1;
  const camera = new THREE.PerspectiveCamera(28, 1, height / 100, height * 50);
  // The wand reaches out to one side: the view follows it a little, so the star stays inside the narrow desktop window. A
  // specialist's own move swings wider: the view steps back for it.
  let pan = 0; let room = 1; let fitDistance = 1;
  const aim = () => {
    camera.position.set(pan, height * 0.55, fitDistance * room);
    camera.lookAt(pan, height * 0.5, 0);
  };
  const frame = () => {
    const w = canvas.clientWidth || 1; const h = canvas.clientHeight || 1;
    camera.aspect = w / h;
    const fitH = height * 1.18; const fitW = Math.max(size.x, size.z) * 1.6;
    const vfov = THREE.MathUtils.degToRad(camera.fov);
    const distH = fitH / 2 / Math.tan(vfov / 2);
    const distW = fitW / 2 / Math.tan(vfov / 2) / camera.aspect;
    fitDistance = Math.max(distH, distW);
    aim();
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  frame();

  const mixer = new THREE.AnimationMixer(model);
  const held = options.prop ? await holdProp(options.prop, model, renderer, options.maxTextureSize ?? 2048) : null;
  if (held?.fx) scene.add(held.fx.object);
  // The clips made for the prop replace the panda's own of the same name (in memory; his file stays as it is).
  const own: any[] = gltf.animations ?? [];
  const added = held?.clips ?? [];
  // They were authored on the wand model: a track for a bone this panda lacks is left out.
  for (const c of added) c.tracks = c.tracks.filter((t: any) => model.getObjectByName(THREE.PropertyBinding.parseTrackName(t.name).nodeName));
  const clips: any[] = [...own.filter((c) => !added.some((a) => a.name === c.name)), ...added];
  const names = clips.map((c) => c.name as string);
  const byName = new Map<string, any>(clips.map((c) => [c.name, c]));

  let loopPrefs: readonly string[] = CLIP_PREFS.idle;
  let loopLabel = 'idle';
  let onceLabel: string | null = null;
  let label = 'idle';
  let currentClip: string | null = null;
  let currentAction: any = null;
  let cueTimer = 0;
  /** The moment of the clip up to which its hits were fired; -1 = it just started. */
  let effectsAt = -1;

  const start = (name: string | null, once: boolean, nextLabel: string, holdMs?: number) => {
    window.clearTimeout(cueTimer);
    label = nextLabel;
    canvas.dataset.state = nextLabel;
    if (!name) { canvas.dataset.clip = ''; return; }
    if (name === currentClip && !once && currentAction?.loop === THREE.LoopRepeat) { canvas.dataset.clip = name; return; }
    const action = mixer.clipAction(byName.get(name));
    action.reset();
    const repeats = once && holdMs !== undefined && holdMs > byName.get(name).duration * 1000 + 50;
    if (once && !repeats) { action.setLoop(THREE.LoopOnce, 1); action.clampWhenFinished = true; }
    else action.setLoop(THREE.LoopRepeat, Infinity);
    action.enabled = true;
    action.setEffectiveWeight(1);
    if (currentAction && currentAction !== action) action.crossFadeFrom(currentAction, name.startsWith('wand_') && currentClip?.startsWith('wand_') ? CHAIN_FADE_S : FADE_S, false);
    action.play();
    currentAction = action; currentClip = name; effectsAt = -1;
    canvas.dataset.clip = name;
    // A one-off never holds the panda for long (cheer runs 12 s): back to the loop after at most CUE_MAX_S of real time.
    if (once) cueTimer = window.setTimeout(() => { if (onceLabel) backToLoop(); }, holdMs ?? cueHoldMs(byName.get(name).duration));
  };
  const backToLoop = () => { onceLabel = null; start(pickFrom(loopPrefs, names), false, loopLabel); };
  const playLoop = (prefs: readonly string[], nextLabel: string, interrupt = false) => {
    loopPrefs = prefs; loopLabel = nextLabel;
    if (interrupt) onceLabel = null;
    if (!onceLabel) start(pickFrom(prefs, names), false, nextLabel);
  };
  const playOnce = (prefs: readonly string[], nextLabel: string, holdMs?: number) => { onceLabel = nextLabel; start(pickFrom(prefs, names), true, nextLabel, holdMs); };
  mixer.addEventListener('finished', (e: { action: unknown }) => { if (e.action === currentAction && onceLabel) backToLoop(); });
  playLoop(CLIP_PREFS.idle, 'idle');

  if (options.debug) (window as unknown as { __pandeshAvatar?: unknown }).__pandeshAvatar = { model, renderer, scene, camera, mixer };

  const clock = new THREE.Clock();
  let raf = 0; let disposed = false;
  let maxFps = options.maxFps ?? 60;
  let lastDraw = 0;
  let elapsed = 0;
  let facing = 0;
  const sway = options.sway !== false && !options.reducedMotion;
  /** The prop and its light follow the clip that plays: in the paw or put away, its trail, its hits, the wind of a flight. */
  const stepProp = (dt: number) => {
    if (!held) return;
    const time: number = currentAction?.time ?? 0;
    const show = holdsProp(currentClip);
    if (show !== held.item.shown()) held.item.show(show);
    turn.updateMatrixWorld(true);
    held.item.update(dt, currentClip, time);
    const fx = held.fx; const spec = held.spec.fx;
    if (!fx || !spec) return;
    const name = currentClip ?? '';
    fx.shine(show ? spec.glow?.clips?.[name] ?? spec.glow?.idle ?? 0 : 0);
    if (!options.reducedMotion) {
      const flying = name === FLY_CLIP;
      fx.wind(flying ? -Math.sin(turn.rotation.y) * FLY_WIND * height : 0, flying ? 0.12 * height : 0);
      fx.trail(show && within(spec.clips?.[name], time));
      fx.flies(show && within(spec.flies?.[name], time));
      if (time < effectsAt) effectsAt = -1; // the loop started over
      const power = show ? burstDue(spec.bursts?.[name], effectsAt, time) : 0;
      if (power > 0) fx.burst(power);
      effectsAt = time;
    }
    fx.update(dt, camera, canvas.height);
  };
  const tick = (now: number) => {
    if (disposed || maxFps <= 0) { raf = 0; return; }
    raf = requestAnimationFrame(tick);
    // Below the cap's interval: skip this display frame (the time still counts in the next one).
    if (maxFps < 60 && now - lastDraw < 1000 / maxFps - 2) return;
    lastDraw = now;
    // Clamped so a hidden window coming back does not jump, loose enough that slow frames stay near real time.
    const dt = Math.min(clock.getDelta(), 0.25);
    elapsed += dt;
    mixer.update(dt);
    if (sway) turn.rotation.y = Math.sin(elapsed * 0.25) * 0.18;
    else turn.rotation.y += (facing - turn.rotation.y) * Math.min(1, dt * 8); // eased turn towards the walking direction
    keepCentred(dt);
    const wantPan = held && currentClip?.startsWith('wand_') ? held.side * height * 0.12 : 0;
    const wantRoom = held && currentClip?.startsWith('sig_') ? 1.22 : 1;
    if (Math.abs(wantPan - pan) > 1e-4 || Math.abs(wantRoom - room) > 1e-4) { const k = Math.min(1, dt * 5); pan += (wantPan - pan) * k; room += (wantRoom - room) * k; aim(); }
    stepProp(dt);
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(tick);

  return {
    clips: names,
    signature: held?.spec.signature && byName.has(held.spec.signature) ? held.spec.signature : null,
    setMood(next: StageMood) { playLoop(CLIP_PREFS[next], next); },
    cue(c: AvatarCue) { playOnce(CLIP_PREFS[c], c); },
    playing: () => ({ state: label as AvatarState, clip: currentClip }),
    playLoop,
    playOnce,
    label: () => label,
    setFacing(yaw: number) { facing = yaw; },
    setMaxFps(fps: number) {
      const wasPaused = maxFps <= 0;
      maxFps = Math.max(0, Math.min(60, fps));
      if (wasPaused && maxFps > 0 && !disposed && !raf) { clock.getDelta(); raf = requestAnimationFrame(tick); }
    },
    opaqueAt(x: number, y: number) {
      const gl = renderer.getContext();
      const ratio = renderer.getPixelRatio();
      const px = new Uint8Array(4);
      const gx = Math.floor(x * ratio); const gy = Math.floor((canvas.clientHeight - 1 - y) * ratio);
      if (gx < 0 || gy < 0 || gx >= canvas.width || gy >= canvas.height) return false;
      gl.readPixels(gx, gy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px[3]! > 24;
    },
    tipAt() {
      if (!held || !held.item.shown()) return null;
      turn.updateMatrixWorld(true); camera.updateMatrixWorld();
      const p = held.item.tip.getWorldPosition(new THREE.Vector3()).project(camera);
      return { x: (p.x + 1) / 2, y: (1 - p.y) / 2 };
    },
    resize: frame,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(cueTimer);
      mixer.stopAllAction();
      held?.dispose();
      model.traverse((o: any) => {
        o.geometry?.dispose?.();
        const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of mats) { for (const k of TEXTURE_KEYS) m[k]?.dispose?.(); m.dispose?.(); }
      });
      renderer.dispose();
    },
  };
}
