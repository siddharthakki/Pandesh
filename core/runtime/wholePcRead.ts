/**
 * Owner 2026-12-18 (memory: general-chat-whole-pc): with local models, Pandesh may READ the whole PC - search, read, list,
 * open and preview - with or without a chosen folder. A folder only scopes writes. This is read-only: writing, moving,
 * deleting and running keep their own authorization (isPathAuthorized, approval cards).
 *
 * Never readable here, whatever the folder: secrets and system areas. Windows itself, ProgramData, the app-data
 * folders (browser profiles, tokens, Pandesh's own data), other people's profiles, dot-folders in the home folder
 * (.ssh, .aws, .claude, ...), recycle bins and volume information, Pandesh's data folder, and credential files.
 * Only absolute paths on a drive letter (no network shares).
 */
import * as path from 'node:path';

const TOKEN_FILE = /(?:^|[\\/])(?:core\.db(?:-wal|-shm)?|core\.token|host\.token|[^\\/]*\.credential\.bin|[^\\/]*\.token)$/i;
const SYSTEM_DIR_NAMES = /^(?:\$recycle\.bin|system volume information|recovery|config\.msi)$/i;

export interface WholePcEnv {
  SystemRoot?: string; ProgramData?: string; APPDATA?: string; LOCALAPPDATA?: string; USERPROFILE?: string;
  /** Pandesh's own data folder, when Core knows it. */
  KARKEDIKHA_DESKTOP_DATA_DIR?: string;
}

const inside = (p: string, root: string | undefined): boolean => {
  if (!root) return false;
  const r = path.relative(path.resolve(root).toLowerCase(), p.toLowerCase());
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

/** Whether `target` may be READ under the whole-PC rule. `isCredential` is the store's own credential-file check. */
export function wholePcReadable(target: string, env: WholePcEnv = process.env as WholePcEnv, isCredential: (p: string) => boolean = () => false): boolean {
  const raw = String(target ?? '').trim();
  if (!/^[A-Za-z]:[\\/]/.test(raw)) return false; // a drive letter only: no relative paths, no \\server shares
  const p = path.win32.resolve(raw);
  if (isCredential(p) || TOKEN_FILE.test(p)) return false;
  for (const root of [env.SystemRoot ?? 'C:\\Windows', env.ProgramData ?? 'C:\\ProgramData', env.APPDATA, env.LOCALAPPDATA, env.KARKEDIKHA_DESKTOP_DATA_DIR]) {
    if (inside(p, root)) return false;
  }
  const parts = p.split(/[\\/]+/).filter(Boolean);
  if (parts.slice(1).some((seg) => SYSTEM_DIR_NAMES.test(seg))) return false;
  const home = env.USERPROFILE ? path.win32.resolve(env.USERPROFILE) : null;
  if (home) {
    const usersDir = path.win32.dirname(home);
    // Another person's profile on this PC is theirs.
    if (inside(p, usersDir) && !inside(p, home) && p.toLowerCase() !== usersDir.toLowerCase()) return false;
    // Dot-folders at the top of the home folder hold keys and tool settings (.ssh, .aws, .claude, .config, ...).
    if (inside(p, home)) {
      const first = path.win32.relative(home, p).split(/[\\/]+/)[0] ?? '';
      if (first.startsWith('.')) return false;
    }
  }
  return true;
}
