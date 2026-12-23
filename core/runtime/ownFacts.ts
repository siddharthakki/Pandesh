/**
 * What Pandesh knows about itself on this PC: which build runs, and which phones are paired.
 *
 * 2026-12-23, from the owner's phone: "the phone itself is not yet paired" and "I can't give you a build number". The pairing
 * file had got a new format (version 2, `devices`) six weeks earlier and was still read in the old one, so the count was
 * always 0 and send_to_phone always refused; and the installer puts build-identity.json beside `runtime`, not in `app`.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface BuildIdentity { buildNumber: number | null; commit: string | null; builtAt: string | null; file: string | null }

/** The build this Core was installed with. All null for a Core that runs from source. */
export function installedBuildIdentity(installRoot?: string | null, startedAs: string | undefined = process.argv[1]): BuildIdentity {
  const root = startedAs ? path.resolve(path.dirname(startedAs), '..') : null;
  const candidates = [
    installRoot ? path.join(installRoot, 'build-identity.json') : null,
    installRoot ? path.join(installRoot, 'app', 'build-identity.json') : null,
    process.env.PANDESH_BUILD_IDENTITY ?? null,
    root ? path.join(root, 'build-identity.json') : null,
    root ? path.join(root, 'app', 'build-identity.json') : null,
  ].filter((p): p is string => Boolean(p));
  for (const file of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { buildNumber?: number; commit?: string; builtAt?: string };
      return { buildNumber: typeof j.buildNumber === 'number' ? j.buildNumber : null, commit: typeof j.commit === 'string' ? j.commit : null, builtAt: typeof j.builtAt === 'string' ? j.builtAt : null, file };
    } catch { /* try the next place */ }
  }
  return { buildNumber: null, commit: null, builtAt: null, file: null };
}

/** One line for the system prompt: it stays the same as long as this Core runs, so the cached prompt stays too. */
export function buildPromptLine(build: BuildIdentity): string {
  if (build.buildNumber === null) return 'PANDESH ITSELF: this copy runs from source and has no build number.';
  return `PANDESH ITSELF: Build ${build.buildNumber} is installed and running${build.builtAt ? `, made on ${build.builtAt.slice(0, 10)}` : ''}. Asked for the build or version of Pandesh, say exactly that.`;
}

/** Phones paired with this Pandesh. Version 2 lists them as `devices`; before that, `sessions` also held the PC's own token. */
export function pairedPhoneCount(dataDir?: string): number {
  try {
    const localAppData = process.env.LOCALAPPDATA || (process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local') : '');
    const dir = dataDir || (localAppData ? path.join(localAppData, 'KarkeDikha', 'desktop') : '');
    if (!dir) return 0;
    const data = JSON.parse(fs.readFileSync(path.join(dir, 'mobile-pair.json'), 'utf8'));
    if (Array.isArray(data.devices)) return data.devices.filter((d: { tokenHash?: unknown } | null) => typeof d?.tokenHash === 'string' && d.tokenHash).length;
    const sessions: unknown[] = Array.isArray(data.sessions) ? data.sessions : [];
    return new Set(sessions.filter((token) => typeof token === 'string' && token && token !== data.token)).size;
  } catch {
    return 0;
  }
}

/** Said with a message that came from the phone page. */
export const FROM_THE_PHONE = 'THIS MESSAGE CAME FROM THE USER\'S PHONE: it is paired and connected right now, and the answer appears there. The user may not be at the PC: a window you open there is not in front of them. A file for them goes to the phone with \'send_to_phone\'.';
