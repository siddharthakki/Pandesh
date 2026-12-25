import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { checkRun, createBlenderCapabilityAdapter, findBlender, normalizeBlenderOps, resolveOpPaths, sameIntent, type WorkerResult } from '../runtime/blenderCapability';

describe('Blender operations as data', () => {
  it('a colour given before its thing comes after it; position is location, and the strength of a glow is its strength', () => {
    const r = normalizeBlenderOps([{ op: 'material', object: 'Glass', color: 'orange', emission: 'orange', strength: 4 }, { op: 'material', object: 'Old', color: 'red' }, { op: 'add_object', kind: 'cylinder', name: 'Glass', position: [1, 2, 3] }, { op: 'transform', object: 'Glass', scale: 2 }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.ops.map((o) => `${o.op} ${o.object ?? o.name}`)).toEqual(['material Old', 'add_object Glass', 'transform Glass', 'material Glass']);
    expect(r.ops[1].location).toEqual([1, 2, 3]); expect(r.ops[3].emission_strength).toBe(4);
    const inside = normalizeBlenderOps([{ op: 'add_object', kind: 'sphere', name: 'Pumpkin', material: { name: 'Skin', color: '#e8701a' } }, { op: 'add_object', kind: 'cone', material: 'Skin' }, { op: 'add_object', kind: 'cube', name: 'Plain' }]);
    expect('ops' in inside && inside.ops.map((o) => [o.op, o.object ?? o.name, o.color])).toEqual([['add_object', 'Pumpkin', undefined], ['material', 'Pumpkin', '#e8701a'], ['add_object', 'cone_3', undefined], ['material', 'cone_3', '#e8701a'], ['add_object', 'Plain', undefined]]);
    const again = normalizeBlenderOps([{ op: 'material', object: 'Dot', color: 'red' }, { op: 'delete', object: 'Dot' }, { op: 'add_object', kind: 'sphere', name: 'Dot' }]);
    expect('ops' in again && again.ops.map((o) => o.op)).toEqual(['material', 'delete', 'add_object']);
  });

  it('keeps every output inside the selected folder; textures may also come from Pandesh\'s generated images', () => {
    const ws = path.resolve('D:/ws'); const gen = path.resolve('D:/data/comfyui-output');
    const ops = [{ op: 'render_still', output: 'out/still.png' }, { op: 'material', object: 'A', image: path.join(gen, 'tex.png') }];
    expect(resolveOpPaths(ops, ws, [ws], [gen])).toBeNull();
    expect(ops[0].output).toBe(path.join(ws, 'out', 'still.png'));
    expect(resolveOpPaths([{ op: 'export', path: '../elsewhere/a.glb' }], ws, [ws], [gen])).toMatch(/outside the selected folder/);
    expect(resolveOpPaths([{ op: 'render_still', output: path.join(gen, 'x.png') }], ws, [ws], [gen])).toMatch(/outside/);
  });

  it('checks the saved project against what was asked: a missing object or keyframe is NOT AS ASKED', () => {
    const run: WorkerResult = { ok: true, ops: [], saved: 'x.blend', scene: null, error: null, files: {} };
    const saved = { objects: [{ name: 'Crate', type: 'MESH', vertices: 8, faces: 6, materials: [{ name: 'Crate_material', base_color: [0.8, 0.05, 0.05] }], keyframes: [1] }], camera: 'Camera', frame_start: 1, frame_end: 24, fps: 24, engine: 'BLENDER_EEVEE', resolution: [320, 180], file: 'x.blend' };
    const checks = checkRun([{ op: 'add_object', name: 'Crate' }, { op: 'add_object', name: 'Lid' }, { op: 'material', object: 'Crate', color: 'red' }, { op: 'keyframe', object: 'Crate', frame: 24 }, { op: 'timeline', fps: 24, seconds: 1 }], run, saved, { reimports: {}, videos: {} });
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['Lid is in the saved project', 'Crate has a keyframe at frame 24']);
    // Deleted and made again under its name: it is there, and nothing is wrong. Made and then deleted: it has to be gone.
    const names = (ops: Parameters<typeof checkRun>[0]) => checkRun(ops, run, saved, { reimports: {}, videos: {} }).filter((c) => !c.ok).map((c) => c.name);
    expect(names([{ op: 'delete', object: 'Crate' }, { op: 'add_object', name: 'Crate' }])).toEqual([]);
    expect(names([{ op: 'add_object', name: 'Crate' }, { op: 'delete', object: 'Crate' }])).toEqual(['Crate is gone from the saved project']);
  });
});

const blender = findBlender();
const ffmpegOk = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

