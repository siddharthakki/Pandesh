/**
 * What of a 3D page can be seen when it opens, measured in the scene itself.
 *
 * Match of 24 December 2026: a sushi bar for cats whose cats sat behind a sign, a lantern and a curtain, three tries in a row. The eye, shown
 * the picture, called the sign beautiful; what is hidden is not in a picture. In the scene it can be counted: rays go from the camera to
 * points of every thing that has a name, and what they hit first is what the person sees. Pure facts, no judgement of the page.
 */

/** Runs before the page: keeps the scene and the camera of the first drawing. Only for the script build of three.js, which puts THREE in the window. */
export const SCENE_HOOK = `(() => {
  let three;
  const wrap = (v) => { try {
    if (!v || typeof v.WebGLRenderer !== 'function' || !v.Raycaster) return v;
    const own = Object.create(v);
    Object.defineProperty(own, 'WebGLRenderer', { configurable: true, writable: true, enumerable: true, value: class extends v.WebGLRenderer { constructor(...a) { super(...a); const draw = this.render;
      this.render = (s, c, ...r) => { if (s && s.isScene && c && c.isCamera && !window.__pdScene) window.__pdScene = { THREE: v, s, c }; return draw.call(this, s, c, ...r); }; } } });
    return own;
  } catch { return v; } };
  try { Object.defineProperty(window, 'THREE', { configurable: true, enumerable: true, get: () => three, set: (v) => { three = wrap(v); } }); } catch { /* a page that has it already */ }
})()`;

/** Less of a thing than this is seen: it is named. */
const SEEN_ENOUGH = 0.3;

/** ["cat cook: only 8 % of it can be seen, the rest is behind sign and curtain"]; [] when all is in view or nothing has a name. */
export const READ_SCENE = `(() => {
  const k = window.__pdScene; if (!k) return [];
  const T = k.THREE, scene = k.s, cam = k.c; scene.updateMatrixWorld(true); cam.updateMatrixWorld(true);
  const until = performance.now() + 2500, eye = new T.Vector3().setFromMatrixPosition(cam.matrixWorld), ray = new T.Raycaster(); ray.near = cam.near; ray.camera = cam;
  const shown = (o) => { for (let e = o; e; e = e.parent) if (!e.visible) return false; return true; };
  const clear = (m) => [].concat(m || []).every((x) => !x || x.visible === false || (x.transparent && x.opacity < 0.5) || x.transmission > 0.5);
  const meshes = []; scene.traverse((o) => { if (o.isMesh && !clear(o.material) && shown(o) && o.geometry && o.geometry.attributes.position) meshes.push(o); });
  const nameOf = (o) => { for (let e = o; e && e !== scene; e = e.parent) if (e.name) return e.name; return ''; };
  const things = []; const names = new Set();
  // The outermost named ones: "cat cook", not each of its whiskers.
  const walk = (o) => { for (const c of o.children) { if (c.isLight || c.isCamera) continue; if (c.name) { if (!names.has(c.name) && things.length < 24) { names.add(c.name); things.push(c); } } else walk(c); } };
  walk(scene);
  // A room or a table that holds other named things: these are looked at as well.
  for (const t of [...things]) t.traverse((c) => { if (c !== t && c.name && c.children.length > 1 && !names.has(c.name) && things.length < 24) { names.add(c.name); things.push(c); } });
  const out = [];
  for (const t of things) {
    if (performance.now() > until) break;
    const own = new Set(); t.traverse((o) => own.add(o)); const mine = meshes.filter((m) => own.has(m) && !m.isInstancedMesh && !m.isSkinnedMesh); if (!mine.length || !shown(t)) continue;
    let all = 0, seen = 0, outside = 0; const before = {};
    const each = Math.max(2, Math.ceil(48 / mine.length));
    for (const m of mine.slice(0, 40)) { const p = m.geometry.attributes.position, step = Math.max(1, Math.floor(p.count / each));
      for (let i = Math.floor(step / 2); i < p.count; i += step) {
        const v = new T.Vector3().fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld), n = v.clone().project(cam); all++;
        if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1 || n.z > 1 || n.z < -1) { outside++; continue; }
        const far = v.distanceTo(eye);
        if (cam.isOrthographicCamera) ray.setFromCamera(new T.Vector2(n.x, n.y), cam); else ray.set(eye, v.clone().sub(eye).normalize());
        ray.far = far + 1e-3; const hit = ray.intersectObjects(meshes, false)[0];
        if (!hit || own.has(hit.object) || hit.distance >= far * 0.995) { seen++; continue; }
        const by = nameOf(hit.object) || 'a part without a name'; before[by] = (before[by] || 0) + 1;
      } }
    if (all < 6 || seen / all >= ${SEEN_ENOUGH}) continue;
    const by = Object.entries(before).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
    out.push(t.name.replace(/\\s+/g, ' ').slice(0, 40) + ': only ' + Math.round(100 * seen / all) + ' % of it can be seen when the page opens' + (outside / all > 0.4 ? ', it lies mostly outside the picture' : '') + (by.length ? ', in front of it: ' + by.map((x) => x.replace(/\\s+/g, ' ').slice(0, 40)).join(', ') : ''));
  }
  return out.slice(0, 8);
})()`;

const HEAD = '- 3D scene, measured from its first camera: ';
export const sceneLine = (hidden: readonly string[]): string => (hidden.length ? `${HEAD}${hidden.join('; ')}. If that is a main thing of the order, move what stands before it, or the camera, and measure again.` : '');
