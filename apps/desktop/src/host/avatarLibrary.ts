/**
 * The panda avatars (owner's character lineup #21-#30): rigged, animated GLB files kept OUTSIDE the repo, in the owner's
 * private folder. The host finds them and hands their bytes to the window; the window never gets a path, and only
 * files whose name matches the lineup's naming are ever read (no general file reader over IPC).
 *
 * Folder: PANDESH_AVATAR_DIR, else %USERPROFILE%\PandeshPrivate\avatar\pandesh-21 (searched up to three levels deep, so
 * v5\ and v6\glb\ are both found, and pandas added later with the same naming appear without a change here).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** `Pandesh-21-H35-rigged-allanims.glb`, `Pandesh-22-rigged-core20.glb`: lineup number, then the clip set. */
const AVATAR_FILE = /^Pandesh-(\d{2})-(?:[A-Za-z]\d+-)?rigged-(allanims|core20)\.glb$/i;
const MAX_DEPTH = 3;
/** The biggest file read (the #21 all-clips model is about 40 MB). */
export const MAX_AVATAR_BYTES = 200 * 1024 * 1024;

export interface AvatarEntry {
  /** The lineup number, "21". */
  id: string;
  label: string;
  /** allanims (about 96 clips) or core20 (20 clips). */
  clipSet: 'allanims' | 'core20';
  bytes: number;
}
interface Found extends AvatarEntry { file: string; mtimeMs: number }

export function avatarRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const configured = env.PANDESH_AVATAR_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21');
}

function scan(root: string): Found[] {
  const found: Found[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      // Links are not followed: a junction could lead anywhere.
      if (e.isDirectory() && !e.isSymbolicLink()) { if (depth < MAX_DEPTH) walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      const m = AVATAR_FILE.exec(e.name);
      if (!m) continue;
      try {
        const st = fs.statSync(full);
        if (st.size <= 0 || st.size > MAX_AVATAR_BYTES) continue;
        const clipSet = m[2].toLowerCase() as Found['clipSet'];
        found.push({ id: m[1], label: `Panda #${m[1]}`, clipSet, bytes: st.size, file: full, mtimeMs: st.mtimeMs });
      } catch { /* vanished meanwhile */ }
    }
  };
  walk(root, 0);
  return found;
}

/** One file per panda: the all-clips model before the core set, then the newest. */
function best(found: Found[]): Map<string, Found> {
  const byId = new Map<string, Found>();
  for (const f of found) {
    const cur = byId.get(f.id);
    if (!cur) { byId.set(f.id, f); continue; }
    const rank = (x: Found) => (x.clipSet === 'allanims' ? 1 : 0);
    if (rank(f) > rank(cur) || (rank(f) === rank(cur) && f.mtimeMs > cur.mtimeMs)) byId.set(f.id, f);
  }
  return byId;
}

export function listAvatars(root = avatarRoot()): AvatarEntry[] {
  return [...best(scan(root)).values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, label, clipSet, bytes }) => ({ id, label, clipSet, bytes }));
}

/** The GLB bytes of one panda, or null when there is no such panda. The id is checked, never joined into a path. */
export function readAvatar(id: unknown, root = avatarRoot()): Uint8Array | null {
  if (typeof id !== 'string' || !/^\d{2}$/.test(id)) return null;
  const hit = best(scan(root)).get(id);
  if (!hit) return null;
  const buf = fs.readFileSync(hit.file);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}
