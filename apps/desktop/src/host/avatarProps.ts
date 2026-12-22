/**
 * The pandas' props (a star wand, a torch, a lantern, ...): each a small GLB held in the paw, plus skeleton-only clips made for it.
 * Like the pandas themselves they are private files outside the repo: `<avatar folder's parent>\props\props.json` says where each
 * prop sits in the hand and which effects belong to which moment of a clip.
 *
 * The window names a panda by its two digits and never gets a path. A file is read only when props.json names it AND the name has
 * the lineup's own shape for that very panda; everything handed over is checked here, so a broken or odd props.json means a
 * panda without a prop, never an error.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { avatarRoot } from './avatarLibrary';

/** The live props are about 0.5 MB and the clip files under 1 MB; the 4K masters (up to 9 MB) are never sent to a window. */
export const MAX_PROP_BYTES = 4 * 1024 * 1024;
const MAX_SPEC_BYTES = 256 * 1024;

/** What the engine needs from props.json (renderer: stage/engine/pandaProps.ts and propEffects.ts read exactly this). */
export interface AvatarPropSpec {
  id: string;
  prop: string;
  bone: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
  scale: number;
  signature?: string;
  spin?: unknown;
  motion?: unknown;
  fx?: unknown;
}
export interface AvatarProp { spec: AvatarPropSpec; prop: Uint8Array; clips: Uint8Array | null }

const numbers = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 100) ? (v as number[]) : null);

export function propsRoot(root = avatarRoot()): string { return path.join(path.dirname(root), 'props'); }

/** Reads one file of the props folder, or null: missing, a link, empty or too large. */
async function readChecked(folder: string, rel: string, max: number): Promise<Buffer | null> {
  try {
    const file = path.join(folder, rel);
    // The folder on the way and the file itself: a link could lead anywhere, so neither is followed.
    for (const p of [path.dirname(file), file]) if ((await fs.promises.lstat(p)).isSymbolicLink()) return null;
    const st = await fs.promises.stat(file);
    if (!st.isFile() || st.size <= 0 || st.size > max) return null;
    const buf = await fs.promises.readFile(file);
    return buf.byteLength > max ? null : buf;
  } catch { return null; }
}
const bytesOf = (b: Buffer): Uint8Array => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** The checked spec and the two file names of one panda's prop, or null when props.json has nothing usable for it. */
export function parseProp(json: unknown, id: string): { spec: AvatarPropSpec; propFile: string; clipsFile: string | null } | null {
  const all = (json as { props?: Record<string, unknown> } | null)?.props;
  const e = all && typeof all === 'object' && Object.prototype.hasOwnProperty.call(all, id) ? (all[id] as Record<string, any> | null) : null;
  if (!e || typeof e !== 'object') return null;
  const position = numbers(e.position, 3); const rotation = numbers(e.rotation, 4);
  const scale = e.scale;
  if (!position || !rotation || typeof scale !== 'number' || !(scale > 0 && scale < 100)) return null;
  if (typeof e.bone !== 'string' || !/^mixamorig:?(?:Left|Right)Hand$/.test(e.bone)) return null;
  const propFile = e.live?.file; const clipsFile = e.clips?.file;
  if (typeof propFile !== 'string' || !new RegExp(`^live/Pandesh-${id}-[a-z-]+\\.glb$`).test(propFile)) return null;
  const spec: AvatarPropSpec = {
    id, prop: typeof e.prop === 'string' ? e.prop.slice(0, 60) : '', bone: e.bone,
    position: position as AvatarPropSpec['position'], rotation: rotation as AvatarPropSpec['rotation'], scale,
    ...(typeof e.signature === 'string' && /^sig_[a-z_]+$/.test(e.signature) ? { signature: e.signature } : {}),
    ...(Array.isArray(e.spin) ? { spin: e.spin } : {}),
    ...(e.motion && typeof e.motion === 'object' ? { motion: e.motion } : {}),
    ...(e.fx && typeof e.fx === 'object' ? { fx: e.fx } : {}),
  };
  return { spec, propFile, clipsFile: clipsFile === `anim/Pandesh-${id}-prop-clips.glb` ? clipsFile : null };
}

/** One panda's prop, or null when there is none (the panda is then shown as before). */
export async function readAvatarProp(id: unknown, root = avatarRoot()): Promise<AvatarProp | null> {
  if (typeof id !== 'string' || !/^\d{2}$/.test(id)) return null;
  const folder = propsRoot(root);
  const raw = await readChecked(folder, 'props.json', MAX_SPEC_BYTES);
  if (!raw) return null;
  let json: unknown;
  try { json = JSON.parse(raw.toString('utf8')); } catch { return null; }
  const p = parseProp(json, id);
  if (!p) return null;
  const [prop, clips] = await Promise.all([readChecked(folder, p.propFile, MAX_PROP_BYTES), p.clipsFile ? readChecked(folder, p.clipsFile, MAX_PROP_BYTES) : null]);
  return prop ? { spec: p.spec, prop: bytesOf(prop), clips: clips ? bytesOf(clips) : null } : null;
}
