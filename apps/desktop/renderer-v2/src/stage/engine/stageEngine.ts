/**
 * Build 264 Stage: the 3D engine (three.js, MIT). A living orb (Pandesh's face) in front of the owner's "brain" as a
 * slowly turning galaxy. Nodes that Pandesh really read light up, light runs along their connections, the camera glides
 * towards them, running tasks orbit the orb. Driven only through StageEngineApi (see stageModel.ts).
 *
 * Built as its own script (renderer/v2/stage3d.js), loaded when the Stage opens, like the Studio's 3D engine.
 * No network, no model, no GPU memory beyond WebGL buffers for a few thousand points.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { layoutGraph, stageLayout, type StageEngineApi } from '../stageModel';
import type { StageGraph, StageMood } from '../stageTypes';

export interface StageEngineOptions { graph: StageGraph; reducedMotion?: boolean; /** Demo only: puts the three.js internals on window.__pandeshStage. */ debug?: boolean; /** Orb colours: core and accent. */ palette?: { core: string; accent: string } }

const MOOD = {
  idle: { swirl: 0.08, think: 0, glow: 0.55, ring: 0.15 },
  listening: { swirl: 0.18, think: 0, glow: 0.9, ring: 0.35 },
  thinking: { swirl: 0.9, think: 1, glow: 0.8, ring: 1.2 },
  speaking: { swirl: 0.3, think: 0, glow: 1.0, ring: 0.5 },
  working: { swirl: 0.45, think: 0.4, glow: 0.8, ring: 0.7 },
} as const;

const ORB_VERT = `
uniform float uTime; uniform float uLevel; uniform float uSwirl; uniform float uThink; uniform float uIgnite; uniform float uPix;
attribute float aSeed; varying float vEnergy; varying float vSeed; varying float vRim;
// Cheap smooth 3D noise (sum of rotated sines): enough for living plasma, no textures.
float n3(vec3 p){ return sin(p.x*2.7+uTime*1.1+sin(p.z*1.9))*sin(p.y*3.3-uTime*0.9+sin(p.x*2.1))*sin(p.z*2.5+uTime*1.3+sin(p.y*1.7)); }
void main(){
  vec3 dir = normalize(position);
  // Differential rotation: the equator flows faster than the poles, like a star's plasma.
  float lat = dir.y;
  float a = uTime * (0.25 + uSwirl * 1.6) * (1.0 - 0.55 * lat * lat) * (0.85 + aSeed * 0.3);
  vec3 p = position;
  p.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * p.xz;
  // Bands of energy rolling over the surface, swelling with the voice.
  float band = sin(lat * 9.0 - uTime * 2.2 + aSeed * 0.8) * 0.5 + 0.5;
  float e = n3(p * (1.4 + uThink * 1.2));
  float d = (0.04 + uLevel * 0.38 + uThink * 0.08) * e + band * (0.02 + uLevel * 0.12);
  p += normalize(p) * d;
  // A few sparks leave the surface and fall back.
  float spark = step(0.965, aSeed);
  p += normalize(p) * spark * (0.25 + 0.35 * fract(uTime * 0.35 + aSeed * 13.0)) * (0.4 + uLevel);
  p *= mix(0.15, 1.0, uIgnite);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vEnergy = clamp(0.2 + e * 0.6 + band * 0.3 + uLevel * 0.3, 0.0, 1.5);
  vSeed = aSeed;
  vRim = 1.0 - abs(dot(normalize((modelViewMatrix * vec4(normalize(p), 0.0)).xyz), vec3(0.0, 0.0, 1.0)));
  gl_PointSize = (0.8 + aSeed * 1.2 + vEnergy * 1.1 + spark * 1.5) * uPix * (15.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const ORB_FRAG = `
