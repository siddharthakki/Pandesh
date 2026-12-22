/**
 * A prop in the panda's paw (three.js): parented to the hand bone, with reflections of its own, moving parts, and a small pop when it
 * appears or is put away. The panda's own materials, bones and clips are never changed. Which files and numbers: host/avatarProps.ts.
 */
import * as THREE from 'three';
import { keyed, type PropSpec } from '../../avatar/propModel';

export const PROP_TEXTURES = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap'] as const;
const list = (m: any): any[] => (m ? (Array.isArray(m) ? m : [m]) : []);
/** GLTFLoader drops ":" from "mixamorig:RightHand". */
const plain = (s: unknown) => String(s).replace(/[:.\s[\]/]/g, '').toLowerCase();
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Light that adds: premultiplied, with less alpha than light, so it glows on the transparent desktop window as well as on a scene. */
export const GLOW_MATERIAL = {
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
};

/** A small studio (soft key, warm rim, cool fill) baked once per renderer, so gold looks like gold. Dispose the result with the renderer. */
export function studioReflections(renderer: any): any {
  const studio = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const made: any[] = [];
  const add = (geometry: any, color: number, strength: number, at: [number, number, number], facing = true) => {
    const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...at);
    if (facing) mesh.lookAt(0, 0, 0);
    studio.add(mesh); made.push(geometry, material);
  };
  add(new THREE.SphereGeometry(20, 24, 12), 0x26304e, 1, [0, 0, 0], false);
  add(new THREE.PlaneGeometry(9, 9), 0xfff4e4, 9, [-7, 8, 8]);
  add(new THREE.PlaneGeometry(5, 12), 0xbcd4ff, 4, [11, 2, 4]);
  add(new THREE.PlaneGeometry(10, 5), 0xffc988, 7, [6, 7, -9]);
  add(new THREE.PlaneGeometry(4, 10), 0x8fb6ff, 4, [-10, 1, -7]);
  add(new THREE.PlaneGeometry(16, 16), 0x3a2a22, 1, [0, -9, 0]);
  add(new THREE.PlaneGeometry(2, 9), 0xffffff, 8, [2.5, 3, 12]);
  const target = pmrem.fromScene(studio, 0.02);
  pmrem.dispose();
  made.forEach((m) => m.dispose());
  return target;
}

const BEAM_VERTEX = 'varying vec3 p,n,e; void main(){ p=position; n=normalize(normalMatrix*normal); vec4 m=modelViewMatrix*vec4(position,1.); e=normalize(-m.xyz); gl_Position=projectionMatrix*m; }';
const BEAM_FRAGMENT = `uniform float t,len; varying vec3 p,n,e;
float h(vec3 q){return fract(sin(dot(q,vec3(12.9,78.2,37.7)))*43758.5);}
float vn(vec3 q){vec3 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z);}
void main(){
  float v=clamp(p.y/len,0.,1.), rim=pow(abs(dot(normalize(n),normalize(e))),1.7);
  float L=pow(1.-v,1.35)*rim*(.75+.45*vn(p*34.+vec3(0.,-t*.6,t*.25)))+pow(1.-v,8.)*.35*rim; L*=1.05;
  gl_FragColor=vec4(mix(vec3(1.,.66,.22),vec3(1.,.95,.78),1.-v)*L,L*.45);
}`;

/** The torch's plain cone becomes soft light with drifting dust. */
function softBeam(scene: any): any {
  let beam: any = null;
  scene.traverse((o: any) => { if (o.isMesh && /^Beam/.test(o.name)) beam = o; });
  if (!beam) return null;
  beam.geometry.computeBoundingBox();
  list(beam.material).forEach((m) => m.dispose());
  beam.material = new THREE.ShaderMaterial({ ...GLOW_MATERIAL, uniforms: { t: { value: 0 }, len: { value: beam.geometry.boundingBox.max.y } }, vertexShader: BEAM_VERTEX, fragmentShader: BEAM_FRAGMENT });
  beam.renderOrder = 6;
  return beam;
}

