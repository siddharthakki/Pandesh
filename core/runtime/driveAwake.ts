/**
 * A drive that sleeps or is gone (a network drive, a USB disk) answers the first question after seconds. More than a hundred places in
 * Core ask the disk directly, and each such question held up the whole of Pandesh until the drive answered (2.5 to 2.8 s, 25 Dec 2026).
 * So before a tool touches a drive, it is woken here without anything waiting; the questions after it are answered at once. A drive that
 * does not answer at all is named, instead of being waited for again and again.
 */
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';

const AWAKE_MS = 45_000;
export const DRIVE_ANSWER_MS = 10_000;
const awake = new Map<string, number>();
const asking = new Map<string, Promise<boolean>>();
const SYSTEM = path.win32.parse(process.env.SystemRoot ?? 'C:\\Windows').root.toLowerCase();

/** The drives and network shares a call names, in any of its values, also inside a command. The system drive is always awake. */
export function drivesIn(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (typeof v === 'string') {
      for (const m of v.slice(0, 20_000).matchAll(/(?<![A-Za-z0-9])([A-Za-z]):[\\/](?!\/)/g)) out.add(`${m[1]!.toLowerCase()}:\\`);
      for (const m of v.slice(0, 20_000).matchAll(/(?<![\\\w:])\\\\([\w.-]+)\\([\w.$ -]+?)(?=[\\"'\r\n]|$)/g)) out.add(`\\\\${m[1]}\\${m[2]}\\`.toLowerCase());
    } else if (v && typeof v === 'object' && depth < 5) for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(value, 0);
  out.delete(SYSTEM);
  return [...out];
}

/** Wakes the drives a call needs. Returns those that did not answer in time. */
export async function wakeDrives(value: unknown, o: { ask?: (root: string) => Promise<unknown>; waitMs?: number; now?: () => number } = {}): Promise<string[]> {
  const now = o.now ?? Date.now; const ask = o.ask ?? ((root: string) => fsp.stat(root)); const silent: string[] = [];
  await Promise.all(drivesIn(value).map(async (root) => {
    if ((awake.get(root) ?? 0) > now()) return;
    // A question that is still open is not asked a second time: it would only hold another thread.
    let open = asking.get(root);
    if (!open) {
      // "Not there" and "not allowed" are answers too; the tool itself says what they mean.
      open = Promise.resolve().then(() => ask(root)).then(() => true, () => true).finally(() => asking.delete(root));
      asking.set(root, open);
    }
    let timer: NodeJS.Timeout | undefined;
    const answered = await Promise.race([open, new Promise<false>((r) => { timer = setTimeout(() => r(false), o.waitMs ?? DRIVE_ANSWER_MS); })]);
    clearTimeout(timer);
    if (answered) awake.set(root, now() + AWAKE_MS); else silent.push(root);
  }));
  return silent;
}