uniform vec3 uCore; uniform vec3 uAccent; uniform float uGlow; varying float vEnergy; varying float vSeed; varying float vRim;
void main(){
  float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.0, d);
  vec3 deep = vec3(0.30, 0.22, 0.95) * 0.45;                              // violet depth
  vec3 c = mix(deep, uCore, smoothstep(0.1, 0.7, vEnergy));
  c = mix(c, vec3(0.92, 0.97, 1.0), smoothstep(1.0, 1.5, vEnergy));        // white-hot crests
  c = mix(c, uAccent * 1.4, step(0.965, vSeed));                           // gold sparks
  float rim = 0.55 + vRim * 0.9;                                           // brighter at the limb: reads as a sphere
  gl_FragColor = vec4(c * rim * (0.38 + 0.42 * uGlow), a * (0.36 + 0.3 * uGlow));
}`;
const SHELL_VERT = `
uniform float uTime; uniform float uLevel; varying float vFres; varying float vWave;
void main(){
  vec3 n = normalize(normal);
  float w = sin(position.y * 6.0 + uTime * 3.0) * sin(position.x * 5.0 - uTime * 2.0);
  vec3 p = position * (1.0 + w * 0.02 * (1.0 + uLevel * 3.0) + uLevel * 0.06);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 vn = normalize(normalMatrix * n);
  vFres = pow(1.0 - abs(dot(vn, normalize(-mv.xyz))), 2.6);
  vWave = w;
  gl_Position = projectionMatrix * mv;
}`;
const SHELL_FRAG = `
uniform vec3 uCore; uniform float uGlow; uniform float uIgnite; varying float vFres; varying float vWave;
void main(){ gl_FragColor = vec4(uCore * (0.6 + vWave * 0.25), vFres * (0.22 + uGlow * 0.35) * uIgnite); }`;
const NODE_VERT = `
uniform float uIgnite; uniform float uPix;
attribute vec3 aColor; attribute float aSize; attribute float aLit; varying vec3 vColor; varying float vLit;
void main(){
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (1.0 + aLit * 2.2) * uPix * (64.0 / -mv.z) * mix(0.3, 1.0, uIgnite);
  gl_Position = projectionMatrix * mv; vColor = aColor; vLit = aLit;
}`;
const NODE_FRAG = `
uniform float uIgnite; varying vec3 vColor; varying float vLit;
void main(){
  float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
  float core = smoothstep(0.5, 0.0, d); float halo = smoothstep(0.5, 0.15, d);
  vec3 c = vColor * (1.35 + vLit * 2.0) + vec3(1.0) * vLit * core * 0.6;
  gl_FragColor = vec4(c, (core * 0.9 + halo * 0.2) * mix(0.25, 1.0, uIgnite) * (0.75 + vLit * 0.25));
}`;
const EDGE_VERT = `attribute float aLit; varying float vLit; void main(){ vLit = aLit; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const EDGE_FRAG = `uniform float uIgnite; uniform vec3 uLitColor; varying float vLit;
void main(){ vec3 base = vec3(0.35, 0.45, 0.55); gl_FragColor = vec4(mix(base, uLitColor, vLit), (0.07 + vLit * 0.8) * uIgnite); }`;

function color(hex: string): any { return new THREE.Color(hex); }

/** The orb's outer radius in its own units (HUD segments at 2.56 plus tick length). */
const ORB_OUTER = 2.72;

export function createStageEngine(canvas: HTMLCanvasElement, opts: StageEngineOptions): StageEngineApi {
  const reduce = Boolean(opts.reducedMotion);
  const palette = opts.palette ?? { core: '#5cc8ff', accent: '#ffb347' };
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x03050a, 1);
  // The bloom pass already writes display (sRGB) values; OutputPass must not encode them a second time, or black turns
  // slate blue (measured: #03050a came out as #1c2638). With this, the background reads back exactly 3,5,10.
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x03050a, 0.035);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 200);
  camera.position.set(0, 2.2, 15);
  scene.add(camera);

  // ---------- the brain (galaxy of the owner's data)
  const galaxy = new THREE.Group();
  galaxy.rotation.x = 0.42;
  galaxy.scale.setScalar(1.45);
  galaxy.position.x = -1.6;
  scene.add(galaxy);
  // Deep-space dust far behind the brain, for depth. Pure decoration: it never lights up.
  {
    const N = 1800; const p = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const r = 30 + Math.random() * 60; const th = Math.random() * Math.PI * 2; const ph = Math.acos(2 * Math.random() - 1);
      p.set([r * Math.sin(ph) * Math.cos(th), r * Math.cos(ph) * 0.6, r * Math.sin(ph) * Math.sin(th)], i * 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 0.12, color: color('#8fb8d8'), transparent: true, opacity: 0.55, depthWrite: false, fog: false })));
  }
  let nodeIndex = new Map<string, number>();
  let positions = new Float32Array(0);
  let lit = new Float32Array(0);
  let sizes = new Float32Array(0); let ids: string[] = [];
  let nodeGeo: any = null; let nodePoints: any = null;
  let edgeGeo: any = null; let edgeLines: any = null;
  let edgePairs: Array<[number, number]> = [];
  let edgeLit = new Float32Array(0);
  const nodeMat = new THREE.ShaderMaterial({
    vertexShader: NODE_VERT, fragmentShader: NODE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uIgnite: { value: 0 }, uPix: { value: renderer.getPixelRatio() } },
  });
  const edgeMat = new THREE.ShaderMaterial({
    vertexShader: EDGE_VERT, fragmentShader: EDGE_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uIgnite: { value: 0 }, uLitColor: { value: color(palette.core) } },
  });

  // Light pulses running along lit connections.
  const PULSES = 160;
  const pulseGeo = new THREE.BufferGeometry();
  const pulsePos = new Float32Array(PULSES * 3);
  pulseGeo.setAttribute('position', new THREE.BufferAttribute(pulsePos, 3));
  const pulseState: Array<{ edge: number; t: number; speed: number; alive: boolean }> = Array.from({ length: PULSES }, () => ({ edge: 0, t: 0, speed: 0, alive: false }));
  const pulsePoints = new THREE.Points(pulseGeo, new THREE.PointsMaterial({ size: 0.16, color: color('#e9fff8'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  galaxy.add(pulsePoints);

  function setGraph(g: StageGraph): void {
    const laid = layoutGraph(g);
    nodeIndex = new Map(laid.map((n, i) => [n.id, i]));
    positions = new Float32Array(laid.length * 3);
    const colors = new Float32Array(laid.length * 3);
    sizes = new Float32Array(laid.length); ids = laid.map((n) => n.id);
    lit = new Float32Array(laid.length);
    laid.forEach((n, i) => {
      positions.set([n.x, n.y, n.z], i * 3);
      const c = color(n.color); colors.set([c.r, c.g, c.b], i * 3);
      sizes[i] = n.size;
    });
    if (nodePoints) { galaxy.remove(nodePoints); nodeGeo.dispose(); }
    nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    nodeGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    nodeGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    nodeGeo.setAttribute('aLit', new THREE.BufferAttribute(lit, 1));
    nodePoints = new THREE.Points(nodeGeo, nodeMat);
    galaxy.add(nodePoints);

    edgePairs = g.edges.map((e) => [nodeIndex.get(e.from), nodeIndex.get(e.to)]).filter((p): p is [number, number] => p[0] !== undefined && p[1] !== undefined);
    const ep = new Float32Array(edgePairs.length * 6);
    edgeLit = new Float32Array(edgePairs.length * 2);
    edgePairs.forEach(([a, b], i) => { ep.set(positions.subarray(a * 3, a * 3 + 3), i * 6); ep.set(positions.subarray(b * 3, b * 3 + 3), i * 6 + 3); });
    if (edgeLines) { galaxy.remove(edgeLines); edgeGeo.dispose(); }
    edgeGeo = new THREE.BufferGeometry();
    edgeGeo.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    edgeGeo.setAttribute('aLit', new THREE.BufferAttribute(edgeLit, 1));
    edgeLines = new THREE.LineSegments(edgeGeo, edgeMat);
    galaxy.add(edgeLines);
  }
  setGraph(opts.graph);

  // ---------- the orb (Pandesh's face), fixed to the camera so it stays put while the brain turns
  const orb = new THREE.Group();
  camera.add(orb);
  const ORB_N = 7000;
  const orbGeo = new THREE.BufferGeometry();
  const op = new Float32Array(ORB_N * 3); const seeds = new Float32Array(ORB_N);
  for (let i = 0; i < ORB_N; i++) {
    // Fibonacci sphere with a thin shell, so the orb reads as a body, not a skin.
    const y = 1 - (i / (ORB_N - 1)) * 2; const r = Math.sqrt(1 - y * y); const th = i * 2.399963;
    const shell = 1.12 + Math.pow(Math.random(), 2) * 0.16;
    op.set([Math.cos(th) * r * shell, y * shell, Math.sin(th) * r * shell], i * 3);
    seeds[i] = Math.random();
  }
  orbGeo.setAttribute('position', new THREE.BufferAttribute(op, 3));
  orbGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  const orbMat = new THREE.ShaderMaterial({
    vertexShader: ORB_VERT, fragmentShader: ORB_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uPix: { value: renderer.getPixelRatio() }, uTime: { value: 0 }, uLevel: { value: 0 }, uSwirl: { value: 0.1 }, uThink: { value: 0 }, uGlow: { value: 0.5 }, uIgnite: { value: 0 }, uCore: { value: color(palette.core) }, uAccent: { value: color(palette.accent) } },
  });
  orb.add(new THREE.Points(orbGeo, orbMat));
  // Core glow: a soft sprite.
  const glowCanvas = document.createElement('canvas'); glowCanvas.width = glowCanvas.height = 128;
  const gx = glowCanvas.getContext('2d')!;
  const grad = gx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.25, 'rgba(255,255,255,0.45)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  gx.fillStyle = grad; gx.fillRect(0, 0, 128, 128);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(glowCanvas), color: color(palette.core), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  glow.scale.setScalar(1.6);
  orb.add(glow);
  // Rings: a full thin ring and an accent arc, turning against each other.
  const ringOf = (radius: number, arc: number, hex: string, opacity: number) => {
    const pts: any[] = [];
    for (let i = 0; i <= 96; i++) { const a = (i / 96) * arc; pts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0)); }
    return new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: color(hex), transparent: true, opacity, blending: THREE.AdditiveBlending }));
  };
  const ring1 = ringOf(1.75, Math.PI * 2, palette.core, 0.35);
  const ring2 = ringOf(1.95, Math.PI * 0.9, palette.accent, 0.8);
  orb.add(ring1, ring2);
  // Luminous shell: a fresnel rim that makes the particle cloud read as a solid sphere of light.
  const shellMat = new THREE.ShaderMaterial({
    vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uLevel: { value: 0 }, uGlow: { value: 0.5 }, uIgnite: { value: 0 }, uCore: { value: color(palette.core) } },
  });
  const shellGeo = new THREE.SphereGeometry(1.22, 64, 48);
  orb.add(new THREE.Mesh(shellGeo, shellMat));
  // White-hot heart.
  const heart = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow.material.map, color: color('#f2f8ff'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  heart.scale.setScalar(0.7);
  orb.add(heart);
  // Voice waveform: two rings that ripple with the loudness (the orb "speaks").
  const WAVE_N = 256;
  const waveRing = (hex: string, opacity: number) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(WAVE_N * 3), 3));
    return new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color: color(hex), transparent: true, opacity, blending: THREE.AdditiveBlending }));
  };
  const wave1 = waveRing(palette.core, 0.9); const wave2 = waveRing('#bffcff', 0.45);
  orb.add(wave1, wave2);
  // HUD: a ring of ticks (every sixth one longer) and three bright segments, turning slowly.
  const hudPts: number[] = [];
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2; const len = i % 10 === 0 ? 0.16 : 0.06; const r0 = 2.32;
    hudPts.push(Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * (r0 + len), Math.sin(a) * (r0 + len), 0);
  }
  const hudGeo = new THREE.BufferGeometry(); hudGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(hudPts), 3));
  const hud = new THREE.LineSegments(hudGeo, new THREE.LineBasicMaterial({ color: color(palette.core), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending }));
  orb.add(hud);
  const segs = new THREE.Group();
  for (let k = 0; k < 3; k++) { const s = ringOf(2.56, Math.PI * 0.22, k === 1 ? palette.accent : '#bffcff', 0.85); s.rotation.z = (k / 3) * Math.PI * 2; segs.add(s); }
  orb.add(segs);
  // Task satellites.
  const satGeo = new THREE.BufferGeometry();
  const satPos = new Float32Array(8 * 3);
  satGeo.setAttribute('position', new THREE.BufferAttribute(satPos, 3));
  const satellites = new THREE.Points(satGeo, new THREE.PointsMaterial({ size: 0.22, color: color(palette.accent), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  orb.add(satellites);
  // The orb always draws over the brain: a dark backdrop hides stars behind it (even ones closer to the camera when
  // the owner zooms in), then the orb itself, without depth testing.
  const shadeCanvas = document.createElement('canvas'); shadeCanvas.width = shadeCanvas.height = 128;
  { const g = shadeCanvas.getContext('2d')!; const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(1,2,6,0.96)'); gr.addColorStop(0.62, 'rgba(1,2,6,0.9)'); gr.addColorStop(1, 'rgba(1,2,6,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }
  const shade = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(shadeCanvas), transparent: true, depthWrite: false, depthTest: false }));
  shade.scale.setScalar(ORB_OUTER * 2.1);
  shade.renderOrder = 9;
  orb.add(shade);
  orb.traverse((o: any) => { if (o !== shade && o.material) { o.material.depthTest = false; o.renderOrder = 10; } });

  // ---------- glow (bloom)
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.22, 0.24);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  if (opts.debug) (window as any).__pandeshStage = { THREE, renderer, scene, camera, composer, bloom };

  // ---------- state
  let mood: StageMood = 'idle';
  let level = 0; let levelTarget = 0;
  let ignite = 0; let igniteTarget = 0;
  let taskCount = 0; let hands = false;
  const cur = { swirl: 0.08, think: 0, glow: 0.55, ring: 0.15 };
  const focus = new THREE.Vector3(); const focusTarget = new THREE.Vector3(); let focusStrength = 0;
  const lookAt = new THREE.Vector3();
  let width = 1; let height = 1;

  let orbLayout = stageLayout(1, 1);
  function resize(): void {
    const r = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width)); height = Math.max(1, Math.round(r.height));
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    bloom.setSize(width, height);
    camera.aspect = width / height; camera.updateProjectionMatrix();
    // The orb sits right of centre on wide screens, centred above the captions on narrow ones.
    // Layout in pixels, so the orb keeps its own zone at every window size (it never grows over cards or the bar):
    //  wide: a right-hand column; narrow: a band at the top. The brain shifts to the free side.
    const l = stageLayout(width, height);
    orbLayout = l;
    const depth = 9; const halfH = Math.tan((camera.fov * Math.PI) / 360) * depth;
    const upp = (2 * halfH) / height; // world units per CSS pixel at the orb's depth
    orb.position.set((l.x - width / 2) * upp, -(l.y - height / 2) * upp, -depth);
    orb.scale.setScalar((l.r * upp) / ORB_OUTER);
    galaxy.position.set(l.wide ? -1.6 : 0, l.wide ? 0 : -1.2, 0);
    galaxy.scale.setScalar(l.wide ? 1.45 : Math.max(0.8, Math.min(1.2, camera.aspect * 1.6)));
  }
  resize();

  function read(ids: string[]): void {
    const hit: number[] = [];
    for (const id of ids) { const i = nodeIndex.get(id); if (i !== undefined) { lit[i] = 1; hit.push(i); } }
    if (!hit.length) return;
    nodeGeo.attributes.aLit.needsUpdate = true;
    // Focus: the centroid of what was read (galaxy space; turned into world space each frame).
    const c = new THREE.Vector3();
    for (const i of hit) c.add(new THREE.Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    focusTarget.copy(c.divideScalar(hit.length)); focusStrength = 1;
    // Pulses along the connections of what was read.
    const set = new Set(hit);
    let spawned = 0;
    edgePairs.forEach(([a, b], ei) => {
      if (!(set.has(a) || set.has(b))) return;
      edgeLit[ei * 2] = Math.max(edgeLit[ei * 2], 1); edgeLit[ei * 2 + 1] = Math.max(edgeLit[ei * 2 + 1], 1);
      for (const p of pulseState) { if (spawned > 60) break; if (!p.alive) { Object.assign(p, { edge: ei, t: 0, speed: 0.6 + Math.random() * 0.9, alive: true }); spawned++; break; } }
    });
    edgeGeo.attributes.aLit.needsUpdate = true;
  }

  // ---------- exploring: zoom, orbit, picking, labels
  const MIN_ZOOM = 0.75; const MAX_ZOOM = 5; const HOLD_S = 8; const LABEL_MIN_PX = 9;
  const VIEW_DIR = new THREE.Vector3(0, 2.2, 15).normalize();
  let zoom = 1; let selected = -1; let hoverIdx = -1; let userHold = 0;
  const galaxyCentre = () => galaxy.position.clone();
  // A ring around the picked star (a sprite, so it always faces the camera).
  const ringCanvas = document.createElement('canvas'); ringCanvas.width = ringCanvas.height = 128;
  { const g = ringCanvas.getContext('2d')!; g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 5; g.setLineDash([22, 12]); g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke(); }
  const selRing = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(ringCanvas), color: color('#dff4ff'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  selRing.visible = false;
  galaxy.add(selRing);
  // R10: a soft solid ring on the star under the pointer — hover feedback before the click.
  const hoverCanvas = document.createElement('canvas'); hoverCanvas.width = hoverCanvas.height = 128;
  { const g = hoverCanvas.getContext('2d')!; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 4; g.beginPath(); g.arc(64, 64, 52, 0, Math.PI * 2); g.stroke(); }
  const hoverRing = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(hoverCanvas), color: color('#8ef0ff'), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.85 }));
  hoverRing.visible = false;
  galaxy.add(hoverRing);
  const pv = new THREE.Vector3(); const mv = new THREE.Vector3();
  /** Screen position and on-screen size (px, same formula as the node shader) of node i, or null when behind. */
  function screenOf(i: number): { x: number; y: number; px: number } | null {
    pv.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]).applyMatrix4(galaxy.matrixWorld);
    mv.copy(pv).applyMatrix4(camera.matrixWorldInverse);
    if (mv.z > -0.1) return null;
    pv.project(camera);
    return { x: (pv.x * 0.5 + 0.5) * width, y: (-pv.y * 0.5 + 0.5) * height, px: sizes[i] * (1 + lit[i] * 2.2) * (64 / -mv.z) };
  }

  const project = (v: any) => { const p = v.clone().project(camera); return p.z > 1 ? null : { x: (p.x * 0.5 + 0.5) * width, y: (-p.y * 0.5 + 0.5) * height }; };

  let last = performance.now(); let time = 0; let raf = 0; let alive = true;
  const tmp = new THREE.Vector3();
  function frame(now: number): void {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    time += dt * (reduce ? 0.25 : 1);
    const m = MOOD[mood];
    const k = 1 - Math.pow(0.02, dt);
    cur.swirl += (m.swirl - cur.swirl) * k; cur.think += (m.think - cur.think) * k; cur.glow += (m.glow - cur.glow) * k; cur.ring += (m.ring - cur.ring) * k;
    level += ((mood === 'speaking' || mood === 'listening' ? levelTarget : 0) - level) * (1 - Math.pow(0.0005, dt));
    ignite += (igniteTarget - ignite) * (1 - Math.pow(0.08, dt));

    orbMat.uniforms.uTime.value = time; orbMat.uniforms.uLevel.value = reduce ? level * 0.3 : level;
    orbMat.uniforms.uSwirl.value = cur.swirl; orbMat.uniforms.uThink.value = cur.think; orbMat.uniforms.uGlow.value = cur.glow * (0.4 + ignite * 0.6);
    orbMat.uniforms.uIgnite.value = 0.35 + ignite * 0.65;
    glow.scale.setScalar((1.6 + level * 1.0 + cur.glow * 0.5) * (0.5 + ignite * 0.5));
    (glow.material as any).opacity = 0.3 + cur.glow * 0.3 + level * 0.2;
    // All rings lie flat facing the viewer, so they are true circles on screen; they only turn.
    ring1.rotation.z += dt * cur.ring * 0.4; ring2.rotation.z -= dt * cur.ring * 0.9;
    shellMat.uniforms.uTime.value = time; shellMat.uniforms.uLevel.value = level; shellMat.uniforms.uGlow.value = cur.glow; shellMat.uniforms.uIgnite.value = 0.3 + ignite * 0.7;
    heart.scale.setScalar((0.45 + level * 0.7 + cur.think * 0.15 + Math.sin(time * 2.2) * 0.04) * (0.4 + ignite * 0.6));
    for (const [w, base, ph, amp] of [[wave1, 1.5, 0, 1], [wave2, 1.58, 1.7, 0.7]] as Array<[any, number, number, number]>) {
      const arr = w.geometry.attributes.position.array as Float32Array;
      for (let i = 0; i < WAVE_N; i++) {
        const a = (i / WAVE_N) * Math.PI * 2;
        // A perfect circle that breathes with the voice (the outer one swells further, like an echo).
        const r = base * (1 + level * 0.1 * (ph > 0 ? 1.8 : 1) + cur.think * 0.015 * Math.sin(time * 6 + ph)) * (0.5 + ignite * 0.5);
        arr[i * 3] = Math.cos(a) * r; arr[i * 3 + 1] = Math.sin(a) * r; arr[i * 3 + 2] = 0;
      }
      w.geometry.attributes.position.needsUpdate = true;
      (w.material as any).opacity = (0.25 + cur.glow * 0.4 + level * 0.5) * amp;
    }
    hud.rotation.z -= dt * (0.05 + cur.ring * 0.12);
    segs.rotation.z += dt * (0.15 + cur.ring * 0.6);
    (hud.material as any).opacity = 0.18 + cur.glow * 0.25;
    // Satellites: one per running task.
    for (let i = 0; i < 8; i++) {
      const on = i < taskCount; const a = time * 0.8 + (i / Math.max(1, taskCount)) * Math.PI * 2;
      satPos.set(on ? [Math.cos(a) * 2.5, Math.sin(a * 0.7) * 0.5, Math.sin(a) * 2.5] : [0, 0, -999], i * 3);
    }
    satGeo.attributes.position.needsUpdate = true;
    nodeMat.uniforms.uIgnite.value = 0.25 + ignite * 0.75; edgeMat.uniforms.uIgnite.value = 0.25 + ignite * 0.75;

    // The brain turns; lit stars cool down slowly.
    // Paused while the owner explores (drag, zoom, a picked star), so what they look at stays put.
    if (userHold <= 0 && selected < 0) galaxy.rotation.y += dt * (reduce ? 0.004 : 0.025) * (1 + cur.think * 1.5);
    let any = false;
    for (let i = 0; i < lit.length; i++) if (lit[i] > 0) { lit[i] = Math.max(0, lit[i] - dt * 0.08); any = true; }
    if (any) nodeGeo.attributes.aLit.needsUpdate = true;
    let anyE = false;
    for (let i = 0; i < edgeLit.length; i++) if (edgeLit[i] > 0) { edgeLit[i] = Math.max(0, edgeLit[i] - dt * 0.12); anyE = true; }
    if (anyE) edgeGeo.attributes.aLit.needsUpdate = true;
    // Pulses.
    pulseState.forEach((p, i) => {
      if (!p.alive) { pulsePos.set([0, -999, 0], i * 3); return; }
      p.t += dt * p.speed; if (p.t >= 1) { p.t = 0; if (Math.random() < 0.35) p.alive = false; }
      const [a, b] = edgePairs[p.edge] ?? [0, 0];
      for (let j = 0; j < 3; j++) pulsePos[i * 3 + j] = positions[a * 3 + j] + (positions[b * 3 + j] - positions[a * 3 + j]) * p.t;
    });
    pulseGeo.attributes.position.needsUpdate = true;

    // Camera: glides towards what was read (or the star the owner picked), and follows the owner's zoom.
    userHold = Math.max(0, userHold - dt);
    if (selected >= 0) { focusTarget.set(positions[selected * 3], positions[selected * 3 + 1], positions[selected * 3 + 2]); focusStrength = 1; }
    else focusStrength = Math.max(0, focusStrength - dt * 0.05);
    tmp.copy(focusTarget); galaxy.localToWorld(tmp);
    focus.lerp(focusStrength > 0.05 ? tmp : galaxyCentre(), 1 - Math.pow(0.3, dt));
    // How far the look point moves onto the focus: a little while Pandesh reads, fully once the owner zooms or picks.
    const close = Math.max(selected >= 0 ? 1 : 0, Math.min(1, (zoom - 1) / 1.2));
    const look = focus.clone().multiplyScalar(0.6 + 0.4 * close);
    const dist = (15.2 - (zoom <= 1.05 && selected < 0 ? Math.min(3, focusStrength * 3.2) : 0)) / zoom;
    const camTarget = look.clone().add(VIEW_DIR.clone().multiplyScalar(dist));
    camera.position.lerp(camTarget, 1 - Math.pow(0.12, dt));
    lookAt.lerp(look, 1 - Math.pow(0.12, dt));
    camera.lookAt(lookAt);
    // Selection ring follows its star.
    if (selected >= 0) { selRing.visible = true; selRing.position.set(positions[selected * 3], positions[selected * 3 + 1], positions[selected * 3 + 2]); selRing.material.rotation += dt * 0.8; selRing.scale.setScalar(0.55 + Math.sin(time * 3) * 0.04); }
    else selRing.visible = false;
    // R10: the hover ring follows the star under the pointer.
    if (hoverIdx >= 0) { hoverRing.visible = true; hoverRing.position.set(positions[hoverIdx * 3], positions[hoverIdx * 3 + 1], positions[hoverIdx * 3 + 2]); hoverRing.scale.setScalar(0.4); }
    else hoverRing.visible = false;
    bloom.strength = 0.5 + cur.glow * 0.25 + level * 0.15 + (hands ? 0.05 : 0);

    composer.render();
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    setGraph,
    setMood: (m) => { mood = m; },
    setLevel: (v) => { levelTarget = Math.max(0, Math.min(1, v)); },
    read,
    setTaskCount: (n) => { taskCount = Math.max(0, Math.min(8, n)); },
    setHands: (on) => { hands = on; },
    ignite: () => { igniteTarget = 1; },
    sleep: () => { igniteTarget = 0; },
    nodeScreen: (id) => {
      const i = nodeIndex.get(id); if (i === undefined) return null;
      const v = new THREE.Vector3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]); galaxy.localToWorld(v);
      return project(v);
    },
    orbScreen: () => ({ x: orbLayout.x, y: orbLayout.y, r: orbLayout.r, wide: orbLayout.wide }),
    resize,
    zoomBy: (f) => { zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * f)); userHold = HOLD_S; },
    getZoom: () => zoom,
    hold: () => { userHold = Math.max(userHold, 2.5); },
    orbit: (dx, dy) => {
      galaxy.rotation.y += dx * 0.006;
      galaxy.rotation.x = Math.max(0.05, Math.min(1.25, galaxy.rotation.x + dy * 0.004));
      userHold = HOLD_S;
    },
    resetView: () => { zoom = 1; selected = -1; userHold = 0; galaxy.rotation.x = 0.42; },
    select: (id) => { selected = id === null ? -1 : nodeIndex.get(id) ?? -1; if (selected >= 0 && zoom < 1.8) zoom = 1.8; userHold = HOLD_S; },
    hover: (id) => { hoverIdx = id === null ? -1 : nodeIndex.get(id) ?? -1; },
    pick: (x, y) => {
      let best = -1; let bestD = Infinity;
      for (let i = 0; i < ids.length; i++) {
        const s = screenOf(i); if (!s) continue;
        const d = Math.hypot(s.x - x, s.y - y); const reach = Math.max(9, s.px * 0.6);
        if (d < reach && d < bestD) { bestD = d; best = i; }
      }
      return best >= 0 ? ids[best] : null;
    },
    labelled: (limit) => {
      const out: Array<{ id: string; x: number; y: number; size: number }> = [];
      for (let i = 0; i < ids.length; i++) {
        const s = screenOf(i); if (!s || s.px < LABEL_MIN_PX) continue;
        if (s.x < 0 || s.y < 0 || s.x > width || s.y > height) continue;
        out.push({ id: ids[i], x: s.x, y: s.y, size: s.px });
      }
      return out.sort((a, b) => b.size - a.size).slice(0, limit);
    },
    dispose: () => {
      alive = false; cancelAnimationFrame(raf);
      nodeGeo?.dispose(); edgeGeo?.dispose(); orbGeo.dispose(); pulseGeo.dispose(); satGeo.dispose();
      nodeMat.dispose(); edgeMat.dispose(); orbMat.dispose(); shellMat.dispose(); shellGeo.dispose(); hudGeo.dispose(); wave1.geometry.dispose(); wave2.geometry.dispose(); composer.dispose?.(); renderer.dispose();
    },
  };
}
