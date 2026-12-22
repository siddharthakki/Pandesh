/**
 * The light a prop gives off (three.js): the lit star with its rays, the trail its tip draws, sparks and stars, the flash of a hit, and
 * butterflies or fireflies. All of it is geometry in the scene (no fetch, no post-processing), and it fades out before the canvas border,
 * so it never ends in a hard line in the desktop panda's small window. When nothing shines, an update costs next to nothing.
 */
import * as THREE from 'three';
import type { PropFx, TrailKind } from '../../avatar/propModel';
import { GLOW_MATERIAL } from './pandaProps';

const EDGE = 'float edge(vec4 q){ vec2 e=abs(q.xy/q.w); return smoothstep(1.,.78,e.x)*smoothstep(1.,.86,e.y); }\n';
const SHAPES = `
float star5(vec2 p,float r,float rf){const vec2 k1=vec2(.809016994,-.587785252);const vec2 k2=vec2(-k1.x,k1.y);p.x=abs(p.x);p-=2.*max(dot(k1,p),0.)*k1;p-=2.*max(dot(k2,p),0.)*k2;p.x=abs(p.x);p.y-=r;vec2 ba=rf*vec2(-k1.y,k1.x)-vec2(0.,1.);float h=clamp(dot(p,ba)/dot(ba,ba),0.,r);return length(p-ba*h)*sign(p.y*ba.x-p.x*ba.y);}
float glint(vec2 p){return clamp(.012/(abs(p.x*p.y)*6.+.012),0.,1.)*smoothstep(1.,.1,length(p));}
`;
/** A square that always faces the viewer, sized by the mesh's scale. `near` moves it a little towards the viewer, in front of the prop. */
const BILLBOARD = (near: number) => `${EDGE}varying vec2 u; varying float ed; void main(){ u=uv*2.-1.; vec4 m=modelViewMatrix*vec4(0.,0.,0.,1.); m.xy+=position.xy*length(modelMatrix[0].xyz); gl_Position=projectionMatrix*m; ed=edge(gl_Position); m.z+=${near.toFixed(2)}; vec4 n=projectionMatrix*m; gl_Position.z=n.z/n.w*gl_Position.w; }`;