describe.skipIf(!blender || !ffmpegOk)('Blender through Pandesh, live (real blender.exe, background)', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-blender-live-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-blender-data-'));
  const a = createBlenderCapabilityAdapter({ dataDir });
  const ctx = { cwd: ws, correlationId: 'b1' } as never;
  const run = (name: string, args: Record<string, unknown>, c = ctx) => a.run({ id: name, name, arguments: args } as never, c);

  it('says which parts of a picture the camera cuts off, and says nothing when all of it is seen', async () => {
    const scene = (away: number) => ({ project: `tower${away}.blend`, ops: [{ op: 'add_object', kind: 'cube', name: 'Tower', size: 2, scale: [1, 1, 3] }, { op: 'add_object', kind: 'cube', name: 'Boat', size: 1, location: [40, 0, 0] }, { op: 'add_object', kind: 'plane', name: 'Sea', size: 400, location: [0, 0, -3] },
      { op: 'light', kind: 'sun', energy: 3 }, { op: 'camera', location: [0, -away, 0], look_at: 'Tower' }, { op: 'render_settings', engine: 'eevee', width: 160, height: 90 }, { op: 'render_still', output: `tower${away}.png` }] });
    const near = await run('blender_run', scene(8));
    expect(near.output).toMatch(/NOT WHOLE IN THE PICTURE: Tower \(cut off at the bottom and top\), Boat \(outside the picture\)\./);
    expect(near.output).not.toMatch(/PICTURE:[^\n.]*Sea/);
    expect((await run('blender_run', scene(150))).output).not.toMatch(/NOT WHOLE/);
  }, 240_000);

  it('three numbers as a size are its measures', async () => {
    const r = await run('blender_run', { project: 'wall.blend', ops: [{ op: 'add_object', kind: 'cube', name: 'Wall', size: [3, 0.2, 2.6], location: [0, 0, 1.3] }, { op: 'add_object', kind: 'cylinder', name: 'Pole', size: [0.1, 0.1, 2], location: [5, 0, 1] }] });
    expect(r.output).toMatch(/cube Wall: 3\.00 x 0\.20 x 2\.60/); expect(r.output).toMatch(/cylinder Pole: 0\.10 x 0\.10 x 2\.00/);
  }, 120_000);

  it('says how big a thing became, and which parts hang in the air; what stands, touches or lies inside is not named', async () => {
    const van = (body: number) => ({ project: `van${body}.blend`, ops: [{ op: 'add_object', kind: 'plane', name: 'Ground', size: 60 }, { op: 'add_object', kind: 'sphere', name: 'Body', size: body, location: [0, 0, 1], scale: [1, 2, 1] },
      { op: 'add_object', kind: 'cube', name: 'Window', size: 0.4, location: [0.95, 0, 1], scale: [0.2, 1, 1] }, { op: 'add_object', kind: 'cube', name: 'Engine', size: 0.2, location: [0, 0, 1] }, { op: 'add_object', kind: 'cube', name: 'Box', size: 1, location: [6, 0, 0.5] },
      { op: 'light', kind: 'sun', energy: 3 }, { op: 'camera', location: [0, -20, 4], look_at: 'Body' }, { op: 'render_settings', engine: 'workbench', width: 160, height: 90 }, { op: 'render_still', output: `van${body}.png` }] });
    const small = await run('blender_run', van(1));
    expect(small.output).toMatch(/sphere Body: 1\.00 x 2\.00 x 1\.00 \(x y z\), from z 0\.50 to 1\.50/);
    const said = /HANGS IN THE AIR, touches nothing: ([^\n]*?)\. Right for/.exec(small.output)![1];
    expect(said).toMatch(/Window \(0\.\d\d away from Body\)/); expect(said).toMatch(/Body \+ Engine|Engine \+ Body/); expect(said).not.toMatch(/Box|Ground \(/);
    expect((await run('blender_run', van(2))).output).not.toMatch(/HANGS IN THE AIR/);
  }, 240_000);

  it('puts things on a surface, shades round things smooth, and says what is hidden (mushroom house, 2026-12-24)', async () => {
    const r = await run('blender_run', { project: 'house.blend', ops: [{ op: 'add_object', kind: 'plane', name: 'Ground', size: 60 }, { op: 'add_object', kind: 'cylinder', name: 'Stem', size: 3, scale: [1, 1, 1.2], location: [0, 0, 1.8] }, { op: 'add_object', kind: 'sphere', name: 'Cap', size: 6, scale: [1, 1, 0.6], location: [0, 0, 4.4] },
      ...[[-2, -2, 6], [0, -3, 6], [2, -2, 6], [1, -3, 4.6], [-1.6, -3, 4.8]].map((location, i) => ({ op: 'add_object', kind: 'sphere', name: `Dot_${i}`, size: 0.8, scale: [1, 1, 0.25], location, on: 'Cap' })),
      { op: 'add_object', kind: 'cylinder', name: 'Window_L', size: 0.7, scale: [1, 1, 0.3], location: [-0.8, -3, 2.3], on: 'Stem' }, { op: 'add_object', kind: 'cube', name: 'Door', size: 1, scale: [0.9, 1.5, 0.2], location: [0.3, -3, 0.75], on: 'Stem' },
      { op: 'add_object', kind: 'cylinder', name: 'Window_R', size: 0.7, scale: [1, 1, 0.3], location: [1.1, -3, 2.3], rotation: [90, 0, 0], on: 'Stem', material: { name: 'Glow', color: 'orange', emission: 'orange' } }, { op: 'add_object', kind: 'cube', name: 'Shutter', size: 1, scale: [0.3, 0.1, 0.7], location: [-1.5, -1, 1.2], on: 'Stem', color: 'blue' },
      { op: 'add_object', kind: 'cube', name: 'Chest', size: 0.6, location: [0, 6, 0.3] },
      { op: 'material', objects: ['Dot_0', 'Dot_1', 'Dot_2', 'Dot_3', 'Dot_4'], name: 'White', color: 'white' }, { op: 'material', object: 'Cap', color: 'red' }, { op: 'material', object: 'Window_L', color: 'orange', emission: 'orange' }, { op: 'material', object: 'Door', color: 'brown' },
      { op: 'light', kind: 'sun', energy: 3, location: [-6, -8, 10], look_at: 'Cap', roughness: 1 }, { op: 'camera', location: [0, -16, 3.6], look_at: [0, 0, 3] }, { op: 'render_settings', engine: 'eevee', width: 640, height: 360 }, { op: 'render_still', output: 'house.png' }] });
    if (process.env.KEEP_HOUSE) fs.copyFileSync(path.join(ws, 'house.png'), process.env.KEEP_HOUSE);
    expect(r.output).not.toMatch(/SUNK/); expect(r.output).toMatch(/sphere Dot_3: [^\n]*, on Cap at \(/); expect(r.output).toMatch(/done: light[^\n]*NOT USED, light has no such field here: roughness/); expect((r.output.match(/NOT USED/g) ?? []).length).toBe(1);
    expect(r.output).not.toMatch(/HANGS IN THE AIR/); expect(r.output).toMatch(/CANNOT BE SEEN[^\n]*Chest \(behind (?:Stem|Door)\)/); expect(r.output).not.toMatch(/CANNOT BE SEEN[^\n]*(?:Dot|Window|Door \()/);
    // Half of the wall is a circle of 1.5: a shutter that lies flat on it reaches 1.5 + half of its thickness, and stands 0.7 high.
    const box = /cube Shutter: ([\d.]+) x ([\d.]+) x ([\d.]+)/.exec(r.output)!; expect(Number(box[3])).toBeCloseTo(0.7, 1); expect(Math.min(Number(box[1]), Number(box[2]))).toBeLessThan(0.3);
    expect(r.status).toBe('succeeded');
  }, 240_000);

  it('turns a bottle in one piece that one sees through, cuts a sail, and lays a rope (pirate ship in a bottle, 2026-12-24)', async () => {
    const r = await run('blender_run', { project: 'bottle.blend', ops: [
      { op: 'add_object', kind: 'cube', name: 'Table', size: 1, scale: [3, 2, 0.1], location: [0, 0, -0.05], material: { color: '#5a3a20', roughness: 0.6 } },
      { op: 'add_object', kind: 'cube', name: 'StandL', size: 1, scale: [0.1, 0.5, 0.16], location: [-0.45, 0, 0.08], color: '#2b1a10' }, { op: 'add_object', kind: 'cube', name: 'StandR', size: 1, scale: [0.1, 0.5, 0.16], location: [0.35, 0, 0.08], color: '#2b1a10' },
      { op: 'add_object', kind: 'lathe', name: 'Bottle', profile: [[0, 0], [0.3, 0], [0.32, 0.04], [0.32, 0.95], [0.12, 1.25], [0.11, 1.5]], wall: 0.015, rotation: [0, 90, 0], location: [-0.7, 0, 0.45], glass: true },
      { op: 'add_object', kind: 'cylinder', name: 'Cork', size: 0.2, location: [0.78, 0, 0.45], rotation: [0, 90, 0], color: '#b98a5a' },
      { op: 'add_object', kind: 'lathe', name: 'Hull', profile: [[0, -0.3], [0.07, -0.1], [0.08, 0.1], [0.05, 0.28], [0, 0.3]], rotation: [0, 90, 0], location: [-0.2, 0, 0.22], color: '#6b3d1c' },
      { op: 'add_object', kind: 'cylinder', name: 'Mast', size: 1, scale: [0.012, 0.012, 0.36], location: [-0.2, 0, 0.44], color: '#3a2412' },
      { op: 'add_object', kind: 'shape', name: 'Sail', outline: [[-0.13, -0.1], [0.13, -0.1], [0.1, 0.1], [-0.1, 0.1]], thickness: 0.01, rotation: [90, 0, 0], location: [-0.2, -0.01, 0.5], color: '#f4efe2' },
      { op: 'add_object', kind: 'tube', name: 'Rope', points: [[-0.2, 0, 0.6], [0, 0, 0.42], [0.08, 0, 0.3]], radius: 0.004, color: '#d8c8a0' },
      { op: 'light', kind: 'area', location: [-1, -2, 2.5], energy: 90, size: 1.5, look_at: 'Bottle' }, { op: 'world', color: '#3a2a20', strength: 0.6 },
      { op: 'camera', location: [0.1, -2.7, 1.0], look_at: [0, 0, 0.4], lens: 45 }, { op: 'render_settings', width: 640, height: 360 }, { op: 'render_still', output: 'bottle.png' }] });
    if (process.env.KEEP_BOTTLE) fs.copyFileSync(path.join(ws, 'bottle.png'), process.env.KEEP_BOTTLE);
    expect(r.output, r.output).toMatch(/lathe Bottle: 1\.50 x 0\.64 x 0\.64/); expect(r.output).toMatch(/shape Sail: 0\.26 x 0\.01 x 0\.20/);
    expect(r.output).not.toMatch(/HANGS|SUNK|NOT USED|NOT AS ASKED|CANNOT BE SEEN/);
    const bad = await run('blender_run', { project: 'bad.blend', ops: [{ op: 'add_object', kind: 'lathe', name: 'V' }] }); expect(bad.output).toMatch(/lathe needs "profile"/);
  }, 240_000);
  it('a picture that is nearly all black is named at once, and a lamp that is there is made brighter instead of doubled (wizard desk, 2026-12-25)', async () => {
    const dark = await run('blender_run', { project: 'night.blend', ops: [{ op: 'new_scene' }, { op: 'add_object', kind: 'cube', name: 'Desk', size: 1, location: [0, 0, 0.5], color: '#6b4a2a' }, { op: 'add_object', kind: 'plane', name: 'Floor', size: 12, color: '#6b5a4a' },
      { op: 'world', color: '#000000', strength: 0 }, { op: 'light', kind: 'point', name: 'candle', energy: 0.4, location: [0, -1, 1.6] }, { op: 'camera', location: [0, -4, 1.6], look_at: 'Desk' }, { op: 'render_settings', width: 320, height: 180 }, { op: 'render_still', output: 'night.png' }] });
    expect(dark.output).toMatch(/MEASURED in night\.png: \d+ % of the picture is plain black[\s\S]*there are candle/);
    const lit = await run('blender_run', { project: 'night.blend', ops: [{ op: 'world', color: '#1c2a4a', strength: 0.8 }, { op: 'light', name: 'candle', energy: 120 }, { op: 'render_still', output: 'night.png' }] });
    expect(lit.output, lit.output).toMatch(/done: light — candle, changed: energy 120/); expect(lit.output).not.toMatch(/MEASURED|candle\.001|NOT AS ASKED/);
  }, 240_000);
  it('names a window that is partly inside its wall, and "on" puts it right; sixty coloured parts in one call are not too many (mouse teapot, 2026-12-24)', async () => {
    const parts = Array.from({ length: 60 }, (_, i) => ({ op: 'add_object', kind: 'cube', name: `Stone_${i}`, size: 0.3, location: [i % 10, 4 + Math.floor(i / 10), 0.1], material: { name: 'Grey', color: 'grey' } }));
    const sunk = await run('blender_run', { project: 'pot.blend', ops: [{ op: 'add_object', kind: 'plane', name: 'Ground', size: 60 }, { op: 'add_object', kind: 'sphere', name: 'Pot', size: 4, location: [0, 0, 2], color: 'blue' },
      { op: 'add_object', kind: 'sphere', name: 'Window', size: 0.8, scale: [1, 0.18, 1], location: [1.2, -1.5, 2.4], color: 'yellow' }, { op: 'add_object', kind: 'cube', name: 'Door', size: 1, scale: [0.8, 0.15, 1.2], location: [-0.4, -1.75, 1.2], color: 'brown' }, { op: 'add_object', kind: 'cylinder', name: 'Slab', size: 1, scale: [1, 1, 0.1], location: [0, -3, 0] }, ...parts,
      { op: 'light', kind: 'sun', energy: 3 }, { op: 'camera', location: [0, -12, 3], look_at: 'Pot' }, { op: 'render_settings', engine: 'workbench', width: 160, height: 90 }, { op: 'render_still', output: 'pot.png' }] });
    expect(sunk.status).toBe('succeeded'); expect(sunk.output).toMatch(/SUNK, partly inside what it should sit on: Window \(into Pot\)(?:, Door \(into Pot\))?\./);
    const right = await run('blender_run', { project: 'pot.blend', ops: [{ op: 'transform', object: 'Window', on: 'Pot' }, { op: 'transform', object: 'Door', on: 'Pot' }, { op: 'render_still', output: 'pot.png' }] });
    expect(right.output).not.toMatch(/SUNK/);
  }, 240_000);

  it('creates a textured object, changes it on a follow-up, animates and renders a preview, exports a GLB that reopens with its texture', async () => {
    // A texture picture in the folder (a 64x64 checker written by Blender itself).
    const tex = path.join(ws, 'checker.png');
    const mk = await run('blender_run', { project: 'tex.blend', ops: [{ op: 'add_object', kind: 'plane', name: 'P' }, { op: 'camera', location: [0, 0, 3], look_at: 'P' }, { op: 'world', color: 'white', strength: 1 }, { op: 'material', object: 'P', color: 'orange', emission: 'orange' }, { op: 'render_settings', engine: 'eevee', width: 64, height: 64, samples: 1 }, { op: 'render_still', output: 'checker.png' }] });
    expect(mk.status, mk.output).toBe('succeeded');
    expect(fs.existsSync(tex)).toBe(true);

    const made = await run('blender_run', { project: 'crate.blend', ops: [
      { op: 'add_object', kind: 'cube', name: 'Crate', size: 2 },
      { op: 'material', object: 'Crate', name: 'Wood', color: 'brown', image: 'checker.png', roughness: 0.7 },
      { op: 'add_object', kind: 'plane', name: 'Ground', size: 20, location: [0, 0, -1] },
      { op: 'light', kind: 'sun', energy: 3 },
      { op: 'camera', location: [6, -6, 4], look_at: 'Crate' },
      { op: 'export', format: 'glb', path: 'crate.glb', objects: ['Crate'] },
    ] });
    expect(made.status, made.output).toBe('succeeded');
    expect(made.verification?.coversObjective, made.output).toBe(true);
    expect(made.output).toMatch(/OK: Crate carries the texture checker\.png, packed into the project/);
    expect(made.output).toMatch(/OK: crate\.glb reopens with its textures/);

    // Follow-up on the same project: red, bevelled, then a 1-second turntable preview.
    const changed = await run('blender_run', { project: 'crate.blend', ops: [
      { op: 'material', object: 'Crate', name: 'Wood', color: 'red', image: 'checker.png' },
      { op: 'modifier', object: 'Crate', type: 'bevel', width: 0.1 },
      { op: 'timeline', fps: 12, seconds: 1 },
      { op: 'keyframe', object: 'Crate', frame: 1, rotation: [0, 0, 0] },
      { op: 'keyframe', object: 'Crate', frame: 12, rotation: [0, 0, 90] },
      { op: 'render_settings', engine: 'eevee', width: 160, height: 90, samples: 1 },
      { op: 'render_animation', output_dir: 'frames', video: 'preview.mp4' },
    ] });
    expect(changed.status, changed.output).toBe('succeeded');
    expect(changed.verification?.coversObjective, changed.output).toBe(true);
    expect(changed.output).toMatch(/OK: 12 animation frames on disk/);
    expect(changed.output).toMatch(/OK: preview video preview\.mp4 lasts 1\.00 s/);
    expect(fs.existsSync(path.join(ws, 'crate.blend1'))).toBe(true);

    const seen = await run('blender_inspect', { file: 'crate.blend' });
    expect(seen.output).toMatch(/Crate \(mesh, \d+ vertices, material Wood \+ texture, keyframes 1,12\)/);
  }, 240_000);

  it('a render stopped part-way keeps its frames; blender_resume_jobs finishes it and makes the video', async () => {
    const ctl = new AbortController();
    const c = { cwd: ws, correlationId: 'b2', signal: ctl.signal } as never;
    const frames = path.join(ws, 'long-frames');
    const timer = setInterval(() => { if (fs.existsSync(frames) && fs.readdirSync(frames).filter((n) => /^frame_\d{4}\.png$/.test(n)).length >= 3) ctl.abort(); }, 200);
    const stopped = await run('blender_run', { project: 'long.blend', ops: [
      { op: 'add_object', kind: 'monkey', name: 'Suzanne' }, { op: 'light', kind: 'sun' }, { op: 'camera', location: [0, -5, 1], look_at: 'Suzanne' },
      { op: 'timeline', fps: 24, seconds: 2 }, { op: 'turntable', object: 'Suzanne', radius: 5, height: 1 },
      { op: 'render_settings', engine: 'eevee', width: 160, height: 90, samples: 1 },
      { op: 'render_animation', output_dir: 'long-frames', video: 'long.mp4' },
    ] }, c);
    clearInterval(timer);
    expect(stopped.status).toBe('failed');
    expect(stopped.output).toMatch(/stopped by the user; the frames already rendered are kept/);
    const before = fs.readdirSync(frames).filter((n) => /^frame_\d{4}\.png$/.test(n)).length;
    expect(before).toBeGreaterThanOrEqual(3);
    expect(before).toBeLessThan(48);

    const next = { cwd: ws, correlationId: 'b2' } as never;
    const resumed = await run('blender_resume_jobs', {}, next);
    expect(resumed.status, resumed.output).toBe('succeeded');
    expect(resumed.output).toMatch(new RegExp(`${48 - before} frames rendered now, ${before} kept from before`));
    expect(resumed.output).toMatch(/OK: preview video long\.mp4 lasts 2\.00 s/);
    expect((await run('blender_resume_jobs', {}, next)).output).toBe('No unfinished Blender render on record.');
  }, 240_000);
});

describe('Blender tools reach the chat (creative run cs6, 2026-12-14)', () => {
  it('a Blender request selects the capability, and a follow-up in the same conversation keeps it', async () => {
    const { selectCapabilitiesForIntent, recentCapabilityIds } = await import('../runtime/piCapabilityBridge');
    expect(selectCapabilitiesForIntent('In Blender, create an original low-poly wooden treasure chest and save it as chest.blend')).toContain('blender');
    expect(selectCapabilitiesForIntent('Make the wood dark red and bevel the lid')).not.toContain('blender');
    const db = { all: (_sql: string, params: unknown[]) => (params[0] === 'conv_1' ? [{ toolName: 'blender_run' }, { toolName: 'read_file' }] : []) };
    const registry = { classify: (t: string) => (t.startsWith('blender_') ? { capabilityId: 'blender' } : undefined) };
    expect(recentCapabilityIds(db as never, 'conv_1', registry)).toEqual(['blender']);
    expect(recentCapabilityIds(db as never, 'conv_2', registry)).toEqual([]);
  });
});

describe('operations as models write them (creative run cs6b, 2026-12-14)', () => {
  it('infers the op from an unambiguous shape and assigns named materials', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([{ new: true }, { kind: 'cube', name: 'chest_body', scale: [1, 1, 0.8] }, { kind: 'sun', name: 'sun_light' }, { kind: 'camera', location: [4, -4, 4], look_at: [0, 0, 0.5] },
      { material: { name: 'wood', color: [0.4, 0.2, 0.1] } }, { object: 'chest_body', material: 'wood' }, { object: 'chest_body', transform: { location: [0, 0, 1] } }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.fresh).toBe(true);
    expect(r.ops.map((o) => o.op)).toEqual(['add_object', 'light', 'camera', 'material', 'transform']);
    expect(r.ops[3]).toMatchObject({ object: 'chest_body', name: 'wood', color: [0.4, 0.2, 0.1] });
    expect(r.ops[4]).toMatchObject({ object: 'chest_body', location: [0, 0, 1] });
  });
  it('a material that names no object, or a shape with no op, is named in the error', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    expect(normalizeBlenderOps([{ kind: 'cube', name: 'A' }, { material: { name: 'gold', color: 'gold' } }])).toEqual({ error: expect.stringMatching(/"gold" name no object/) });
    expect(normalizeBlenderOps([{ foo: 1 }])).toEqual({ error: expect.stringMatching(/has no "op"/) });
  });
});

describe('a retry keeps what the failed call asked for (creative run cs6c, 2026-12-14)', () => {
  it('a retry that drops the materials is refused; with them it runs; drop: true lets the person drop them', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-carry-'));
    let n = 0;
    const runWorker = async (req: { ops: Array<{ op: string }> }) => {
      n += 1;
      const ok = n !== 1;
      return { ok, ops: req.ops.map((o) => ({ op: o.op, ok, detail: ok ? 'done' : 'KeyError' })), saved: ok ? path.join(ws, 'chest.blend') : null, scene: null, error: ok ? null : 'failed', files: {} };
    };
    const a = createBlenderCapabilityAdapter({ dataDir: ws, runWorker: runWorker as never, blenderBin: 'x' });
    const c = { cwd: ws, correlationId: 'carry' } as never;
    const run = (ops: unknown[], extra: Record<string, unknown> = {}) => a.run({ id: 'b', name: 'blender_run', arguments: { project: 'chest.blend', ops, ...extra } } as never, c);
    const first = await run([{ op: 'add_object', kind: 'cube', name: 'body' }, { op: 'material', object: 'body', name: 'wood', color: 'brown' }]);
    expect(first.status).toBe('failed');
    const dropped = await run([{ op: 'add_object', kind: 'cube', name: 'body' }]);
    expect(dropped.resultCategory).toBe('blender_dropped_ops');
    expect(dropped.output).toMatch(/also asked for material body/);
    expect(n).toBe(1);
    const fixed = await run([{ op: 'add_object', kind: 'cube', name: 'body' }, { op: 'material', object: 'body', name: 'wood', color: [0.4, 0.2, 0.1] }]);
    expect(fixed.status, fixed.output).toBe('succeeded');
    const noObject = await run([{ op: 'material', name: 'gold', color: 'gold' }]);
    expect(noObject.output).toMatch(/"gold" name no object/);
  });
});

