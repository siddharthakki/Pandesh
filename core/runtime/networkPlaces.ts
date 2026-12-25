/**
 * Network drives the person has connected, and when a turn may look at them without a card.
 *
 * "There is a tradebot folder somewhere either in c projects or nas projects" (25 Dec 2026): Pandesh guessed the names \\NAS and \\TRUENAS, then asked
 * for permission to look at Z:. The rule for this PC stays as it is (wholePcRead.ts: no network shares). New: a network place the person NAMES in the
 * message of this turn may be read by a model on this PC. Never the share that holds everybody's home folders, never a credential file.
 */
import { execFile } from 'node:child_process';
import * as path from 'node:path';

export interface NetworkDrive { letter: string; share: string }

/** "OK  Z:  \\SERVER\share  Microsoft Windows Network", in any language of Windows. */
export function parseNetUse(text: string): NetworkDrive[] {
  return [...text.matchAll(/(?:^|\s)([A-Z]:)\s+(\\\\[^\\\s]+\\\S+(?: \S+)*?)(?=\s{2,}|\r?$)/gim)].map((m) => ({ letter: m[1].toUpperCase(), share: m[2].trim() }));
}

let kept: { at: number; drives: NetworkDrive[] } | null = null;
/** What is known without asking Windows again; the turn asks when it begins. */
export const knownNetworkDrives = (): readonly NetworkDrive[] => kept?.drives ?? [];
/** The connected drives, asked at most once a minute. Empty when Windows does not answer in time. */
export async function networkDrives(ask: () => Promise<string> = askWindows): Promise<NetworkDrive[]> {
  if (kept && Date.now() - kept.at < 60_000 && ask === askWindows) return kept.drives;
  const drives = parseNetUse(await ask().catch(() => ''));
  if (ask === askWindows) kept = { at: Date.now(), drives };
  return drives;
}
function askWindows(): Promise<string> {
  if (process.platform !== 'win32') return Promise.resolve('');
  return new Promise((resolve) => execFile('net', ['use'], { windowsHide: true, timeout: 5_000 }, (_err, out) => resolve(String(out ?? ''))));
}

const NETWORK_WORDS = /(?<!\p{L})(?:nas|synology|qnap|truenas|network (?:drives?|shares?|folders?|storage)|file ?server|netzlaufwerke?|netzwerk(?:laufwerke?|ordner|freigaben?)|netzfreigaben?)(?!\p{L})/iu;
/** The network places the person's own words name: all connected ones for "my NAS", one for "Z:" or "\\server\...". */
export function namedNetworkPlaces(personsWords: string, drives: readonly NetworkDrive[]): NetworkDrive[] {
  const text = String(personsWords ?? '');
  if (NETWORK_WORDS.test(text)) return [...drives];
  return drives.filter((d) => new RegExp(`(?<![A-Za-z])${d.letter[0]}:`, 'i').test(text) || new RegExp(`(?<![A-Za-z])(?:drive|laufwerk)\\s+${d.letter[0]}(?![A-Za-z])`, 'i').test(text)
    || text.toLowerCase().includes(d.share.split('\\').slice(0, 3).join('\\').toLowerCase()));
}

/** Everybody's home folders in one share: other people's files are in it, so it always asks. */
const EVERYBODYS = /^\\\\[^\\]+\\(?:homes|users|profiles)\$?(?:\\|$)/i;
/** Whether `target` lies in one of the named places, written with the letter or as \\server\share. */
export function insideNamedPlace(target: string | null, named: readonly NetworkDrive[], isCredential: (p: string) => boolean): boolean {
  if (!target || !named.length) return false;
  const full = path.win32.resolve(target);
  const hit = named.find((d) => full.toLowerCase().startsWith(`${d.letter.toLowerCase()}\\`) || `${full.toLowerCase()}\\`.startsWith(`${d.share.toLowerCase()}\\`));
  if (!hit || EVERYBODYS.test(hit.share)) return false;
  const inShare = full.toLowerCase().startsWith(`${hit.letter.toLowerCase()}\\`) ? path.win32.join(hit.share, full.slice(3)) : full;
  if (isCredential(full) || /[\\/](?:#recycle|@eaDir|\$recycle\.bin|\.ssh|\.aws|\.gnupg)(?:[\\/]|$)/i.test(inShare)) return false;
  return !/(?:^|[\\/])\.env(?:\.|$)[^\\/]*$/i.test(full);
}
