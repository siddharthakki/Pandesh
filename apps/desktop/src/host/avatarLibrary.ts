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

/** `Pandesh-21-H35-rigged-allanims.glb`, `Pandesh-22-rigged-core20.glb`: lineup number, then the clip set. */
const AVATAR_FILE = /^Pandesh-(\d{2})-(?:[A-Za-z]\d+-)?rigged-(allanims|core20)\.glb$/i;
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
interface Found extends AvatarEntry { file: string; mtimeMs: number }

export function avatarRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const configured = env.PANDESH_AVATAR_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21');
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
        const clipSet = m[2].toLowerCase() as Found['clipSet'];
        found.push({ id: m[1], label: `Panda #${m[1]}`, clipSet, bytes: st.size, file: full, mtimeMs: st.mtimeMs });
      } catch { /* vanished meanwhile */ }
    }
  };
  await walk(root, 0);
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

export async function listAvatars(root = avatarRoot()): Promise<AvatarEntry[]> {
  return [...best(await scan(root)).values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, label, clipSet, bytes }) => ({ id, label, clipSet, bytes }));
}

/** The GLB bytes of one panda, or null when there is no such panda. The id is checked, never joined into a path. */
export async function readAvatar(id: unknown, root = avatarRoot()): Promise<Uint8Array | null> {
  if (typeof id !== 'string' || !/^\d{2}$/.test(id)) return null;
  const hit = best(await scan(root)).get(id);
  if (!hit) return null;
  const buf = await fs.promises.readFile(hit.file);
  // The file may have grown since the scan: the cap holds for what was actually read.
  if (buf.byteLength > MAX_AVATAR_BYTES) return null;
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}