describe('materials defined by name, then assigned (creative run cs6d, 2026-12-14)', () => {
  it('a named material op with no object is a definition a later op assigns', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([{ op: 'add_object', kind: 'cube', name: 'chest_body' }, { op: 'material', kind: 'material', name: 'wood_mat', color: [0.4, 0.2, 0.1] }, { op: 'material', object: 'chest_body', material: 'wood_mat' }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.ops).toEqual([{ op: 'add_object', kind: 'cube', name: 'chest_body' }, { op: 'material', object: 'chest_body', name: 'wood_mat', color: [0.4, 0.2, 0.1] }]);
  });
});

describe('more shapes from creative run cs6e (2026-12-14)', () => {
  it('parses vectors written as strings, drops an "export" to .blend, and reads new on new_scene', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([{ op: 'new_scene', new: true }, { op: 'add_object', kind: 'cube', name: 'A' }, { op: 'material', object: 'A', name: 'm', color: '[0.4, 0.25, 0.15]' }, { op: 'export', format: 'blend', path: 'x/chest.blend' }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.fresh).toBe(true);
    expect(r.ops.map((o) => o.op)).toEqual(['new_scene', 'add_object', 'material']);
    expect(r.ops[2].color).toEqual([0.4, 0.25, 0.15]);
  });
  it('a project only this conversation created can be started over; a file that was there before cannot', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-own-'));
    fs.writeFileSync(path.join(ws, 'theirs.blend'), 'x');
    const runWorker = async (req: { ops: Array<{ op: string }>; save?: string }) => { if (req.save) fs.writeFileSync(req.save, 'blend'); return { ok: false, ops: [{ op: 'add_object', ok: false, detail: 'boom' }], saved: req.save ?? null, scene: null, error: 'x', files: {} }; };
    const a = createBlenderCapabilityAdapter({ dataDir: ws, runWorker: runWorker as never, blenderBin: 'x' });
    const c = { cwd: ws, correlationId: 'own' } as never;
    const run = (project: string) => a.run({ id: 'b', name: 'blender_run', arguments: { project, ops: [{ op: 'new_scene' }, { op: 'add_object', kind: 'cube', name: 'A' }] } } as never, c);
    expect((await run('mine.blend')).resultCategory).toBe('blender_op_failed');
    expect((await run('mine.blend')).resultCategory).toBe('blender_op_failed');
    expect((await run('theirs.blend')).output).toMatch(/already exists and new_scene would empty it/);
  });
});

