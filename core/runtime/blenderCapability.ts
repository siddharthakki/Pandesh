/**
 * Blender, driven headless through its Python API (owner brief 2026-12-14: "complete creative application control, from
 * understanding your idea to delivering a finished, editable artifact").
 *
 * blender_run       a list of operations (data, never code) on a .blend project in the selected folder: create and edit
 *                   objects, materials and textures, lights, camera, keyframes, render settings, renders and exports. The
 *                   project is saved before anything long runs, then Core reopens the SAVED file (and every exported file)
 *                   in a separate Blender process and checks each requested object, material, keyframe, render and export.
 * blender_inspect   reads a .blend / .glb / .gltf / .obj / .fbx / .stl and reports what is in it (read-only).
 * blender_resume_jobs  finishes an animation render that was interrupted (a stop, a crash, a Core restart): frames already
 *                   on disk are kept, the rest are rendered, the preview video is assembled and checked.
 *
 * Blender runs as a background process (no window). A stop ends it and its children by process id.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import { BLENDER_WORKER_PY } from './blenderWorker';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import { findBlenderExecutable } from './setup/toolDetect';
import { dimPicture } from './ownLook';

type Op = Record<string, unknown> & { op: string };
export interface WorkerRequest { open?: string | null; ops: Op[]; save?: string | null; inspect?: boolean; /** Also say what the camera does not show whole and what touches nothing. */ measure?: boolean }
export interface SceneObject { name: string; type: string; location?: number[]; dimensions?: number[]; vertices?: number; faces?: number; materials?: Array<{ name: string; base_color?: number[]; textures?: Array<{ name: string; size: number[]; packed: boolean }> }>; uv?: boolean; keyframes?: number[]; constraints?: string[]; parent?: string }
export interface SceneInfo { objects: SceneObject[]; camera: string | null; frame_start: number; frame_end: number; fps: number; engine: string; resolution: number[]; file: string | null; not_whole?: string[]; loose?: string[]; sunk?: string[]; covered?: string[] }
export interface WorkerResult {
  ok: boolean;
  ops: Array<{ op: string; ok: boolean; detail: string }>;
  saved: string | null;
  scene: SceneInfo | null;
  error: string | null;
  files: Record<string, { mean?: number; std?: number; bytes?: number }>;
  render?: { folder: string; frame_start: number; frame_end: number; fps: number; rendered: number; kept: number };
}
export type RunWorker = (request: WorkerRequest, signal?: AbortSignal, timeoutMs?: number) => Promise<WorkerResult>;

export const BLENDER_OPS = ['new_scene', 'add_object', 'transform', 'delete', 'duplicate', 'parent', 'modifier', 'mesh_edit', 'material', 'light', 'camera', 'world', 'timeline', 'keyframe', 'turntable', 'render_settings', 'render_still', 'render_animation', 'export', 'import'] as const;
/** The fields of an op that name a file or folder: resolved against the selected folder and kept inside it. */
const PATH_FIELDS: Record<string, string[]> = { render_still: ['output'], render_animation: ['output_dir', 'video'], export: ['path'], import: ['path'], material: ['image'] };
/** Read-only inputs (a texture, a model to import) may also come from Pandesh's own generated images. */
const INPUT_FIELDS = new Set(['import.path', 'material.image']);
/** A part with its look counts as two (24 December 2026: 56 parts became 84 and the whole call, a minute of writing, was refused at 80). */
const MAX_OPS = 500;
const RUN_TIMEOUT_MS = 30 * 60_000;

/** The Blender executable: KARKEDIKHA_BLENDER_BIN (the configured path), PATH, or Program Files\\Blender Foundation\\* (newest). Detection lives in setup/toolDetect. */
export function findBlender(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = (p) => fs.existsSync(p)): string | null {
  return findBlenderExecutable({ env, exists });
}

function killTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}

/** Runs the worker in a fresh background Blender; the request, result and worker live in a temporary folder removed after. */
export function blenderWorkerRunner(bin: string): RunWorker {
  return (request, signal, timeoutMs = RUN_TIMEOUT_MS) => new Promise<WorkerResult>((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-blender-'));
    const worker = path.join(dir, 'worker.py'); const req = path.join(dir, 'request.json'); const res = path.join(dir, 'result.json');
    fs.writeFileSync(worker, BLENDER_WORKER_PY); fs.writeFileSync(req, JSON.stringify(request));
    const child = spawn(bin, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', worker, '--', req, res], { windowsHide: true, env: createSanitizedChildEnvironment() });
    let tail = '';
    const keep = (d: Buffer) => { tail = (tail + d.toString('utf8')).slice(-4000); };
    child.stdout?.on('data', keep); child.stderr?.on('data', keep);
    const stop = (why: string) => { if (child.pid) killTree(child.pid); finish(new Error(why)); };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop(`Blender did not finish within ${Math.round(timeoutMs / 60_000)} minutes`), timeoutMs);
    signal?.addEventListener('abort', onAbort);
    let done = false;
    function finish(err: Error | null, value?: WorkerResult) {
      if (done) return; done = true;
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      if (err) reject(err); else resolve(value!);
    }
    child.on('error', (e) => finish(e));
    child.on('close', (code) => {
      if (done) return;
      let parsed: WorkerResult | null = null;
      try { parsed = JSON.parse(fs.readFileSync(res, 'utf8')) as WorkerResult; } catch { /* no result */ }
      if (parsed) finish(null, parsed);
      else finish(new Error(`Blender ended (exit ${code}) without a result: ${tail.replace(/\s+/g, ' ').slice(-600)}`));
    });
  });
}

const PRIM_KINDS = /^(?:cube|box|sphere|uv_sphere|ico_sphere|cylinder|cone|pyramid|roof|torus|plane|monkey|text|lathe|shape|tube)$/i;
const LIGHT_KINDS = /^(?:sun|point|area|spot|light|lamp)$/i;
const OP_ALIASES: Record<string, string> = { add: 'add_object', create: 'add_object', object: 'add_object', add_mesh: 'add_object', mesh: 'add_object', primitive: 'add_object', lamp: 'light', add_light: 'light', add_camera: 'camera', set_material: 'material', assign_material: 'material', move: 'transform', rotate: 'transform', scale: 'transform', animate: 'keyframe', render: 'render_still', render_video: 'render_animation', save: '' };

function glow(m: Record<string, unknown>): void {
  if (m.strength !== undefined && m.emission_strength === undefined) { m.emission_strength = m.strength; delete m.strength; }
  if (m.emission === undefined && m.emission_color !== undefined) { m.emission = m.emission_color; delete m.emission_color; }
  const strength = typeof m.emission === 'number' ? m.emission : typeof m.emission === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(m.emission) ? Number(m.emission) : m.emission === true ? 3 : null;
  if (m.emission === false || strength === 0) { delete m.emission; return; }
  if (strength === null) return;
  m.emission = m.color ?? '#ffffff'; if (m.emission_strength === undefined) m.emission_strength = strength;
}

/**
 * Operations as models write them, made into the worker's form (creative run cs6b 2026-12-14: every op came without "op":
 * {kind: "cube", name}, {kind: "sun"}, {kind: "camera", look_at}, {material: {name, color}}, {object, transform: {...}}).
 * The op is inferred only from an unambiguous shape; anything else is named in the error. Exported for tests.
 */