const RIBBON_VERTEX = `${EDGE}attribute vec3 d; varying vec3 v; varying float ed; void main(){ v=d; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); ed=edge(gl_Position); }`;
/** v = life, across, along. paint: the brush's opaque rainbow stroke; otherwise a bright core with wisps of light. */
const RIBBON_FRAGMENT = `uniform vec3 c[6]; uniform float n,t,paint,dim; varying vec3 v; varying float ed;
float h(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
vec3 ramp(float x){x=clamp(x,0.,.999)*(n-1.);int i=int(x);vec3 a=c[0],b=c[1];for(int k=0;k<5;k++){if(k==i){a=c[k];b=c[k+1];}}return mix(a,b,smoothstep(0.,1.,fract(x)));}
void main(){
  float life=v.x, y=abs(v.y-.5)*2., s=v.z*26.;
  float wisp=vn(vec2(s*1.6-t*2.,v.y*5.))*.6+vn(vec2(s*5.,v.y*13.+t))*.4;
  if(paint>.5){
    float e=smoothstep(1.,.84,y+(vn(vec2(s*3.,v.y>.5?3.:9.))-.5)*.34), dis=smoothstep(0.,.28,life-wisp*.18);
    vec3 col=ramp(v.y+(vn(vec2(s*.9,v.y*3.))-.5)*.12);
    float gl=pow(vn(vec2(s*1.2,v.y*22.)),3.)*.75+smoothstep(.12,.0,abs(v.y-.7-.05*sin(s)))*.22, a=e*dis;
    gl_FragColor=vec4((col*(.86+.2*wisp)+gl)*a,a*.94);
  } else {
    float core=exp(-y*y*26.)*life, body=exp(-y*y*4.5)*(1.-smoothstep(.8,1.,y))*smoothstep(0.,.5,life)*mix(.35,1.,wisp);
    vec3 col=ramp(1.-life*.95), L=col*body*.85+mix(col,vec3(1.,.985,.93),.8)*core*1.15;
    gl_FragColor=vec4(L,clamp(body*.42+core*.7,0.,1.));
  }
  gl_FragColor*=ed*dim;
}`;
/** a = life, seed, size, kind (0 dust, 1 star, 2 glint). */
const POINT_VERTEX = `${EDGE}attribute vec4 a; attribute vec3 col; varying vec4 v; varying vec3 c; varying float ed; uniform float px; void main(){ v=a; c=col; vec4 m=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*m; ed=edge(gl_Position); float grow=smoothstep(0.,.12,1.-a.x)*mix(.35,1.,smoothstep(0.,.5,a.x)); gl_PointSize=a.x>0.?max(1.5,px*a.z*grow/-m.z):0.; }`;
const POINT_FRAGMENT = `${SHAPES}uniform float t; varying vec4 v; varying vec3 c; varying float ed; void main(){
  vec2 p=(gl_PointCoord-.5)*2.; float r=length(p), s=v.y*6.283+t*(v.y-.5)*3.; mat2 R=mat2(cos(s),-sin(s),sin(s),cos(s)); float fade=smoothstep(0.,.35,v.x)*ed, L=0., W=0.;
  if(v.w<.5){ L=exp(-r*r*7.)*(.55+.45*sin(t*14.+v.y*50.)); W=exp(-r*r*30.); }
  else if(v.w<1.5){ float d=star5(R*p,.56,.46); L=smoothstep(.05,-.05,d)+exp(-max(d,0.)*7.)*.38*smoothstep(1.,.6,r); W=smoothstep(.0,-.26,d)*.85; }
  else { L=glint(p)*1.1; W=exp(-r*r*40.); }
  if(L*fade<.01) discard;
  gl_FragColor=vec4(mix(c,vec3(1.,.98,.9),clamp(W,0.,1.))*L*fade,clamp(L*fade*.62,0.,1.));
}`;
/** A hit: a ring that opens, five rays and a glint. k = 0..1 through the flash. */
const FLASH_FRAGMENT = `${SHAPES}uniform float k; uniform vec3 c; varying vec2 u; varying float ed; void main(){
  float r=length(u), e=1.-k, ring=exp(-pow((r-(.15+.75*(1.-e*e*e)))*16.,2.))*e*.7, rays=pow(abs(cos(atan(u.y,u.x)*2.5+1.57)),18.)*exp(-r*3.4)*e*1.2;
  float L=(exp(-r*r*30.)*e*e*.75+ring+rays*.8+glint(u*1.3)*e*e*.8)*smoothstep(1.,.75,r)*ed; if(L<.01) discard;
  gl_FragColor=vec4(mix(c,vec3(1.,.98,.92),clamp(L*.7,0.,1.))*L,clamp(L*.5,0.,1.));
}`;
/** The lit star: a soft halo, five long rays, finer ones between them that turn slowly. k = brightness. */
const HALO_FRAGMENT = `uniform float k,t; uniform vec3 c; varying vec2 u; varying float ed; void main(){
  float r=length(u), a=atan(u.y,u.x)+t*.12, five=pow(abs(cos(a*2.5)),26.)*exp(-r*3.1), fine=pow(abs(cos(a*6.5-t*.31)),40.)*exp(-r*4.6)*(.6+.4*sin(t*1.7+a*3.));
  float soft=exp(-r*r*13.)*.42+exp(-r*4.2)*.26, L=(soft+five*.62+fine*.42)*k*smoothstep(1.,.55,r)*ed; if(L<.006) discard;
  gl_FragColor=vec4(mix(c,vec3(1.,.97,.86),clamp(exp(-r*r*30.)*.8+five*.35,0.,1.))*L,L*.34);
}`;
const WING_VERTEX = 'varying vec2 p; void main(){ p=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }';
const WING_FRAGMENT = `varying vec2 p; uniform float f; void main(){ float a=atan(p.y,p.x), r=length(p), vein=smoothstep(.09,.0,abs(fract(a*3.2)-.5)*r), edge=smoothstep(.62,1.05,r); vec3 c=mix(vec3(1.,.86,.42),vec3(1.,.55,.10),edge)+vein*.35; float A=.78*f; gl_FragColor=vec4(c*A*1.1,A*.7); }`;