describe.skipIf(!blender || !ffmpegOk)('the whole model turns (creative run cs7_2, 2026-12-14), live', () => {
  it('"all" keys a pivot that carries every part; timeline names like end_frames are read', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-blender-turn-'));
    const a = createBlenderCapabilityAdapter({ dataDir: ws });
    const c = { cwd: ws, correlationId: 't1' } as never;
    const r = await a.run({ id: 'b', name: 'blender_run', arguments: { project: 'chest.blend', ops: [
      { op: 'add_object', kind: 'cube', name: 'body' }, { op: 'add_object', kind: 'cube', name: 'lock', size: 0.3, location: [0, -1.1, 0] },
      { op: 'camera', location: [6, -6, 4], look_at: [0, 0, 0] }, { op: 'light', kind: 'sun' },
      { op: 'timeline', fps: 12, start_frames: 1, end_frames: 12 },
      { op: 'keyframe', object: 'all', frame: 1, rotation: [0, 0, 0] }, { op: 'keyframe', object: 'all', frame: 12, rotation: [0, 0, 360] },
      { op: 'render_settings', engine: 'eevee', width: 160, height: 90, samples: 1 }, { op: 'render_animation', output_dir: 'frames', video: 'preview.mp4' },
    ] } } as never, c);
    expect(r.status, r.output).toBe('succeeded');
    expect(r.verification?.coversObjective, r.output).toBe(true);
    expect(r.output).toMatch(/OK: all has a keyframe at frame 12/);
    expect(r.output).toMatch(/OK: preview video preview\.mp4 lasts 1\.00 s/);
    const seen = await a.run({ id: 'i', name: 'blender_inspect', arguments: { file: 'chest.blend' } } as never, c);
    expect(seen.output).toMatch(/"name":"lock"[^}]*"parent":"ModelPivot"/);
  }, 180_000);
});