export function normalizeBlenderOps(raw: unknown[]): { ops: Op[]; fresh: boolean } | { error: string } {
  const out: Op[] = []; let fresh = false;
  const defs = new Map<string, Record<string, unknown>>();
  /** Materials written inside the things that carry them, by name: a later thing may name one of them. */
  const inline = new Map<string, Record<string, unknown>>();
  const used = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { error: `an operation is not an object: ${JSON.stringify(item).slice(0, 80)}` };
    const o = { ...(item as Record<string, unknown>) };
    let op = typeof o.op === 'string' ? o.op.trim().toLowerCase() : typeof o.action === 'string' ? String(o.action).trim().toLowerCase() : typeof o.type === 'string' && (BLENDER_OPS as readonly string[]).includes(String(o.type)) ? String(o.type) : '';
    if (op in OP_ALIASES) op = OP_ALIASES[op];
    if (o.op === 'save' || (op === '' && Object.keys(o).every((k) => k === 'new'))) { if (o.new === true) fresh = true; if (o.op === 'save' || o.new !== undefined) continue; }
    // "action" names the op only when op is missing; for mesh_edit it is the op's own parameter (q12-s7, Qwen4: {op: "mesh_edit",
    // action: "bevel"} failed eleven times as "unknown mesh action ''" because the bevel was deleted here).
    if (typeof o.op !== 'string' || op !== 'mesh_edit') delete o.action;
    else if (typeof o.action === 'string') o.action = o.action.trim().toLowerCase();
    // The object an op acts on, under other names (creative run cs8b: {op: "transform", target: "all"}).
    if (o.object === undefined) for (const k of ['target', 'obj', 'object_name', 'objectName']) if (typeof o[k] === 'string' && o[k]) { o.object = o[k]; delete o[k]; break; }
    if (o.location === undefined && o.position !== undefined) { o.location = o.position; delete o.position; }
    // Vectors and colours written as a string ("[0.4, 0.25, 0.15]", creative run cs6e) are the list they spell.
    for (const k of ['color', 'emission', 'location', 'rotation', 'scale', 'look_at', 'offset', 'center']) {
      const v = o[k];
      if (typeof v === 'string' && /^\s*\[[-\d.,\s]+\]\s*$/.test(v)) { try { o[k] = JSON.parse(v); } catch { /* left as written */ } }
    }
    if (op === 'new_scene' && o.new === true) fresh = true;
    // Timeline fields under other names (creative run cs7_2: {op: "timeline", start_frames: 1, end_frames: 120}).
    if (op === 'timeline') {
      for (const [from, to] of [['start_frames', 'frame_start'], ['start_frame', 'frame_start'], ['start', 'frame_start'], ['end_frames', 'frame_end'], ['end_frame', 'frame_end'], ['end', 'frame_end'], ['duration', 'seconds'], ['length', 'seconds'], ['frame_rate', 'fps']] as const) {
        if (o[from] !== undefined && o[to] === undefined) { o[to] = o[from]; delete o[from]; }
      }
    }
    // Several objects at once: one op per object ("objects": [...]); "all" moves or animates the whole model in the worker.
    if ((op === 'keyframe' || op === 'transform' || op === 'modifier' || op === 'mesh_edit') && !o.object && Array.isArray(o.objects)) {
      const list = (o.objects as unknown[]).map(String); delete o.objects;
      for (const t of list) out.push({ ...o, object: t, op } as Op);
      continue;
    }
    // "Export" to .blend is the save the tool always does (creative run cs6e: {op: "export", format: "blend"} failed and was then
    // demanded back on every retry).
    if (op === 'export' && (/^blend$/i.test(String(o.format ?? '')) || /\.blend$/i.test(String(o.path ?? '')))) continue;
    // Importing a .blend is opening the project, which the tool does (creative run cs8f: {op: "import", path: "chest.blend"}).
    if (op === 'import' && /\.blend$/i.test(String(o.path ?? ''))) continue;
    // An "export" to a video format is the animation's preview video (creative run cs8e: {op: "export", format: "webm"}).
    if (op === 'export' && (/^(?:mp4|webm|mov|avi|mkv|gif)$/i.test(String(o.format ?? '')) || /\.(?:mp4|webm|mov|avi|mkv|gif)$/i.test(String(o.path ?? '')))) {
      const video = String(o.path ?? `${String(o.name ?? 'preview')}.mp4`).replace(/\.(?:webm|mov|avi|mkv|gif)$/i, '.mp4');
      const anim = out.find((x) => x.op === 'render_animation');
      if (anim) { if (!anim.video) anim.video = video; } else out.push({ op: 'render_animation', output_dir: 'frames', video } as Op);
      continue;
    }
    const kind = typeof o.kind === 'string' ? o.kind : '';
    if (!op) {
      if (kind && PRIM_KINDS.test(kind)) op = 'add_object';
      else if (kind && LIGHT_KINDS.test(kind)) op = 'light';
      else if (/^camera$/i.test(kind)) op = 'camera';
      else if (o.material && typeof o.material === 'object' && !o.object) { const m = o.material as Record<string, unknown>; const name = String(m.name ?? `material_${defs.size + 1}`); defs.set(name, { ...m, name }); continue; }
      else if (o.object && o.material !== undefined) op = 'material';
      else if (o.object && o.transform && typeof o.transform === 'object') { Object.assign(o, o.transform as Record<string, unknown>); delete o.transform; op = 'transform'; }
      else if (o.object && o.modifier) { const m = o.modifier; Object.assign(o, typeof m === 'object' ? m as Record<string, unknown> : { type: m }); delete o.modifier; op = 'modifier'; }
      else if (o.object && o.frame !== undefined) op = 'keyframe';
      else return { error: `operation ${JSON.stringify(item).slice(0, 120)} has no "op" (write it as {op: "add_object", kind: "cube", name: "Box"}; ops: ${BLENDER_OPS.join(', ')})` };
    }
    if (op === 'add_object' && /^box$/i.test(kind)) o.kind = 'cube';
    // A lamp or a camera added as an object is that lamp or camera (24 December 2026: {op: "add_object", kind: "point", energy: 800}).
    if (op === 'add_object' && kind && LIGHT_KINDS.test(kind)) op = 'light';
    if (op === 'add_object' && /^camera$/i.test(kind)) op = 'camera';
    // A mesh action that Blender does with a modifier.
    if (op === 'mesh_edit' && /^(?:displace|solidify|mirror|array|decimate|wireframe|smooth|subdivision)$/.test(String(o.action ?? ''))) { op = 'modifier'; o.type = o.action; delete o.action; }
    if (op === 'light' && /^(?:light|lamp)$/i.test(kind)) o.kind = 'point';
    if (op === 'material' && !o.object) {
      const targets = Array.isArray(o.objects) ? (o.objects as unknown[]).map(String) : [];
      // A named material with no object is a definition a later op assigns ({op: "material", object, material: "<name>"}).
      if (!targets.length && typeof o.name === 'string' && o.name.trim()) { const { op: _o, kind: _k, material: _m, ...rest } = o; defs.set(String(o.name), { ...rest, name: String(o.name) }); continue; }
      if (!targets.length) return { error: `a material op needs the object it goes on: {op: "material", object: "<object name>", name: ${JSON.stringify(String(o.name ?? 'wood'))}, color, roughness, metallic} (one per object)` };
      delete o.objects;
      for (const t of targets) out.push({ ...o, object: t, op } as Op);
      continue;
    }
    // Glow given as a number is its strength; its colour is the colour of the thing (nine calls in a row failed on {emission: 5}).
    if (op === 'material') for (const m of [o, o.material].filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')) glow(m);
    if (op === 'material') {
      const ref = o.material;
      if (typeof ref === 'string') { const d = defs.get(ref) ?? inline.get(ref); if (!d) return { error: `material "${ref}" for ${String(o.object)} was never defined (give its color, roughness, metallic in the material op itself)` }; Object.assign(o, d); used.add(ref); }
      else if (ref && typeof ref === 'object') Object.assign(o, ref as Record<string, unknown>);
      delete o.material;
    }
    // The colour written into the thing itself. Pumpkin carriage of 24 December 2026: 60 parts came with "material: {color}" inside
    // add_object, the worker read none of it, and the whole scene was grey while every check said OK.
    if (op === 'add_object' && !/^(?:empty|pivot|null)$/i.test(kind)) {
      const ref = o.material; const own: Record<string, unknown> = ref && typeof ref === 'object' && !Array.isArray(ref) ? { ...(ref as Record<string, unknown>) } : typeof ref === 'string' && ref.trim() ? { ...(defs.get(ref) ?? inline.get(ref) ?? {}), name: ref } : {};
      if (typeof ref === 'string' && defs.has(ref)) used.add(ref);
      delete o.material;
      for (const k of ['color', 'roughness', 'metallic', 'emission', 'emission_color', 'emission_strength', 'strength', 'image', 'glass', 'transmission', 'ior', 'alpha'] as const) if (o[k] !== undefined) { if (own[k] === undefined) own[k] = o[k]; delete o[k]; }
      if (Object.keys(own).length) {
        if (typeof o.name !== 'string' || !o.name.trim()) o.name = `${kind || 'cube'}_${out.length + 1}`;
        glow(own); if (typeof own.name === 'string' && own.color !== undefined) inline.set(own.name, own);
        // Solid glass is a lens. A bottle is hollow, also when nobody said so.
        if (/^lathe$/i.test(kind) && o.wall === undefined && Array.isArray(o.profile) && ((own.glass !== undefined && own.glass !== false) || Number(own.transmission) > 0.3)) o.wall = Math.max(...o.profile.map((p) => (Array.isArray(p) ? Number(p[0]) || 0 : 0))) * 0.05;
        out.push({ ...o, op } as Op, { ...own, op: 'material', object: String(o.name) } as Op);
        continue;
      }
    }
    // Outputs named by the op's name when no file was given (creative run cs6f: {op: "render_still", name: "chest_preview"}).
    const stem = String(o.name ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[\\/:*?"<>|]+/g, '_');
    // Settings written inside a render op (creative run cs11b: {op: "render_animation", render_settings: {...}}) are their own op.
    if ((op === 'render_animation' || op === 'render_still') && o.render_settings && typeof o.render_settings === 'object') { out.push({ ...(o.render_settings as Record<string, unknown>), op: 'render_settings' } as Op); delete o.render_settings; }
    if (op === 'render_still' && !o.output) o.output = `${stem || 'render'}.png`;
    if (op === 'render_animation' && !o.output_dir) o.output_dir = `${stem || 'frames'}`;
    // An animation render always gives a playable preview (creative run cs8f: frames only, no video).
    if (op === 'render_animation' && !o.video) { o.video = `${stem || 'preview'}.mp4`; o.videoDefaulted = true; }
    if (op === 'export' && !o.path) o.path = `${stem || 'export'}.${String(o.format ?? 'glb').toLowerCase()}`;
    out.push({ ...o, op } as Op);
  }
  // Written before the thing it is about ("give the window glass this colour", then the window glass): it comes right after it. The whole
  // call failed on that, twice on 24 December 2026.
  const nameOf = (x: Op): string => ((x.op === 'add_object' || x.op === 'duplicate') && typeof x.name === 'string' ? x.name : '');
  for (const x of [...out]) {
    if (!/^(?:material|modifier|mesh_edit)$/.test(x.op) || typeof x.object !== 'string' || out.some((y) => y.op === 'delete' && (y.object ?? y.name) === x.object)) continue;
    const at = out.indexOf(x); const made = out.findIndex((y) => nameOf(y) === x.object);
    if (made > at) { out.splice(at, 1); let to = made; while (to < out.length && !nameOf(out[to]) && out[to].object === x.object) to += 1; out.splice(to, 0, x); }
  }
  // Settings apply to the renders after them: timeline and render_settings written after a render (cs11b) move before it.
  const firstRender = out.findIndex((x) => x.op === 'render_still' || x.op === 'render_animation');
  if (firstRender >= 0) {
    const late = out.filter((x, i) => i > firstRender && (x.op === 'render_settings' || x.op === 'timeline'));
    if (late.length) { const rest = out.filter((x) => !late.includes(x)); rest.splice(rest.findIndex((x) => x.op === 'render_still' || x.op === 'render_animation'), 0, ...late); out.splice(0, out.length, ...rest); }
  }
  const orphan = [...defs.keys()].filter((n) => !used.has(n));
  if (orphan.length) return { error: `material(s) ${orphan.map((n) => `"${n}"`).join(', ')} name no object: give each as {op: "material", object: "<object name>", name: "${orphan[0]}", color, roughness, metallic}` };
  return { ops: out, fresh };
}

function sha256(file: string): string { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

/** Paths in the ops, made absolute against the selected folder and kept inside the allowed folders. Returns an error text or null. */
export function resolveOpPaths(ops: Op[], cwd: string, roots: string[], inputRoots: string[]): string | null {
  const inside = (p: string, list: string[]) => { const f = path.resolve(p).toLowerCase(); return list.some((r) => { const R = path.resolve(r).toLowerCase(); return f === R || f.startsWith(R + path.sep); }); };
  for (const o of ops) {
    for (const field of PATH_FIELDS[o.op] ?? []) {
      const raw = o[field];
      if (raw === undefined || raw === null || raw === '') continue;
      if (typeof raw !== 'string') return `${o.op}.${field} must be a path`;
      const full = path.resolve(cwd, raw);
      const allowed = INPUT_FIELDS.has(`${o.op}.${field}`) ? [...roots, ...inputRoots] : roots;
      if (!inside(full, allowed)) return `${o.op}.${field} ${full} is outside the selected folder (${roots[0]})`;
      o[field] = full;
    }
  }
  return null;
}

interface Check { name: string; ok: boolean; detail?: string }

export function ffprobeSeconds(ffprobe: string, file: string): number | null {
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { windowsHide: true, encoding: 'utf8', timeout: 30_000 });
  const n = Number(String(r.stdout ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Assembles frame_####.png into an H.264 mp4 at the scene's frame rate. Returns an error text or null. */
export function assembleVideo(ffmpeg: string, render: NonNullable<WorkerResult['render']>, video: string, signal?: AbortSignal): string | null {
  if (signal?.aborted) return 'cancelled';
  fs.mkdirSync(path.dirname(video), { recursive: true });
  const r = spawnSync(ffmpeg, ['-y', '-v', 'error', '-framerate', String(render.fps), '-start_number', String(render.frame_start), '-i', path.join(render.folder, 'frame_%04d.png'),
    '-frames:v', String(render.frame_end - render.frame_start + 1), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', video], { windowsHide: true, encoding: 'utf8', timeout: 10 * 60_000 });
  return r.status === 0 && fs.existsSync(video) ? null : `ffmpeg could not make ${video}: ${String(r.stderr ?? '').slice(-300)}`;
}

/**
 * What the request asked for, checked against the project as it is on disk after the run (read back in a separate
 * Blender process) and against the files the run wrote. Exported for tests.
 */
export function checkRun(ops: Op[], run: WorkerResult, saved: SceneInfo | null, extra: { reimports: Record<string, SceneInfo | string>; videos: Record<string, number | string> }): Check[] {
  const checks: Check[] = [];
  const objs = new Map((saved?.objects ?? []).map((o) => [o.name, o]));
  // Deleted and made again under its name, in one go, it is there and not gone (ramen shop of 25 December 2026: thirteen false alarms).
  const last = new Map<string, 'made' | 'deleted'>();
  for (const o of ops) { if (o.op === 'delete') last.set(String(o.object), 'deleted'); else if ((o.op === 'add_object' || o.op === 'duplicate') && o.name) last.set(String(o.name), 'made'); }
  const deleted = new Set([...last].filter(([, what]) => what === 'deleted').map(([name]) => name));
  for (const o of ops) {
    if ((o.op === 'add_object' || o.op === 'duplicate') && o.name && !deleted.has(String(o.name))) {
      const hit = objs.get(String(o.name));
      checks.push({ name: `${String(o.name)} is in the saved project`, ok: Boolean(hit), ...(hit?.vertices !== undefined ? { detail: `${hit.vertices} vertices, ${hit.faces} faces` } : {}) });
    }
    if (o.op === 'delete' && deleted.has(String(o.object))) checks.push({ name: `${String(o.object)} is gone from the saved project`, ok: !objs.has(String(o.object)) });
    if (o.op === 'material' && o.object) {
      const hit = objs.get(String(o.object));
      const mats = hit?.materials ?? [];
      const want = String(o.name ?? `${String(o.object)}_material`);
      const m = mats.find((x) => x.name === want);
      checks.push({ name: `${String(o.object)} has material ${want}`, ok: Boolean(m), ...(m?.base_color ? { detail: `base colour ${m.base_color.join(', ')}` } : {}) });
      if (o.image) checks.push({ name: `${String(o.object)} carries the texture ${path.basename(String(o.image))}, packed into the project`, ok: Boolean(m?.textures?.some((t) => t.packed && t.size[0] > 0)), ...(m?.textures?.[0] ? { detail: `${m.textures[0].size.join('x')}` } : {}) });
    }
    if (o.op === 'keyframe' && o.object) {
      const hit = objs.get(/^(?:all|\*|everything|model|whole model)$/i.test(String(o.object)) ? 'ModelPivot' : String(o.object));
      checks.push({ name: `${String(o.object)} has a keyframe at frame ${Number(o.frame)}`, ok: Boolean(hit?.keyframes?.includes(Number(o.frame))) });
    }
    if (o.op === 'turntable') checks.push({ name: 'the camera moves (a keyframed pivot)', ok: Boolean(saved?.objects.some((x) => x.name.startsWith('CameraPivot') && (x.keyframes?.length ?? 0) >= 2)) });
    if (o.op === 'timeline' && saved) {
      const fps = Number(o.fps ?? 24);
      const okFps = saved.fps === fps;
      const okLen = o.seconds === undefined || Math.abs((saved.frame_end - saved.frame_start + 1) / saved.fps - Number(o.seconds)) < 0.05;
      checks.push({ name: `timeline ${o.seconds !== undefined ? `${Number(o.seconds)} s ` : ''}at ${fps} fps`, ok: okFps && okLen, detail: `frames ${saved.frame_start}-${saved.frame_end} at ${saved.fps} fps` });
    }
    if (o.op === 'render_still') {
      const f = String(o.output); const st = run.files[f] ?? run.files[path.resolve(f)];
      const exists = fs.existsSync(f);
      checks.push({ name: `render ${path.basename(f)} is on disk and not blank`, ok: exists && (st?.std ?? 0) > 0.004, detail: exists ? `${fs.statSync(f).size} bytes, brightness spread ${st?.std ?? '?'}` : 'missing' });
    }
    if (o.op === 'render_animation' && run.render) {
      const r = run.render; const want = r.frame_end - r.frame_start + 1;
      const have = fs.existsSync(r.folder) ? fs.readdirSync(r.folder).filter((n) => /^frame_\d{4}\.png$/.test(n)).length : 0;
      checks.push({ name: `${want} animation frames on disk`, ok: have >= want, detail: `${have} in ${r.folder} (${r.rendered} rendered now, ${r.kept} kept)` });
      const blank = Object.entries(run.files).filter(([k, v]) => k.startsWith(r.folder) && (v.std ?? 1) <= 0.004).map(([k]) => path.basename(k));
      checks.push({ name: 'first and last frames are not blank', ok: blank.length === 0, ...(blank.length ? { detail: `blank: ${blank.join(', ')}` } : {}) });
      if (o.video) {
        const v = extra.videos[String(o.video)];
        const seconds = want / r.fps;
        checks.push({ name: `preview video ${path.basename(String(o.video))} lasts ${seconds.toFixed(2)} s`, ok: typeof v === 'number' && Math.abs(v - seconds) < 0.2, detail: typeof v === 'number' ? `${v.toFixed(2)} s measured by ffprobe` : String(v ?? 'not made') });
      }
    }
    if (o.op === 'export' && !o.each) {
      const f = String(o.path); const back = extra.reimports[f];
      const exists = fs.existsSync(f);
      checks.push({ name: `${path.basename(f)} exported`, ok: exists && fs.statSync(f).size > 0, detail: exists ? `${fs.statSync(f).size} bytes, SHA-256 ${sha256(f).slice(0, 16)}…` : 'missing' });
      if (back !== undefined) {
        const meshes = typeof back === 'string' ? [] : back.objects.filter((x) => x.type === 'MESH');
        const sourceMeshes = (saved?.objects ?? []).filter((x) => x.type === 'MESH' && (!Array.isArray(o.objects) || (o.objects as unknown[]).includes(x.name)));
        checks.push({ name: `${path.basename(f)} reopens with its geometry`, ok: meshes.length > 0, detail: typeof back === 'string' ? back : `${meshes.length} mesh(es): ${meshes.map((m) => `${m.name} ${m.vertices} vertices`).join(', ').slice(0, 200)}` });
        const wantMats = sourceMeshes.some((m) => (m.materials ?? []).length > 0) && /\.(?:glb|gltf|fbx|obj)$/i.test(f);
        if (wantMats) checks.push({ name: `${path.basename(f)} reopens with its materials`, ok: meshes.some((m) => (m.materials ?? []).length > 0) });
        const wantTex = sourceMeshes.some((m) => (m.materials ?? []).some((x) => (x.textures ?? []).length)) && /\.(?:glb|gltf)$/i.test(f);
        if (wantTex) checks.push({ name: `${path.basename(f)} reopens with its textures`, ok: meshes.some((m) => (m.materials ?? []).some((x) => (x.textures ?? []).length)) });
      }
    }
    if (o.op === 'export' && o.each) {
      const folder = String(o.path);
      const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((n) => n.toLowerCase().endsWith(`.${String(o.format ?? 'glb').toLowerCase()}`)) : [];
      checks.push({ name: `one ${String(o.format ?? 'glb')} file per object in ${path.basename(folder)}`, ok: files.length > 0, detail: `${files.length} file(s)` });
    }
  }
  return checks;
}

/** What Blender measured in a scene: parts the camera does not show, parts that touch nothing. */
export function sceneFaults(s: SceneInfo | null): string[] {
  return [
    ...(s?.not_whole?.length ? [`NOT WHOLE IN THE PICTURE: ${s.not_whole.join(', ')}`] : []),
    ...(s?.loose?.length ? [`HANGS IN THE AIR, touches nothing: ${s.loose.join('; ')}`] : []),
    ...(s?.sunk?.length ? [`SUNK, partly inside what it should sit on: ${s.sunk.join(', ')}`] : []),
    ...(s?.covered?.length ? [`CANNOT BE SEEN, something else is before it: ${s.covered.join(', ')}`] : []),
  ];
}

/**
 * Measures a .blend that was made without blender_run. Match of 24 December 2026: Pandesh wrote its own Blender script, the ordered
 * Earth stood beside the picture, and the answer said "the Earth is big in the sky". blender_run would have told it. Null when it cannot be read.
 */
export async function measureBlend(file: string, signal?: AbortSignal, bin: string | null = findBlender()): Promise<SceneInfo | null> {
  if (!bin) return null;
  try { return (await blenderWorkerRunner(bin)({ open: file, ops: [], inspect: true, measure: true }, signal, 90_000)).scene; } catch { return null; }
}

function describeScene(s: SceneInfo | null): string {
  if (!s) return 'the scene could not be read';
  const objs = s.objects.map((o) => `${o.name} (${o.type.toLowerCase()}${o.vertices !== undefined ? `, ${o.vertices} vertices` : ''}${o.materials?.length ? `, material ${o.materials.map((m) => m.name + (m.textures?.length ? ' + texture' : '')).join('/')}` : ''}${o.keyframes?.length ? `, keyframes ${o.keyframes.slice(0, 6).join(',')}` : ''})`);
  return `${objs.length} objects: ${objs.join('; ').slice(0, 1500)}. Camera ${s.camera ?? 'none'}; frames ${s.frame_start}-${s.frame_end} at ${s.fps} fps; ${s.engine} ${s.resolution.join('x')}`;
}

interface Job { id: string; project: string; ops: Op[]; videos: string[]; status: 'running' | 'done' | 'failed' | 'gave_up'; attempts: number; startedAt: string; finishedAt?: string; detail?: string; conversation?: string }

/** What makes two ops "the same part of the request", whatever else a corrected retry changed (an "object" added, a
 *  colour fixed). Clean replay f12-s8: a failed call's keyframes came back fixed with object "all" and were still counted
 *  as dropped, because the comparison was on the object field. */
const OP_IDENTITY: Record<string, string[]> = {
  add_object: ['name'], material: ['name'], modifier: ['object', 'type'], mesh_edit: ['object', 'action'], light: ['name'],
  keyframe: ['frame'], render_still: ['output'], export: ['format'],
};
const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : JSON.stringify(v));
export function sameIntent(carried: Op, candidate: Op): boolean {
  if (carried.op !== candidate.op) return false;
  if (carried.op === 'material' && carried.object && candidate.object && norm(carried.object) === norm(candidate.object)) return true;
  return (OP_IDENTITY[carried.op] ?? []).every((f) => carried[f] == null || candidate[f] == null || norm(carried[f]) === norm(candidate[f]));
}

export interface BlenderCapabilityOptions {
  dataDir: string;
  blenderBin?: string | null;
  ffmpegBin?: string;
  ffprobeBin?: string;
  /** Tests replace the Blender process. */
  runWorker?: RunWorker;
  /** A local vision model's look at a render (one sentence); optional. */
  inspectImage?: (input: { path: string; question: string; kind?: 'screenshot' | 'generated' | 'render' | 'document' | 'video_frame' | 'image' }) => Promise<{ ok: true; text: string; model?: string } | { ok: false; reason: string }>;
}

function failure(output: string, category: string): ToolExecutionResult { return { status: 'failed', exitCode: 1, output, resultCategory: category }; }

export function createBlenderCapabilityAdapter(options: BlenderCapabilityOptions): GovernedCapabilityAdapter {
  const bin = options.blenderBin === undefined ? findBlender() : options.blenderBin;
  const runWorker = options.runWorker ?? (bin ? blenderWorkerRunner(bin) : null);
  const ffmpeg = options.ffmpegBin ?? 'ffmpeg';
  const ffprobe = options.ffprobeBin ?? 'ffprobe';
  const jobsFile = path.join(options.dataDir, 'blender-jobs.json');
  const imagesRoot = path.join(options.dataDir, 'comfyui-output');
  const readJobs = (): Job[] => { try { return JSON.parse(fs.readFileSync(jobsFile, 'utf8')) as Job[]; } catch { return []; } };
  const writeJobs = (jobs: Job[]) => { fs.mkdirSync(path.dirname(jobsFile), { recursive: true }); fs.writeFileSync(jobsFile, JSON.stringify(jobs.slice(-50), null, 1)); };
  const updateJob = (id: string, patch: Partial<Job>) => writeJobs(readJobs().map((j) => (j.id === id ? { ...j, ...patch } : j)));

  /** After a run: read the saved project back, reopen each export, assemble and measure each preview video. */
  async function verify(ops: Op[], run: WorkerResult, signal?: AbortSignal): Promise<{ saved: SceneInfo | null; checks: Check[]; videos: Record<string, number | string> }> {
    let saved: SceneInfo | null = null;
    if (run.saved) {
      try { saved = (await runWorker!({ open: run.saved, ops: [], inspect: true }, signal, 5 * 60_000)).scene; } catch { saved = null; }
    }
    const reimports: Record<string, SceneInfo | string> = {};
    for (const o of ops.filter((x) => x.op === 'export' && !x.each).slice(0, 6)) {
      const f = String(o.path);
      if (!fs.existsSync(f)) continue;
      try { const r = await runWorker!({ ops: [{ op: 'new_scene' }, { op: 'import', path: f }], inspect: true }, signal, 5 * 60_000); reimports[f] = r.ok && r.scene ? r.scene : (r.ops.find((x) => !x.ok)?.detail ?? r.error ?? 'could not reopen'); } catch (e) { reimports[f] = e instanceof Error ? e.message : String(e); }
    }
    const videos: Record<string, number | string> = {};
    for (const o of ops.filter((x) => x.op === 'render_animation' && x.video)) {
      if (!run.render) { videos[String(o.video)] = 'no frames were rendered'; continue; }
      const err = assembleVideo(ffmpeg, run.render, String(o.video), signal);
      videos[String(o.video)] = err ?? (ffprobeSeconds(ffprobe, String(o.video)) ?? 'ffprobe could not read it');
    }
    return { saved, checks: checkRun(ops, run, saved, { reimports, videos }), videos };
  }

  async function look(files: string[]): Promise<string[]> {
    if (!options.inspectImage) return [];
    const out: string[] = [];
    for (const f of files.slice(0, 2)) {
      try { const r = await options.inspectImage({ kind: 'render', path: f, question: 'Describe what this 3D render shows in one sentence: the objects, their colours and the setting.' }); if (r.ok && r.text) out.push(`${path.basename(f)} (looked at by ${r.model ?? "the local vision model"}): ${r.text.replace(/\s+/g, ' ').slice(0, 300)}`); } catch { /* optional */ }
    }
    return out;
  }

  function report(title: string, ops: Op[], run: WorkerResult, v: { saved: SceneInfo | null; checks: Check[] }, seen: string[]): ToolExecutionResult {
    const bad = v.checks.filter((c) => !c.ok);
    const renders = [...ops.filter((o) => o.op === 'render_still').map((o) => String(o.output)), ...(run.render ? [path.join(run.render.folder, `frame_${String(run.render.frame_end).padStart(4, '0')}.png`)] : [])];
    const lines = [
      `${title}: ${run.ops.length} operation(s) in Blender (Performed by: Blender, background bpy; nothing typed into a window).`,
      ...run.ops.map((o) => `${o.ok ? 'done' : 'FAILED'}: ${o.op} — ${o.detail}`),
      run.saved ? `Saved: ${run.saved}` : 'Not saved.',
      `Checked by reopening the saved project in a separate Blender: ${describeScene(v.saved)}`,
      ...v.checks.map((c) => `${c.ok ? 'OK' : 'NOT AS ASKED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`),
      ...Object.keys(run.files).filter((f) => !/frame_\d{4}\.png$/.test(f)).map((f) => `File: ${f}`),
      ...(seen.length ? seen.map((s) => `Local vision model's look: ${s}`) : renders.length ? [`NOT VERIFIED: what the renders show (technical check only: brightness spread; ${renders.map((r) => path.basename(r)).join(', ')})`] : []),
    ];
    return {
      status: 'succeeded', exitCode: 0, resultCategory: bad.length ? 'blender_not_as_asked' : 'blender_done',
      output: lines.join('\n') + (bad.length ? `\n${bad.length} check(s) did not pass: say so plainly; do not report those parts as done.` : ''),
      normalizedArguments: { project: run.saved ?? '', ops: ops.map((o) => o.op) },
      verification: { ok: true, coversObjective: bad.length === 0, checks: v.checks, ...(bad.length ? { detail: `BLENDER, NOT AS ASKED: ${bad.map((c) => c.name).join('; ')}` } : {}) },
      ...(run.saved ? { activity: { kind: 'document', title: path.basename(run.saved), path: run.saved, excerpt: describeScene(v.saved).slice(0, 400) } as never } : {}),
    };
  }

  /**
   * Parts of a request that a failed call carried stay wanted on the next call for the same project (creative run cs6c
   * 2026-12-14: a material op failed, the retry dropped every material, and the chest was saved with none). Keyed by
   * conversation and project; cleared when a call succeeds.
   */
  const carried = new Map<string, Op[]>();
  /** Projects this capability first created in a conversation (not files that were there before). */
  const madeHere = new Set<string>();
  const CARRIED_OPS = new Set(['add_object', 'material', 'modifier', 'mesh_edit', 'light', 'camera', 'keyframe', 'turntable', 'render_still', 'render_animation', 'export', 'timeline']);

  async function blenderRun(call: ModelToolCall, ctx?: ToolExecutionContext): Promise<ToolExecutionResult> {
    const a = (call.arguments ?? {}) as Record<string, unknown>;
    const cwd = ctx?.cwd ? path.resolve(ctx.cwd) : null;
    if (!cwd) return failure('select a folder first: the Blender project and its renders and exports are kept there', 'blender_no_folder');
    const rawProject = String(a.project ?? '').trim();
    if (!/\.blend$/i.test(rawProject)) return failure('project must be a .blend file name or path in the selected folder (e.g. "crate.blend")', 'invalid_arguments');
    const project = path.resolve(cwd, rawProject);
    if (resolveOpPaths([{ op: 'export', path: project }], cwd, [cwd], [])) return failure(`project ${project} is outside the selected folder ${cwd}`, 'blender_path');
    const norm = normalizeBlenderOps(Array.isArray(a.ops) ? a.ops : []);
    if ('error' in norm) return failure(`NOT DONE: ${norm.error}. Nothing ran in Blender.`, 'invalid_arguments');
    const ops = norm.ops;
    if (norm.fresh) a.new = true;
    if (!ops.length || ops.length > MAX_OPS) return failure(`give 1 to ${MAX_OPS} operations (each an object with "op")`, 'invalid_arguments');
    const unknown = ops.filter((o) => !(BLENDER_OPS as readonly string[]).includes(o.op));
    if (unknown.length) return failure(`unknown operation(s) ${unknown.map((o) => `"${o.op}"`).join(', ')}; use ${BLENDER_OPS.join(', ')}`, 'invalid_arguments');
    // A bare file name sits beside the project (creative run cs8c: project "blender-s6/chest.blend" with video "preview.mp4" put
    // the video in the folder root, not in blender-s6 as asked). A name with a folder in it stays relative to the selected folder.
    const projectDir = path.dirname(project);
    // A video nobody named goes beside the frames the person pointed at (clean replay f12-s11: frames into blender-s11/frames,
    // the unnamed video landed in the project's folder blender-s6 and replaced the preview made there earlier).
    for (const o of ops) {
      if (o.op !== 'render_animation' || !o.videoDefaulted) continue;
      delete o.videoDefaulted;
      const dir = typeof o.output_dir === 'string' ? o.output_dir.trim() : '';
      if (/[\\/]/.test(dir)) o.video = path.join(path.dirname(dir), String(o.video));
    }
    for (const o of ops) for (const field of PATH_FIELDS[o.op] ?? []) {
      const v = o[field];
      if (typeof v !== 'string' || !v.trim() || /[\\/]/.test(v) || path.isAbsolute(v)) continue;
      o[field] = v.trim().toLowerCase() === path.basename(projectDir).toLowerCase() ? projectDir : path.join(projectDir, v.trim());
    }
    const badPath = resolveOpPaths(ops, cwd, [cwd], [imagesRoot]);
    if (badPath) return failure(badPath, 'blender_path');
    const carryKey = `${ctx?.correlationId ?? 'default'}|${project.toLowerCase()}`;
    const before = carried.get(carryKey) ?? [];
    const present = (o: Op) => ops.some((n) => sameIntent(o, n));
    const dropped = before.filter((o) => !present(o));
    if (dropped.length && a.drop !== true) {
      return failure(`NOT DONE: the earlier call for ${path.basename(project)} also asked for ${dropped.map((o) => `${o.op} ${String(o.object ?? o.name ?? o.kind ?? '')}`.trim()).join(', ')}, and this call leaves ${dropped.length === 1 ? 'it' : 'them'} out. Fix what failed instead of dropping it: put ${dropped.length === 1 ? 'it' : 'them'} back (e.g. ${JSON.stringify(dropped[0]).slice(0, 200)}). If the person no longer wants ${dropped.length === 1 ? 'it' : 'them'}, pass drop: true. Nothing ran in Blender.`, 'blender_dropped_ops');
    }
    // A project that exists only because a failed call in this conversation saved it early may be started over (cs6e).
    const madeHereKey = `${ctx?.correlationId ?? 'default'}|${project.toLowerCase()}`;
    // "Open" written as new_scene (creative run cs8e: new_scene + new: true on chest.blend, then transforms and keyframes on
    // its objects): on an existing project, a call that adds nothing (no add_object / import) never empties it.
    if (fs.existsSync(project) && ops.some((o) => o.op === 'new_scene') && !ops.some((o) => o.op === 'add_object' || o.op === 'import')) {
      for (let i = ops.length - 1; i >= 0; i--) if (ops[i].op === 'new_scene') ops.splice(i, 1);
      a.new = false;
    }
    const fresh = a.new === true || !fs.existsSync(project) || (madeHere.has(madeHereKey) && ops[0]?.op === 'new_scene');
    if (!fresh && ops[0]?.op === 'new_scene') return failure(`${path.basename(project)} already exists and new_scene would empty it; use another project name, or new: true to start it over (the old file is kept as ${path.basename(project)}1)`, 'invalid_arguments');
    if (!fs.existsSync(project)) madeHere.add(madeHereKey);
    const renders = ops.filter((o) => o.op === 'render_animation');
    const jobId = renders.length ? `bj_${Date.now().toString(36)}` : null;
    if (jobId) writeJobs([...readJobs(), { id: jobId, project, ops: ops.filter((o) => o.op === 'render_animation' || o.op === 'render_settings' || o.op === 'timeline'), videos: renders.map((o) => String(o.video ?? '')).filter(Boolean), status: 'running', attempts: 1, startedAt: new Date().toISOString(), conversation: ctx?.correlationId ?? 'default' }]);
    let run: WorkerResult;
    try {
      run = await runWorker!({ open: fresh ? null : project, ops: fresh && ops[0]?.op !== 'new_scene' ? [{ op: 'new_scene' }, ...ops] : ops, save: project, inspect: true }, ctx?.signal);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (jobId) updateJob(jobId, { status: msg === 'cancelled' ? 'running' : 'failed', detail: msg });
      return failure(msg === 'cancelled' ? `stopped by the user${jobId ? '; the frames already rendered are kept, and blender_resume_jobs finishes the render later' : ''}` : `Blender failed: ${msg}`, msg === 'cancelled' ? 'cancelled' : 'blender_failed');
    }
    if (!run.ok) {
      // The op that failed is not carried itself (it may be the wrong way to do it, cs8e's export to webm); the rest of the call is.
      const sent = fresh && ops[0]?.op !== 'new_scene' ? [{ op: 'new_scene' } as Op, ...ops] : ops;
      const failedAt = run.ops.findIndex((x) => !x.ok);
      const failedOp = failedAt >= 0 ? sent[failedAt] : undefined;
      carried.set(carryKey, [...ops.filter((o) => CARRIED_OPS.has(o.op) && o !== failedOp), ...before.filter((o) => !present(o))]);
      if (jobId) updateJob(jobId, { status: 'failed', detail: run.error ?? run.ops.find((o) => !o.ok)?.detail });
      const failed = run.ops.find((o) => !o.ok);
      return failure(`NOT DONE: ${failed ? `${failed.op} failed — ${failed.detail}${failedOp ? ` (in ${JSON.stringify(failedOp).slice(0, 200)})` : ''}` : run.error}. ${run.ops.filter((o) => o.ok).length} operation(s) before it ran${run.saved ? `; the project was saved before the failing step at ${run.saved}` : '; nothing was saved'}. Fix that operation and call blender_run again.`, 'blender_op_failed');
    }
    carried.delete(carryKey);
    const v = await verify(ops, run, ctx?.signal);
    if (jobId) updateJob(jobId, { status: 'done', finishedAt: new Date().toISOString() });
    const stills = ops.filter((o) => o.op === 'render_still').map((o) => String(o.output)).filter((f) => fs.existsSync(f));
    const lastFrame = run.render ? path.join(run.render.folder, `frame_${String(run.render.frame_end).padStart(4, '0')}.png`) : null;
    const seen = await look([...stills, ...(lastFrame && fs.existsSync(lastFrame) ? [lastFrame] : [])]);
    const done = report(fresh ? 'Created' : 'Changed', ops, run, v, seen);
    // Said where it can still be put right: the wizard's desk of 25 December 2026 was black on 71 of 100 points and was handed over that way.
    const dark = stills.map((f) => ({ f, dim: dimPicture(f) })).find((x) => x.dim);
    const lamps = (run.scene?.objects ?? []).filter((o) => o.type.toLowerCase() === 'light').map((o) => o.name).slice(0, 6);
    return dark ? { ...done, output: `${done.output}\nMEASURED in ${path.basename(dark.f)}: ${dark.dim}. Put this right in one blender_run: world {color: "#1c2a4a", strength: 0.5 to 1} gives the room a soft light, light {name: "<a lamp that is there>", energy: three to six times as much} changes that lamp${lamps.length ? ` (there are ${lamps.join(', ')})` : ''}, then render_still again.` } : done;
  }

  async function blenderInspect(call: ModelToolCall, ctx?: ToolExecutionContext): Promise<ToolExecutionResult> {
    const raw = String((call.arguments as Record<string, unknown>)?.file ?? '').trim();
    if (!raw) return failure('give the file to inspect (.blend, .glb, .gltf, .obj, .fbx or .stl)', 'invalid_arguments');
    const file = path.resolve(ctx?.cwd ?? process.cwd(), raw);
    if (!fs.existsSync(file)) return failure(`${file} does not exist`, 'blender_file_missing');
    const ext = path.extname(file).toLowerCase();
    if (!['.blend', '.glb', '.gltf', '.obj', '.fbx', '.stl'].includes(ext)) return failure(`cannot inspect ${ext} files`, 'invalid_arguments');
    try {
      const r = await runWorker!(ext === '.blend' ? { open: file, ops: [], inspect: true, measure: true } : { ops: [{ op: 'new_scene' }, { op: 'import', path: file }], inspect: true }, ctx?.signal, 5 * 60_000);
      if (!r.ok || !r.scene) return failure(`could not read ${file}: ${r.ops.find((o) => !o.ok)?.detail ?? r.error}`, 'blender_failed');
      return { status: 'succeeded', exitCode: 0, resultCategory: 'blender_inspected', output: `${path.basename(file)} (${fs.statSync(file).size} bytes), read by Blender: ${sceneFaults(r.scene).map((f) => `${f}. `).join('')}${describeScene(r.scene)}\n${JSON.stringify(r.scene.objects).slice(0, 3000)}` };
    } catch (e) { return failure(`Blender failed: ${e instanceof Error ? e.message : String(e)}`, 'blender_failed'); }
  }

  const _ctxConv = (_c: ModelToolCall, ctx?: ToolExecutionContext) => ctx?.correlationId ?? 'default';
  async function resumeJobs(_call: ModelToolCall, ctx?: ToolExecutionContext): Promise<ToolExecutionResult> {
    // Only renders that were interrupted (stopped, crashed, a restart) are resumed, this conversation's when it has any (creative
    // run cs11c: jobs that had failed on a bad op in other projects were run again too). A failed job failed for a reason.
    const interrupted = readJobs().filter((j) => j.status === 'running');
    const mine = interrupted.filter((j) => j.conversation === (_ctxConv(_call, ctx)));
    const open = mine.length ? mine : interrupted.filter((j) => !j.conversation);
    if (!open.length) return { status: 'succeeded', exitCode: 0, resultCategory: 'blender_no_jobs', output: 'No unfinished Blender render on record.' };
    const lines: string[] = []; const allChecks: Check[] = [];
    for (const j of open) {
      if (j.attempts >= 3) { updateJob(j.id, { status: 'gave_up', detail: 'three attempts' }); lines.push(`${j.id}: gave up after three attempts (${j.detail ?? ''})`); continue; }
      if (!fs.existsSync(j.project)) { updateJob(j.id, { status: 'gave_up', detail: 'project missing' }); lines.push(`${j.id}: ${j.project} no longer exists`); continue; }
      updateJob(j.id, { attempts: j.attempts + 1, status: 'running' });
      try {
        const run = await runWorker!({ open: j.project, ops: j.ops, inspect: true }, ctx?.signal);
        if (!run.ok) { updateJob(j.id, { status: 'failed', detail: run.error ?? run.ops.find((o) => !o.ok)?.detail }); lines.push(`${j.id}: still failing — ${run.ops.find((o) => !o.ok)?.detail ?? run.error}`); continue; }
        const v = await verify(j.ops, { ...run, saved: null }, ctx?.signal);
        allChecks.push(...v.checks);
        updateJob(j.id, { status: v.checks.every((c) => c.ok) ? 'done' : 'failed', finishedAt: new Date().toISOString() });
        lines.push(`${j.id} (${path.basename(j.project)}): ${run.render ? `${run.render.rendered} frames rendered now, ${run.render.kept} kept from before` : 'rendered'}`, ...v.checks.map((c) => `${c.ok ? 'OK' : 'NOT AS ASKED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        updateJob(j.id, { status: msg === 'cancelled' ? 'running' : 'failed', detail: msg });
        lines.push(`${j.id}: ${msg}`);
        if (msg === 'cancelled') break;
      }
    }
    const bad = allChecks.filter((c) => !c.ok);
    return { status: 'succeeded', exitCode: 0, resultCategory: 'blender_resumed', output: lines.join('\n'), ...(allChecks.length ? { verification: { ok: true, coversObjective: bad.length === 0, checks: allChecks, ...(bad.length ? { detail: `BLENDER, NOT AS ASKED: ${bad.map((c) => c.name).join('; ')}` } : {}) } } : {}) };
  }

  const opDoc = 'Operations, in order (each an object with "op"): new_scene; add_object {kind: cube|sphere|ico_sphere|cylinder|cone|pyramid|roof|torus|plane|monkey|text|empty|lathe|shape|tube, name, size, location [x,y,z], rotation [deg x,y,z], scale, text, material: {name, color, roughness, metallic, emission, emission_strength, glass: true} (its look, given here in the same op)}. Three kinds make every form that is no plain ball or box, in one piece: lathe {profile: [[radius, z], ...] from bottom to top, wall} = turned round the z axis, for a bottle, vase, cup, lamp, bell, hat, plate or wheel (wall makes it hollow; the line through the points is soft, smooth: false keeps the corners); shape {outline: [[x, y], ...], thickness} = a flat outline with a thickness, for a sail, star, heart, leaf, wing, flag or the side of a boat; tube {points: [[x, y, z], ...], radius, end_radius} = a round rod along points, for a rope, handle, branch, tail, whisker or railing. A bottle that lies is turned with rotation. (every shape is placed by its middle, these three by the zero point of their own numbers; only "roof", a gable roof with its ridge along x, is placed by the middle of its underside, so its z is the top of the walls; size is the whole width, so a sphere of size 1 is 1 across and not 2, and scale multiplies it; the result says how big each thing became and from which height to which; round shapes are shaded smooth; add on: "<object>" to put it exactly on the surface of that object, at the point nearest to location: a flat thing lies flat on it, anything else points straight out with its z axis unless you give a rotation. Use it for dots on a cap, windows and doors on a round wall, eyes on a head, trees on a hill); transform {object, location, rotation, scale, on} (object "all" moves the whole model); duplicate {object, name, location, on}; delete {object}; parent {object (or "all"), parent}; modifier {object, type: bevel|subdivision|array|decimate|solidify|mirror|wireframe|smooth|displace, width, segments, levels, count, offset, ratio, thickness, apply (default true)}; mesh_edit {object, action: subdivide|bevel|extrude_top|triangulate|merge_by_distance|recalc_normals|shade_smooth|shade_flat, amount, cuts}; material {object, or objects: [names] to give several things the same one in one op, name, color (name, #rrggbb or [r,g,b]), roughness, metallic, emission (the colour it glows in), emission_strength, glass (true = clear glass that one sees through; ior, transmission, alpha for more), image (texture file: a picture in the folder or one Pandesh generated)}; light {kind: sun|point|area|spot, name, location, energy, color, look_at} (the name of a lamp that is there changes that lamp); camera {location, look_at (object name or [x,y,z]), lens}; world {color, strength}; timeline {fps, seconds | frame_start, frame_end}; keyframe {object (or "all" for the whole model), frame, location, rotation, scale} (to turn a model a full circle: keyframe "all" rotation [0,0,0] at the first frame and [0,0,360] at the last); turntable {object, radius, height, turns} (camera circles the object over the timeline); render_settings {width, height, engine: eevee|cycles|workbench, samples} (leave engine out: Pandesh then takes the one with real light and glass when this PC can do it in seconds); render_still {output: "name.png", frame}; render_animation {output_dir: "frames", video: "preview.mp4"} (frame by frame; frames already on disk are kept, so a rerun resumes); export {format: glb|gltf|obj|fbx|stl, path, objects?: [names], each?: true (one file per object into the folder "path")}; import {path}.';
  return {
    id: 'blender',
    definitions: () => [
      {
        name: 'blender_run',
        description: `Make or change a 3D project in Blender (headless, through its Python API) and save it in the selected folder: original objects, mesh edits, materials and image textures, lights, camera, keyframe animation, renders (still or animation + preview video) and exports (GLB, glTF, OBJ, FBX, STL). The project is saved before renders/exports run; then Pandesh reopens the saved .blend and every exported file in a separate Blender and checks each requested object, material, texture, keyframe, frame count, video length and export; the result lists those checks. An existing project is opened and changed (follow-ups like "make it red", "add a light"); Blender keeps the previous version as <name>.blend1. ${opDoc} No Blender window appears: when the user asked to open or see Blender, afterwards open the saved .blend with 'open_local_file' so Blender shows it. Asks the user first.`,
        parameters: { type: 'object', properties: { project: { type: 'string', description: 'The .blend file in the selected folder, e.g. "crate.blend". Opened when it exists.' }, ops: { type: 'array', items: { type: 'object' }, description: 'The operations, in order.' }, new: { type: 'boolean', description: 'true to start the project over even if the file exists.' }, drop: { type: 'boolean', description: 'true only when the person no longer wants parts an earlier failed call asked for.' } }, required: ['project', 'ops'] },
      },
      {
        name: 'blender_inspect',
        description: 'Read a 3D file with Blender and report what is in it: objects, vertex/face counts, materials and textures, keyframes, camera, frame range and render settings. .blend, .glb, .gltf, .obj, .fbx or .stl. Read-only, no card.',
        parameters: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
      },
      {
        name: 'blender_resume_jobs',
        description: 'Finish Blender animation renders that were interrupted (stopped, crashed, or Pandesh restarted): frames already on disk are kept, the rest are rendered, the preview video is assembled and its length checked. Asks the user first.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    ],
    classify: (toolName) => (toolName === 'blender_inspect' ? 'read_only' : 'consequential'),
    health: () => (runWorker ? { state: 'available', checkedAt: new Date().toISOString() } : { state: 'unavailable', reason: 'Blender is not installed (set KARKEDIKHA_BLENDER_BIN to blender.exe)', checkedAt: new Date().toISOString() }),
    run: async (call, ctx) => {
      if (!runWorker) return failure('Blender is not installed on this PC (set KARKEDIKHA_BLENDER_BIN to blender.exe)', 'blender_unavailable');
      switch (call.name) {
        case 'blender_run': return blenderRun(call, ctx);
        case 'blender_inspect': return blenderInspect(call, ctx);
        case 'blender_resume_jobs': return resumeJobs(call, ctx);
        default: return failure(`unknown tool '${call.name}'`, 'invalid_arguments');
      }
    },
  };
}