interface Trail { colors: string[]; width: number; seconds: number; dust: number; stars: number; paint?: boolean }
const TRAILS: Record<TrailKind, Trail> = {
  star: { colors: ['#fff3c4', '#ffc94a', '#ff8a1e'], width: 0.05, seconds: 0.75, dust: 1, stars: 1 },
  rainbow: { colors: ['#ff4fa0', '#ff8a2a', '#ffe03a', '#3fe08a', '#38a4ff', '#a052ff'], width: 0.085, seconds: 1.7, dust: 0.35, stars: 0.2, paint: true },
  ink: { colors: ['#d8ffe6', '#3fe39a', '#0f9a5a'], width: 0.02, seconds: 1.5, dust: 0.35, stars: 0.12 },
  light: { colors: ['#e8ffff', '#4ff0ee', '#1690c8'], width: 0.03, seconds: 0.45, dust: 0.5, stars: 0 },
};

const DUST = 0, STAR = 1, GLINT = 2;
/** Points along the drawn ribbon, steps between two remembered tip positions, and the most sparks alive at once. */
const RIBBON = 160, STEPS = 5, SPARKS = 260, MEMORY = 90;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const rand = Math.random;

export interface PropEffects {
  readonly object: any;
  /** The tip draws its trail, or stops drawing (what is drawn fades). */
  trail(on: boolean): void;
  /** Butterflies or fireflies come out. */
  flies(on: boolean): void;
  burst(power: number): void;
  /** How brightly the star shines now (0 = out). */
  shine(level: number): void;
  /** He travels: what he leaves behind drifts this way (units per second). */
  wind(x: number, y: number): void;
  update(dt: number, camera: any, canvasPixels: number): void;
  dispose(): void;
}