describe('creative run cs8e (2026-12-14): "open" is not "empty it"', () => {
  it('new_scene on an existing project with nothing added is dropped; a video "export" becomes the preview video', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const n = normalizeBlenderOps([{ op: 'keyframe', object: 'all', frame: 1, rotation: [0, 0, 0] }, { op: 'export', format: 'webm', path: 'blender-s6/preview.webm' }]);
    if ('error' in n) throw new Error(n.error);
    expect(n.ops[1]).toMatchObject({ op: 'render_animation', video: 'blender-s6/preview.mp4' });
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-open-'));
    fs.writeFileSync(path.join(ws, 'chest.blend'), 'x');
    let sent: unknown = null;
    const runWorker = async (req: { open?: string; ops: Array<{ op: string }> }) => { sent ??= req; return { ok: true, ops: req.ops.map((o) => ({ op: o.op, ok: true, detail: '' })), saved: path.join(ws, 'chest.blend'), scene: null, error: null, files: {} }; };
    const a = createBlenderCapabilityAdapter({ dataDir: ws, runWorker: runWorker as never, blenderBin: 'x' });
    await a.run({ id: 'b', name: 'blender_run', arguments: { project: 'chest.blend', new: true, ops: [{ op: 'new_scene' }, { op: 'keyframe', object: 'all', frame: 1, rotation: [0, 0, 0] }] } } as never, { cwd: ws, correlationId: 'o' } as never);
    expect(sent).toMatchObject({ open: path.join(ws, 'chest.blend'), ops: [{ op: 'keyframe' }] });
  });
});

