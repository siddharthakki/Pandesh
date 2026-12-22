/**
 * The panda avatars (owner's character lineup #21-#30): rigged, animated GLB files kept OUTSIDE the repo, in the owner's
 * private folder. The host finds them and hands their bytes to the window; the window never gets a path, and only
 * files whose name matches the lineup's naming are ever read (no general file reader over IPC).
 *
 * Folder: PANDESH_AVATAR_DIR, else %USERPROFILE%\PandeshPrivate\avatar\pandesh-21 (searched up to three levels deep, so
 * v5\ and v6\glb\ are both found, and pandas added later with the same naming appear without a change here).
 *
 * All file work is asynchronous: these run on the host's main thread, which must stay responsive while a model of
 * tens of MB is read.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * `Pandesh-21-H35-rigged-allanims.glb`, `Pandesh-22-rigged-core20.glb`: lineup number, then the clip set.
 * `Pandesh-21-H35-companion.glb`: the desktop companion's own model (all 97 clips, small WebP textures; tools/build_companion_full.mjs).
 * `Pandesh-21-H35-companion-wand.glb`: the same plus the four Magic Wand clips and a wand (scripts/avatar/wand_clips.py); preferred when present.
 */
const AVATAR_FILE = /^Pandesh-(\d{2})-(?:[A-Za-z]\d+-)?(?:rigged-(allanims|core20)|(companion)(-wand)?)\.glb$/i;
const MAX_DEPTH = 3;
/** The biggest file read. The lineup's models are 10-25 MB (#21 with all 97 clips is about 24 MB). */
export const MAX_AVATAR_BYTES = 64 * 1024 * 1024;

export interface AvatarEntry {
  /** The lineup number, "21". */
  id: string;
  label: string;
  /** allanims (about 96 clips) or core20 (20 clips). */
  clipSet: 'allanims' | 'core20';
  bytes: number;
}
interface Found extends Omit<AvatarEntry, 'clipSet'> { clipSet: AvatarEntry['clipSet'] | 'companion'; file: string; mtimeMs: number; wand?: boolean }

export function avatarRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const configured = env.PANDESH_AVATAR_DIR?.trim();
  if (configured) return path.resolve(configured);
  const own = path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21');
  // Every other PC: panda #21 ships with the installed app (package-portable.mjs), so nobody meets a stand-in.
  const shipped = env.KARKEDIKHA_DESKTOP_PRODUCT_ROOT?.trim() ? path.join(path.resolve(env.KARKEDIKHA_DESKTOP_PRODUCT_ROOT.trim()), 'panda', 'avatars') : null;
  return shipped && !fs.existsSync(own) && fs.existsSync(shipped) ? shipped : own;
}

async function scan(root: string): Promise<Found[]> {
  const found: Found[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      // Links are not followed: a junction could lead anywhere.
      if (e.isDirectory() && !e.isSymbolicLink()) { if (depth < MAX_DEPTH) await walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      const m = AVATAR_FILE.exec(e.name);
      if (!m) continue;
      try {
        const st = await fs.promises.stat(full);
        if (st.size <= 0 || st.size > MAX_AVATAR_BYTES) continue;
        const clipSet = (m[3] ? 'companion' : m[2]!.toLowerCase()) as Found['clipSet'];
        found.push({ id: m[1], label: `Panda #${m[1]}`, clipSet, bytes: st.size, file: full, mtimeMs: st.mtimeMs, ...(m[4] ? { wand: true } : {}) });
      } catch { /* vanished meanwhile */ }
    }
  };
  await walk(root, 0);
  return found;
}

/** Which model a surface wants: the Stage the richest, the desktop companion its own trimmed one. */
export type AvatarPurpose = 'stage' | 'companion';
const RANK: Record<AvatarPurpose, Record<Found['clipSet'], number>> = {
  stage: { allanims: 2, core20: 1, companion: -1 },
  companion: { companion: 3, allanims: 2, core20: 1 },
};

/** One file per panda for that purpose: the best clip set first, then the newest. A rank below 0 is never chosen. */
function best(found: Found[], purpose: AvatarPurpose = 'stage'): Map<string, Found> {
  const byId = new Map<string, Found>();
  // The companion's own model with the wand clips (-wand) beats the same model without them.
  const rank = (x: Found) => RANK[purpose][x.clipSet] + (x.wand && purpose === 'companion' ? 0.5 : 0);
  for (const f of found) {
    if (rank(f) < 0) continue;
    const cur = byId.get(f.id);
    if (!cur) { byId.set(f.id, f); continue; }
    if (rank(f) > rank(cur) || (rank(f) === rank(cur) && f.mtimeMs > cur.mtimeMs)) byId.set(f.id, f);
  }
  return byId;
}

export async function listAvatars(root = avatarRoot()): Promise<AvatarEntry[]> {
  return [...best(await scan(root)).values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, label, clipSet, bytes }) => ({ id, label, clipSet: clipSet as AvatarEntry['clipSet'], bytes }));
}

/** The GLB bytes of one panda, or null when there is no such panda. The id is checked, never joined into a path. */
export async function readAvatar(id: unknown, root = avatarRoot(), purpose: unknown = 'stage'): Promise<Uint8Array | null> {
  if (typeof id !== 'string' || !/^\d{2}$/.test(id)) return null;
  const hit = best(await scan(root), purpose === 'companion' ? 'companion' : 'stage').get(id);
  if (!hit) return null;
  const buf = await fs.promises.readFile(hit.file);
  // The file may have grown since the scan: the cap holds for what was actually read.
  if (buf.byteLength > MAX_AVATAR_BYTES) return null;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Whether a model the desktop companion can use exists (its own file, or any model of #21). */
export async function hasCompanionAvatar(root = avatarRoot()): Promise<boolean> {
  return best(await scan(root), 'companion').has('21');
}

/** A role portrait (Living Desktop capsules): `Pandesh-NN-portrait.png`, cropped from the owner's kit sheet, kept private. */
const PORTRAIT_FILE = /^Pandesh-(\d{2})-portrait\.png$/i;
export const MAX_PORTRAIT_BYTES = 512 * 1024;
const portraitCache = new Map<string, string | null>();
/** The portrait as a data URL, or null. Only lineup-named PNG files under the avatar folder are ever read. */
export async function readPortrait(id: unknown, root = avatarRoot()): Promise<string | null> {
  if (typeof id !== 'string' || !/^(?:2\d|30)$/.test(id)) return null;
  if (portraitCache.has(id)) return portraitCache.get(id)!;
  let hit: string | null = null;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (hit) return;
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) { if (depth < MAX_DEPTH) await walk(full, depth + 1); continue; }
      const m = PORTRAIT_FILE.exec(e.name);
      if (e.isFile() && m && m[1] === id) { hit = full; return; }
    }
  };
  await walk(root, 0);
  let url: string | null = null;
  if (hit) {
    try { const st = await fs.promises.stat(hit); if (st.size > 0 && st.size <= MAX_PORTRAIT_BYTES) url = `data:image/png;base64,${(await fs.promises.readFile(hit)).toString('base64')}`; } catch { url = null; }
  }
  portraitCache.set(id, url);
  return url;
}
