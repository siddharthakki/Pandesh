// A real rigged person (Quaternius Universal Base Characters, CC0) animated with the Universal Animation
// Library (CC0). Same props as Person: pose.current = { mode, moving, run } is updated by the parent.
// The free base bodies ship without clothes, so clothes are painted per vertex from the bone each vertex
// follows: spine/arms = shirt (the agent's colour), pelvis/legs = trousers, feet = shoes, head/hands = skin.
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const KIT = './kit/people/';
const BODY = { m: `${KIT}Superhero_Male_FullBody.gltf`, f: `${KIT}Superhero_Female_FullBody.gltf` };
const HAIR = (n) => `${KIT}${n}.gltf`;
const ANIMS = `${KIT}animations.glb`;

const FEMALE_STYLES = new Set(['long', 'bun', 'ponytail']);
const HAIR_FOR = { short: 'Hair_SimpleParted', side: 'Hair_SimpleParted', long: 'Hair_Long', ponytail: 'Hair_Long', bun: 'Hair_Buns', curly: 'Hair_Buzzed', buzz: 'Hair_Buzzed' };

// pose mode → clip, and how fast it plays
const CLIP = {
  walk: ['Walk_Loop', 1.15], run: ['Jog_Fwd_Loop', 1], idle: ['Idle_Loop', 1], thinking: ['Idle_Loop', 0.8],
  working: ['Sitting_Talking_Loop', 1], sit: ['Sitting_Idle_Loop', 1], down: ['Sitting_Idle_Loop', 0.7],
  talking: ['Idle_Talking_Loop', 1], wave: ['Interact', 1.2], panic: ['Hit_Head', 1.4],
};
const SEATED = new Set(['working', 'sit', 'down']);

const SKIN = 0, SHIRT = 1, PANTS = 2, SHOES = 3;
function regionOf(bone) {
  const n = bone.toLowerCase();
  if (/head|neck|hand|thumb|index|middle|ring|pinky/.test(n)) return SKIN;
  if (/foot|ball|toe/.test(n)) return SHOES;
  if (/pelvis|thigh|calf|root/.test(n)) return PANTS;
  return SHIRT;
}

// Adds a per-vertex "cloth" colour + mask to the body mesh and a material that shows the skin texture
// where the mask is 0 and the flat cloth colour where it is 1.
function dress(mesh, colors) {
  const g = mesh.geometry = mesh.geometry.clone();
  const idx = g.attributes.skinIndex, w = g.attributes.skinWeight;
  const bones = mesh.skeleton.bones;
  const cloth = new Float32Array(idx.count * 4);
  const c = new THREE.Color();
  for (let i = 0; i < idx.count; i++) {
    let best = 0, bw = -1;
    for (let k = 0; k < 4; k++) { const wk = w.getComponent(i, k); if (wk > bw) { bw = wk; best = idx.getComponent(i, k); } }
    const r = regionOf(bones[best]?.name ?? '');
    if (r === SKIN) continue;
    c.set(colors[r]);
    cloth.set([c.r, c.g, c.b, 1], i * 4);
  }
  g.setAttribute('cloth', new THREE.BufferAttribute(cloth, 4));
  const m = mesh.material = mesh.material.clone();
  m.metalnessMap = null; m.roughnessMap = null; m.metalness = 0; m.roughness = 0.75;
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 cloth;\nvarying vec4 vCloth;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCloth = cloth;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vCloth;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vCloth.rgb, vCloth.a);');
  };
  m.customProgramCacheKey = () => 'dressed';
}

function tint(obj, color) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.material = o.material.clone();
    o.material.color = new THREE.Color(color).multiplyScalar(1.6);
    o.castShadow = true;
  });
}

export default function Human({ color, look, pose, tie = false, boss = false }) {
  const female = FEMALE_STYLES.has(look.style);
  const body = useGLTF(female ? BODY.f : BODY.m, false, false);
  const hairName = HAIR_FOR[look.style] === 'Hair_Buzzed' && female ? 'Hair_BuzzedFemale' : (HAIR_FOR[look.style] ?? 'Hair_SimpleParted');
  const hair = useGLTF(HAIR(hairName), false, false);
  const beard = useGLTF(HAIR('Hair_Beard'), false, false);
  const anims = useGLTF(ANIMS, false, false);

  const suit = boss || tie;
  const shirt = boss ? '#1e2533' : tie ? '#2d3446' : color;
  const pants = boss ? '#1e2533' : look.pants ?? '#2f3542';
  const shoes = boss ? '#111111' : look.shoes ?? '#f2f2f2';

  const model = useMemo(() => {
    const root = cloneSkinned(body.scene);
    root.updateMatrixWorld(true);
    let head = null;
    root.traverse((o) => {
      if (o.isBone && o.name === 'Head') head = o;
      if (o.isSkinnedMesh && /superhero/i.test(o.name + (o.material?.name ?? ''))) dress(o, { [SHIRT]: shirt, [PANTS]: pants, [SHOES]: shoes });
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; }
    });
    // hair is modelled in place for a character standing at the origin: keep that world position on the Head bone
    if (head) {
      const h = hair.scene.clone(true); tint(h, look.hair); head.attach(h);
      if (look.beard) { const b = beard.scene.clone(true); tint(b, look.hair); head.attach(b); }
    }
    return root;
  }, [body, hair, beard, shirt, pants, shoes, look.hair, look.beard]);

  const mixer = useMemo(() => new THREE.AnimationMixer(model), [model]);
  const actions = useMemo(() => {
    const out = {};
    for (const [mode, [name, speed]] of Object.entries(CLIP)) {
      const clip = anims.animations.find((a) => a.name === name);
      if (!clip) continue;
      const act = mixer.clipAction(clip);
      act.timeScale = speed;
      out[mode] = act;
    }
    return out;
  }, [anims, mixer]);
  useEffect(() => () => mixer.stopAllAction(), [mixer]);

  const current = useRef(null);
  const group = useRef();
  // a small random phase so a room full of people doesn't move in lockstep
  const phase = useMemo(() => Math.random() * 3, []);

  useFrame((_, dt) => {
    const { mode = 'idle', moving = false, run = false } = pose.current || {};
    const key = moving ? (run ? 'run' : 'walk') : (actions[mode] ? mode : 'idle');
    if (current.current !== key) {
      const next = actions[key];
      const prev = current.current && actions[current.current];
      if (next) {
        next.reset().setEffectiveWeight(1).play();
        if (!current.current) next.time = phase;
        if (prev) prev.crossFadeTo(next, 0.25, false);
      }
      current.current = key;
    }
    mixer.update(Math.min(dt, 0.1));
    // the sitting clips assume a seat a bit higher than our chairs and face slightly back
    if (group.current) group.current.position.z = SEATED.has(key) ? -0.12 : 0;
  });

  return (
    <group ref={group}>
      <primitive object={model} />
      {suit && (
        <mesh position={[0, 1.36, 0.13]} rotation-x={-0.1}>
          <boxGeometry args={[0.06, 0.26, 0.02]} />
          <meshStandardMaterial color={boss ? '#c8121e' : color} roughness={0.5} />
        </mesh>
      )}
    </group>
  );
}

for (const u of [BODY.m, BODY.f, ANIMS, HAIR('Hair_Beard'), HAIR('Hair_SimpleParted'), HAIR('Hair_Long')]) useGLTF.preload(u, false, false);