describe('render settings before the render (creative run cs11b, 2026-12-14)', () => {
  it('settings nested in a render op, or written after it, apply to that render', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([{ op: 'render_animation', output_dir: 'frames', render_settings: { engine: 'eevee', width: 960 } }, { op: 'render_settings', width: 960, height: 540 }, { op: 'timeline', fps: 24, frame_end: 240 }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.ops.map((o) => o.op)).toEqual(['render_settings', 'render_settings', 'timeline', 'render_animation']);
  });
});

describe('a corrected retry keeps its parts (clean replay f12-s8)', () => {
  it('a keyframe fixed with object "all" is the same keyframe; a different frame, object or name is not', () => {
    expect(sameIntent({ op: 'keyframe', frame: 120, rotation: [0, 0, 360] }, { op: 'keyframe', object: 'all', frame: 120, rotation: [0, 0, 360] })).toBe(true);
    expect(sameIntent({ op: 'keyframe', frame: 120 }, { op: 'keyframe', object: 'all', frame: 1 })).toBe(false);
    expect(sameIntent({ op: 'add_object', kind: 'cube', name: 'Lock' }, { op: 'add_object', kind: 'cube', name: 'Lid' })).toBe(false);
    expect(sameIntent({ op: 'add_object', kind: 'cube', name: 'Lock', size: 0.2 }, { op: 'add_object', kind: 'cube', name: 'Lock', size: 0.1 })).toBe(true);
    expect(sameIntent({ op: 'modifier', object: 'Lid', type: 'bevel' }, { op: 'modifier', object: 'ChestBody', type: 'bevel' })).toBe(false);
    expect(sameIntent({ op: 'render_animation', output_dir: 'frames' }, { op: 'render_animation', output_dir: 'blender-s6', video: 'preview.mp4' })).toBe(true);
    expect(sameIntent({ op: 'material', object: 'Lid', color: 'red' }, { op: 'material', object: 'Lid', name: 'Wood', color: '#8b0000' })).toBe(true);
  });
});

