/**
 * The signed-in user's own Documents, Downloads, Desktop and Pictures as Windows knows them (Build 247).
 *
 * Live 2026-12-01: models searched "C:\Users\Siddharth\Documents" (an invented account name) and folders moved to
 * OneDrive or another drive were missed because everything assumed `<home>\<Name>`. Windows records the real locations
 * under the user's "User Shell Folders" key; this module READS it once per process (`reg query`, never a write) and falls
 * back to `<home>\<Name>` when the key or a value is missing. Only folders that exist are returned.
 */
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type UserFolderName = 'Documents' | 'Downloads' | 'Desktop' | 'Pictures';
export const USER_FOLDER_LIST: readonly UserFolderName[] = ['Documents', 'Downloads', 'Desktop', 'Pictures'];
/** Where a search looks when no folder was named: not in the photos. */
export const SEARCHED_BY_DEFAULT: readonly UserFolderName[] = ['Documents', 'Downloads', 'Desktop'];

/** The names Windows shows for them, English and German. */
const SAID = 'documents|downloads|desktop|pictures|dokumente|schreibtisch|bilder';
const MEANT: Record<string, UserFolderName> = { documents: 'Documents', dokumente: 'Documents', downloads: 'Downloads', desktop: 'Desktop', schreibtisch: 'Desktop', pictures: 'Pictures', bilder: 'Pictures' };

/** Value names under HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders. */
const SHELL_VALUE: Record<UserFolderName, string> = {
  Documents: 'Personal',
  Downloads: '{374DE290-123F-4565-9164-39C4925E467B}',
  Desktop: 'Desktop',
  Pictures: 'My Pictures',
};

let cached: Record<UserFolderName, string> | null = null;

function expandEnv(value: string): string {
  return value.replace(/%([^%]+)%/g, (whole, name: string) => process.env[name] ?? process.env[name.toUpperCase()] ?? whole);
}

/** Parses `reg query` output ("    Personal    REG_EXPAND_SZ    %USERPROFILE%\Documents") into name -> value. */
export function parseRegQuery(output: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s{2,}(\S.*?)\s{2,}REG_(?:EXPAND_)?SZ\s{2,}(.*\S)\s*$/.exec(line);
    if (m) values.set(m[1], m[2]);
  }
  return values;
}

function readShellFolders(): Map<string, string> {
  if (process.platform !== 'win32') return new Map();
  try {
    const out = cp.execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'], {
      encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseRegQuery(out);
  } catch {
    return new Map();
  }
}

function isFolder(p: string): boolean {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function realOrNull(p: string): string | null {
  try { return fs.realpathSync.native(p); } catch { return null; }
}

/** Real paths of the user's folders that exist. Cached for the process; `refresh` re-reads (tests, a moved folder). */
export function userFolders(options: { refresh?: boolean; home?: string; shellValues?: Map<string, string> } = {}): Partial<Record<UserFolderName, string>> {
  if (cached && !options.refresh && !options.home && !options.shellValues) return cached;
  const home = options.home ?? os.homedir();
  const shell = options.shellValues ?? readShellFolders();
  const result: Partial<Record<UserFolderName, string>> = {};
  for (const name of USER_FOLDER_LIST) {
    const fromShell = shell.get(SHELL_VALUE[name]);
    const candidates = [fromShell ? expandEnv(fromShell) : null, path.join(home, name)].filter((c): c is string => Boolean(c));
    for (const c of candidates) {
      const real = realOrNull(c);
      if (real) { result[name] = real; break; }
    }
  }
  if (!options.home && !options.shellValues) cached = result as Record<UserFolderName, string>;
  return result;
}

/**
 * Resolves a folder the model named: "Downloads", "my downloads", "~/Downloads" or a path under ANOTHER account's
 * profile folder that ends in Documents/Downloads/Desktop (an invented user name) become the real folder. Anything else
 * is returned unchanged, so ordinary paths are untouched and authorization still judges the result.
 * `workspace`: a folder of that very name in the selected folder is meant first ("pictures" while sorting a project), unless they say "my".
 */
export function resolveUserFolderAlias(input: string, folders: Partial<Record<UserFolderName, string>> = userFolders(), home: string = os.homedir(), workspace: string | null = null): string {
  const raw = String(input ?? '').trim();
  if (!raw) return raw;
  const bare = new RegExp(`^(?:(?:my|the|mein|meine|meinen|meinem|den|der|die|dem)\\s+)?(${SAID})(?:[\\s-]+(?:folder|ordner))?[\\\\/]*$`, 'i').exec(raw);
  const tilde = new RegExp(`^~[\\\\/](${SAID})([\\\\/].*)?$`, 'i').exec(raw);
  const otherUser = new RegExp(`^[a-z]:[\\\\/]users[\\\\/]([^\\\\/]+)[\\\\/](${SAID})([\\\\/].*)?$`, 'i').exec(raw);
  const pick = (name: string, rest = '') => {
    const base = folders[MEANT[name.toLowerCase()]];
    return base ? path.join(base, rest.replace(/^[\\/]+/, '')) : raw;
  };
  if (bare) return workspace && !/^(?:my|mein\w*)\s/i.test(raw) && isFolder(path.join(workspace, bare[1])) ? bare[1] : pick(bare[1]);
  if (tilde) return pick(tilde[1], tilde[2] ?? '');
  if (otherUser && otherUser[1].toLowerCase() !== path.basename(home).toLowerCase()) {
    const literal = path.resolve(raw);
    if (!fs.existsSync(literal)) return pick(otherUser[2], otherUser[3] ?? '');
  }
  return raw;
}

/**
 * Where a NEW file goes: as above, and a full path to `<home>\\Documents` means the real folder when it was moved (OneDrive), also
 * when an empty one was left behind. Nothing is written, and no folder made, where the person never looks.
 */
export function resolveSaveFolder(input: string, folders: Partial<Record<UserFolderName, string>> = userFolders(), home: string = os.homedir(), workspace: string | null = null): string {
  const named = resolveUserFolderAlias(input, folders, home, workspace);
  if (!path.isAbsolute(named)) return named;
  const rel = path.relative(home, path.resolve(named)); const [first, ...rest] = rel.split(/[\\/]/);
  const real = rel.startsWith('..') || path.isAbsolute(rel) ? undefined : folders[MEANT[(first ?? '').toLowerCase()]];
  return real ? path.join(real, ...rest) : path.resolve(named);
}

/** One line for prompts/tool descriptions: where the user's folders really are. */
export function userFoldersLine(folders: Partial<Record<UserFolderName, string>> = userFolders()): string {
  const parts = USER_FOLDER_LIST.filter((n) => folders[n]).map((n) => `${n}: ${folders[n]}`);
  return parts.length ? `The user's own folders are ${parts.join('; ')}.` : '';
}