/** The lantern hangs from its hook as a real pendulum: gravity, the hook's own acceleration, a little drag. */
function pendulum(hang: any, model: any): (dt: number) => void {
  const last = new THREE.Vector3(); const now = new THREE.Vector3();
  const speed = new THREE.Vector3(); const lastSpeed = new THREE.Vector3(); const pull = new THREE.Vector3();
  const q = new THREE.Quaternion(); const facing = new THREE.Quaternion(); const tilt = new THREE.Quaternion(); const euler = new THREE.Euler();
  let x = 0, y = 0, vx = 0, vy = 0, started = false;
  const GRAVITY = 62, PULL = 4.2, DRAG = 2.6, MAX = 0.8;
  return (dt) => {
    if (dt <= 0) return;
    hang.getWorldPosition(now);
    if (!started) { last.copy(now); started = true; }
    speed.copy(now).sub(last).divideScalar(Math.max(dt, 1e-3)); last.copy(now);
    model.getWorldQuaternion(facing);
    pull.copy(speed).sub(lastSpeed).divideScalar(Math.max(dt, 1e-3)).applyQuaternion(q.copy(facing).invert()).clampLength(0, 14);
    lastSpeed.copy(speed);
    const h = Math.min(dt, 1 / 20) / 2;
    for (let i = 0; i < 2; i += 1) {
      vx += (-GRAVITY * Math.sin(x) - pull.x * PULL - DRAG * vx) * h;
      vy += (-GRAVITY * Math.sin(y) + pull.z * PULL - DRAG * vy) * h;
      x = clamp(x + vx * h, -MAX, MAX); y = clamp(y + vy * h, -MAX, MAX);
    }
    hang.parent.getWorldQuaternion(q);
    hang.quaternion.copy(q.invert()).multiply(facing).multiply(tilt.setFromEuler(euler.set(-y, 0, -x)));
  };
}

export interface HeldProp {
  /** Where the trail and the light start. */
  readonly tip: any;
  shown(): boolean;
  show(on: boolean, seconds?: number): void;
  update(dt: number, clip: string | null, time: number): void;
  dispose(): void;
}

/** Puts `scene` (the prop's own GLB scene) into the hand the spec names. Throws when this panda has no such bone. */
export function attachProp(model: any, scene: any, spec: PropSpec, envMap: any): HeldProp {
  let bone: any = null;
  let oldWand: any = null;
  model.traverse((o: any) => {
    if (!bone && plain(o.name) === plain(spec.bone)) bone = o;
    if (o.isSkinnedMesh && /^WandMesh/.test(o.name)) oldWand = o;
  });
  if (!bone) throw new Error(`This panda has no ${spec.bone} bone for its prop`);
  // The first wand model carries a tiny wand of its own: the new one takes its place.
  if (oldWand && spec.id === '21') oldWand.visible = false; else oldWand = null;

  const holder = new THREE.Group(); holder.name = `Prop_${spec.id}`;
  holder.position.fromArray(spec.position); holder.quaternion.fromArray(spec.rotation); holder.scale.setScalar(spec.scale);
  const pop = new THREE.Group(); pop.add(scene); holder.add(pop); bone.add(holder);
  scene.traverse((o: any) => {
    if (!o.isMesh) return;
    o.frustumCulled = false;
    for (const m of list(o.material)) {
      if (envMap && m.isMeshStandardMaterial) { m.envMap = envMap; m.envMapIntensity = 1.15; }
      if (m.map) m.map.anisotropy = 4;
      if (m.transparent) { m.depthWrite = false; o.renderOrder = 5; }
    }
  });
  const beam = softBeam(scene);
  const find = (name: string) => scene.getObjectByName(name) ?? null;
  const tip = find('Tip') ?? scene;
  const hang = find('Hang');
  const swing = hang ? pendulum(hang, model) : null;
  const spins = (spec.spin ?? []).map((s) => ({ ...s, part: find(s.node) })).filter((s) => s.part);
  const moving = spec.motion ? { ...spec.motion, part: find(spec.motion.node) } : null;

  let amount = 1, target = 1, rate = 1 / 0.35;
  const scale = () => {
    const back = (x: number) => 1 + 2.9 * (x - 1) ** 3 + 1.9 * (x - 1) ** 2; // a little past full size, then settles
    const s = target ? (amount <= 0 ? 0 : amount >= 1 ? 1 : back(amount)) : amount * amount;
    pop.visible = s > 0.002; pop.scale.setScalar(Math.max(s, 0.001));
  };
  return {
    tip,
    shown: () => target === 1,
    show(on, seconds = 0.35) {
      target = on ? 1 : 0; rate = 1 / Math.max(seconds, 0.001);
      if (seconds <= 0) { amount = target; scale(); }
    },
    update(dt, clip, time) {
      if (beam) beam.material.uniforms.t.value += dt;
      if (amount !== target) { amount = target > amount ? Math.min(target, amount + dt * rate) : Math.max(target, amount - dt * rate); scale(); }
      for (const s of spins) {
        const k = s.boost && s.boost.clip === clip ? keyed(s.boost.keys, time) : 1;
        s.part[`rotate${s.axis.toUpperCase()}`](dt * s.radPerSecond * k);
      }
      if (moving?.part) moving.part.rotation[moving.axis] = clip === moving.clip ? THREE.MathUtils.degToRad(keyed(moving.keys, time)) : 0;
      swing?.(dt);
    },
    dispose() {
      holder.removeFromParent();
      if (oldWand) oldWand.visible = true;
      scene.traverse((o: any) => {
        if (!o.isMesh) return;
        o.geometry.dispose();
        for (const m of list(o.material)) { for (const k of PROP_TEXTURES) m[k]?.dispose?.(); m.dispose(); }
      });
    },
  };
}