describe('an animation render with no video name (clean replay f12-s11)', () => {
  it('puts the preview beside the frames folder the person named, not beside the project', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-vid-'));
    fs.mkdirSync(path.join(ws, 'blender-s6')); fs.writeFileSync(path.join(ws, 'blender-s6', 'chest.blend'), 'x');
    let sent: Array<Record<string, unknown>> = [];
    const runWorker = async (req: { ops: Array<Record<string, unknown>> }) => { sent = req.ops; return { ok: false, ops: req.ops.map((o) => ({ op: o.op, ok: false, detail: 'stop here' })), saved: null, scene: null, error: 'x', files: {} }; };
    const a = createBlenderCapabilityAdapter({ dataDir: ws, runWorker: runWorker as never, blenderBin: 'x' });
    await a.run({ id: 'b', name: 'blender_run', arguments: { project: 'blender-s6/chest.blend', ops: [{ op: 'render_animation', output_dir: 'blender-s11/frames' }] } } as never, { cwd: ws, correlationId: 'vid' } as never);
    const r = sent.find((o) => o.op === 'render_animation')!;
    expect(path.resolve(String(r.video))).toBe(path.join(ws, 'blender-s11', 'preview.mp4'));
    expect(r.videoDefaulted).toBeUndefined();
  });
});