export function createPropEffects(tip: any, fx: PropFx): PropEffects {
  const kind = TRAILS[fx.trail ?? 'star'] ?? TRAILS.star;
  const object = new THREE.Group(); object.name = 'PropEffects';
  const colors = kind.colors.map((c) => new THREE.Color(c));
  while (colors.length < 6) colors.push(colors[colors.length - 1].clone());
  const material = (uniforms: Record<string, { value: unknown }>, vertexShader: string, fragmentShader: string, extra: object = {}) => new THREE.ShaderMaterial({ ...GLOW_MATERIAL, ...extra, uniforms, vertexShader, fragmentShader });
  const put = (o: any, order: number) => { o.frustumCulled = false; o.renderOrder = order; object.add(o); return o; };

  // The ribbon behind the tip: two vertices per point.
  const ribbonPos = new Float32Array(RIBBON * 6); const ribbonData = new Float32Array(RIBBON * 6);
  const index: number[] = [];
  for (let i = 0; i < RIBBON - 1; i += 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  for (let i = 0; i < RIBBON; i += 1) ribbonData[i * 6 + 4] = 1;
  const ribbonGeometry = new THREE.BufferGeometry();
  ribbonGeometry.setAttribute('position', new THREE.BufferAttribute(ribbonPos, 3));
  ribbonGeometry.setAttribute('d', new THREE.BufferAttribute(ribbonData, 3));
  ribbonGeometry.setIndex(index);
  const ribbon = put(new THREE.Mesh(ribbonGeometry, material({ c: { value: colors }, n: { value: kind.colors.length }, t: { value: 0 }, paint: { value: kind.paint ? 1 : 0 }, dim: { value: 1 } }, RIBBON_VERTEX, RIBBON_FRAGMENT)), 8);

  const sparkPos = new Float32Array(SPARKS * 3); const sparkData = new Float32Array(SPARKS * 4); const sparkColor = new Float32Array(SPARKS * 3);
  const sparkGeometry = new THREE.BufferGeometry();
  sparkGeometry.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeometry.setAttribute('a', new THREE.BufferAttribute(sparkData, 4));
  sparkGeometry.setAttribute('col', new THREE.BufferAttribute(sparkColor, 3));
  const points = put(new THREE.Points(sparkGeometry, material({ px: { value: 300 }, t: { value: 0 } }, POINT_VERTEX, POINT_FRAGMENT)), 9);
  const sparks = Array.from({ length: SPARKS }, () => ({ life: 0, decay: 1, gravity: 0, speed: new THREE.Vector3() }));
  let nextSpark = 0;

  const flash = put(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material({ k: { value: 0 }, c: { value: colors[1] } }, BILLBOARD(0), FLASH_FRAGMENT, { depthTest: false })), 10);
  flash.visible = false;
  let flashAt = 1;
  const halo = fx.glow ? put(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material({ k: { value: 0 }, t: { value: 0 }, c: { value: colors[1] } }, BILLBOARD(0.12), HALO_FRAGMENT)), 7) : null;
  if (halo) halo.visible = false;
  let lit = 0, wantLit = 0;

  // Butterflies: two flapping wings each.
  const butterflies: any[] = [];
  if (fx.extra === 'butterflies') {
    const wing = new THREE.Shape();
    wing.moveTo(0, -0.05); wing.bezierCurveTo(0.25, 0.55, 0.95, 0.95, 1, 0.55); wing.bezierCurveTo(1, 0.2, 0.6, 0.05, 0.38, 0);
    wing.bezierCurveTo(0.75, -0.12, 0.72, -0.72, 0.42, -0.62); wing.bezierCurveTo(0.2, -0.55, 0.06, -0.3, 0, -0.12);
    const geometry = new THREE.ShapeGeometry(wing, 10);
    for (let i = 0; i < 6; i += 1) {
      const m = material({ f: { value: 1 } }, WING_VERTEX, WING_FRAGMENT);
      const left = new THREE.Mesh(geometry, m); const right = new THREE.Mesh(geometry, m); right.scale.x = -1;
      const group = new THREE.Group(); group.add(left, right); group.visible = false;
      left.renderOrder = right.renderOrder = 9;
      left.frustumCulled = right.frustumCulled = false;
      object.add(group);
      butterflies.push({ group, left, right, material: m, life: 0, seed: rand() * 9, speed: new THREE.Vector3(), from: new THREE.Vector3() });
    }
  }

  const memory: Array<{ p: any; age: number; along: number }> = [];
  const curve = Array.from({ length: RIBBON }, () => ({ p: new THREE.Vector3(), life: 0, along: 0 }));
  const wind = new THREE.Vector3();
  let drawing = false, fliesOut = false, nextFly = 0, along = 0, owed = 0, time = 0, dim = 1, quiet = false;
  const now = new THREE.Vector3(); const last = new THREE.Vector3(); const speed = new THREE.Vector3();
  const spot = new THREE.Vector3(); const dir = new THREE.Vector3(); const side = new THREE.Vector3(); const eye = new THREE.Vector3();

  const spark = (at: any, what: number, size: number, seconds: number, spread: number, inherit = 0.12, gravity = 0.1) => {
    const i = nextSpark; nextSpark = (nextSpark + 1) % SPARKS;
    const s = sparks[i]!;
    s.life = 1; s.decay = 1 / seconds; s.gravity = gravity;
    s.speed.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(spread * (0.3 + rand())).addScaledVector(speed, inherit * rand());
    const j = kind.width * 0.7;
    sparkPos[i * 3] = at.x + (rand() - 0.5) * j; sparkPos[i * 3 + 1] = at.y + (rand() - 0.5) * j; sparkPos[i * 3 + 2] = at.z + (rand() - 0.5) * j;
    sparkData[i * 4 + 1] = rand(); sparkData[i * 4 + 2] = size; sparkData[i * 4 + 3] = what;
    const c = colors[Math.floor(rand() * kind.colors.length)];
    sparkColor[i * 3] = c.r; sparkColor[i * 3 + 1] = c.g; sparkColor[i * 3 + 2] = c.b;
  };
  /** Catmull-Rom between b and c. */
  const between = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  const busy = () => drawing || fliesOut || memory.length > 0 || flashAt < 1 || sparks.some((s) => s.life > 0) || butterflies.some((b) => b.group.visible);

  const stepTrail = (dt: number) => {
    const windy = wind.lengthSq() > 0;
    dim += ((windy ? 0.45 : 1) - dim) * Math.min(1, dt * 5);
    for (const m of memory) {
      m.age += dt;
      m.p.addScaledVector(wind, dt);
      if (windy) m.p.y += Math.sin(time * 3.2 + m.age * 5) * dt * 0.16; // it flutters behind him
    }
    while (memory.length > 2 && memory[memory.length - 2]!.age > kind.seconds) memory.pop();
    if (memory.length && memory[0]!.age > kind.seconds) memory.length = 0;
    if (!drawing) return;
    const moved = now.distanceTo(last);
    along += moved;
    if (!memory.length || moved > 0.0015 || windy) memory.unshift({ p: now.clone(), age: 0, along });
    else { memory[0]!.p.copy(now); memory[0]!.age = 0; }
    if (memory.length > MEMORY) memory.pop();
    // Sparks by distance, so a fast swoosh is as dense as a slow one (at most a canvas full of them after a long frame).
    owed = Math.min(owed + moved + wind.length() * dt * 0.4, 0.8);
    for (; owed > 0.011; owed -= 0.011) {
      spot.copy(now).lerp(last, rand());
      if (rand() < 0.8 * kind.dust) spark(spot, DUST, 0.01 + rand() * 0.016, 0.5 + rand() * 0.9, 0.05);
      if (rand() < 0.16 * kind.dust) spark(spot, GLINT, 0.035 + rand() * 0.03, 0.3 + rand() * 0.4, 0.03);
      if (rand() < 0.17 * kind.stars) spark(spot, STAR, 0.032 + rand() * 0.034, 0.7 + rand() * 0.7, 0.07);
    }
  };
  const drawRibbon = () => {
    let n = 0;
    const count = memory.length;
    for (let i = 0; i < count - 1 && n < RIBBON; i += 1) {
      const a = memory[Math.max(0, i - 1)]!, b = memory[i]!, c = memory[i + 1]!, d = memory[Math.min(count - 1, i + 2)]!;
      const steps = i === count - 2 ? STEPS + 1 : STEPS;
      for (let j = 0; j < steps && n < RIBBON; j += 1) {
        const t = j / STEPS; const o = curve[n++]!;
        o.p.set(between(a.p.x, b.p.x, c.p.x, d.p.x, t), between(a.p.y, b.p.y, c.p.y, d.p.y, t), between(a.p.z, b.p.z, c.p.z, d.p.z, t));
        o.life = clamp01(1 - (b.age + (c.age - b.age) * t) / kind.seconds);
        o.along = b.along + (c.along - b.along) * t;
      }
    }
    ribbon.visible = n > 1;
    if (n <= 1) return;
    for (let i = 0; i < RIBBON; i += 1) {
      const j = i * 6; const c = curve[Math.min(i, n - 1)]!;
      let w = 0;
      if (i < n) {
        dir.copy(curve[Math.max(0, i - 1)]!.p).sub(curve[Math.min(n - 1, i + 1)]!.p);
        side.copy(eye).sub(c.p).cross(dir);
        if (side.lengthSq() < 1e-14) side.set(0, 1, 0);
        const head = 0.25 + 0.75 * smooth((curve[0]!.along - c.along) / 0.05);
        w = kind.width * head * (kind.paint ? 0.35 + 0.65 * smooth(c.life * 2.2) : 0.12 + 0.88 * c.life ** 1.3);
        side.normalize().multiplyScalar(w);
      } else side.set(0, 0, 0);
      for (let k = 0; k < 2; k += 1) {
        const s = k ? -1 : 1; const o = j + k * 3;
        ribbonPos[o] = c.p.x + side.x * s; ribbonPos[o + 1] = c.p.y + side.y * s; ribbonPos[o + 2] = c.p.z + side.z * s;
        ribbonData[o] = i < n ? c.life : 0; ribbonData[o + 2] = c.along;
      }
    }
    ribbonGeometry.attributes.position.needsUpdate = true; ribbonGeometry.attributes.d.needsUpdate = true;
  };
  const stepSparks = (dt: number) => {
    const drag = Math.exp(-dt * 1.8);
    for (let i = 0; i < SPARKS; i += 1) {
      const s = sparks[i]!;
      if (s.life > 0) {
        s.life = Math.max(0, s.life - dt * s.decay);
        s.speed.multiplyScalar(drag); s.speed.y -= dt * s.gravity;
        sparkPos[i * 3]! += (s.speed.x + wind.x) * dt; sparkPos[i * 3 + 1]! += (s.speed.y + wind.y) * dt; sparkPos[i * 3 + 2]! += s.speed.z * dt;
      }
      sparkData[i * 4] = s.life;
    }
    for (const k of ['position', 'a', 'col']) sparkGeometry.attributes[k].needsUpdate = true;
  };
  const stepFlies = (dt: number) => {
    nextFly -= dt;
    if (fliesOut && nextFly < 0) {
      if (fx.extra === 'fireflies') {
        nextFly = 0.22;
        spark(now, GLINT, 0.05 + rand() * 0.03, 1.8 + rand(), 0.1, 0, -0.05);
        spark(now, DUST, 0.02 + rand() * 0.02, 2 + rand(), 0.09, 0, -0.04);
      }
      const b = butterflies.find((x) => !x.group.visible);
      if (b) {
        nextFly = 0.24; b.group.visible = true; b.life = 1; b.from.copy(now);
        b.speed.set((rand() - 0.5) * 0.1, 0.17 + rand() * 0.08, 0.05 + rand() * 0.06);
        spark(now, GLINT, 0.06, 0.5, 0.05);
      }
    }
    for (const b of butterflies) {
      if (!b.group.visible) continue;
      b.life -= dt * 0.42;
      if (b.life <= 0) { b.group.visible = false; continue; }
      const away = 1 - b.life; const flap = 0.25 + 0.95 * Math.abs(Math.sin(time * 9 + b.seed));
      b.from.addScaledVector(b.speed, dt);
      b.group.position.set(b.from.x + Math.sin(time * 2.3 + b.seed) * 0.1 * away, b.from.y + Math.sin(time * 5 + b.seed) * 0.008, b.from.z + Math.cos(time * 1.9 + b.seed) * 0.03 * away);
      b.group.rotation.set(-0.35, Math.sin(time * 1.3 + b.seed) * 0.7, Math.sin(time * 2.3 + b.seed) * 0.35);
      b.group.scale.setScalar(Math.max(0.0001, 0.052 * smooth(away * 6)));
      b.left.rotation.y = -flap; b.right.rotation.y = flap;
      b.material.uniforms.f.value = smooth(b.life * 4);
      if (rand() < dt * 9) spark(b.group.position, DUST, 0.012, 0.7, 0.02, 0, 0.04);
    }
  };

  return {
    object,
    trail(on) {
      if (on === drawing) return;
      drawing = on;
      if (on) { memory.length = 0; along = 0; owed = 0; tip.updateWorldMatrix(true, false); tip.getWorldPosition(last); }
    },
    flies(on) { fliesOut = on; },
    burst(power) {
      tip.updateWorldMatrix(true, false); tip.getWorldPosition(now);
      flash.position.copy(now); flash.scale.setScalar(0.62 * power); flashAt = 0;
      for (let i = 0; i < 26 * power; i += 1) {
        const what = i % 3 === 0 && kind.stars ? STAR : i % 3 === 1 ? GLINT : DUST;
        spark(now, what, i % 3 === 0 ? 0.05 + rand() * 0.035 : 0.03 + rand() * 0.03, 0.7 + rand() * 0.8, 0.42, 0.25, 0.22);
      }
    },
    shine(level) { wantLit = halo ? level : 0; },
    wind(x, y) { wind.set(x, y, 0); },
    update(dt, camera, canvasPixels) {
      time += dt;
      tip.updateWorldMatrix(true, false); tip.getWorldPosition(now);
      if (halo) {
        lit += (wantLit - lit) * Math.min(1, dt * 6);
        halo.visible = lit > 0.01;
        halo.position.copy(now); halo.scale.setScalar((fx.glow?.size ?? 0.5) * (0.92 + 0.08 * lit));
        halo.material.uniforms.k.value = lit * (1 + 0.07 * Math.sin(time * 2.1) + 0.03 * Math.sin(time * 5.3));
        halo.material.uniforms.t.value = time;
      }
      // Nothing in the air: skip the rest (one more pass after the last spark, so its zero reaches the GPU).
      const active = busy();
      if (!active && quiet) { last.copy(now); return; }
      quiet = !active;
      speed.copy(now).sub(last).divideScalar(Math.max(dt, 1e-3));
      camera.getWorldPosition(eye);
      stepTrail(dt);
      last.copy(now);
      drawRibbon();
      stepFlies(dt);
      stepSparks(dt);
      if (flashAt < 1) flashAt = Math.min(1, flashAt + dt / 0.55);
      flash.visible = flashAt < 1; flash.material.uniforms.k.value = flashAt;
      ribbon.material.uniforms.t.value = points.material.uniforms.t.value = time;
      ribbon.material.uniforms.dim.value = dim;
      points.material.uniforms.px.value = canvasPixels * camera.projectionMatrix.elements[5] * 0.5;
      points.visible = active;
    },
    dispose() {
      object.removeFromParent();
      object.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    },
  };
}