describe('mesh_edit keeps its action (Qwen4 run q12-s7)', () => {
  it('{op: "mesh_edit", action: "Bevel"} stays a bevel; a bare {action: "turntable"} still names the op', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([{ op: 'mesh_edit', object: 'ChestBody', action: 'Bevel', amount: 0.05, cuts: 2 }, { action: 'turntable', object: 'ChestBody' }]);
    if ('error' in r) throw new Error(r.error);
    expect(r.ops[0]).toMatchObject({ op: 'mesh_edit', object: 'ChestBody', action: 'bevel' });
    expect(r.ops[1].op).toBe('turntable');
    expect(r.ops[1].action).toBeUndefined();
  });
});

describe('orders as Qwen4 wrote them for a lighthouse (2026-12-24: nine refusals before one worked)', () => {
  it('a lamp added as an object, glow given as a number, and a displaced mesh are what they mean', async () => {
    const { normalizeBlenderOps } = await import('../runtime/blenderCapability');
    const r = normalizeBlenderOps([
      { op: 'add_object', kind: 'point', name: 'LampLight', location: [0, 0, 5], energy: 800 }, { op: 'add_object', kind: 'camera', name: 'Cam', location: [9, -9, 4] },
      { op: 'add_object', kind: 'roof', name: 'Roof', size: 3, location: [0, 0, 2] }, { op: 'mesh_edit', object: 'Roof', action: 'displace' },
      { op: 'material', object: 'Roof', name: 'Lamp', color: '#ffcc66', emission: 5 }, { op: 'material', object: 'Roof', name: 'Red', color: 'red', emission: '#ff0000' }, { op: 'material', object: 'Roof', name: 'Dull', color: 'red', emission: 0 },
    ]);
    if ('error' in r) throw new Error(r.error);
    expect(r.ops.map((o) => o.op)).toEqual(['light', 'camera', 'add_object', 'modifier', 'material', 'material', 'material']);
    expect(r.ops[0]).toMatchObject({ kind: 'point', name: 'LampLight', energy: 800 });
    expect(r.ops[3]).toMatchObject({ object: 'Roof', type: 'displace' });
    expect(r.ops[4]).toMatchObject({ emission: '#ffcc66', emission_strength: 5 });
    expect(r.ops[5]).toMatchObject({ emission: '#ff0000' }); expect(r.ops[5].emission_strength).toBeUndefined();
    expect(r.ops[6].emission).toBeUndefined();
  });
});
