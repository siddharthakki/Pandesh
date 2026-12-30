/**
 * Commands of two jobs in one folder take turns. A list that builds in the background and a chat that runs the tests of the same project wrote into the
 * same build folder at once, and each blamed its own work for what the other broke. Files are safe already (a file changed since it was read is not
 * overwritten); a command writes where it likes.
 *
 * Only commands that may change something, only of different conversations, only while they are waited for: one that goes on in the background (a server)
 * gives the folder back. Every command has a time limit, so every wait ends. Whoever waited too long, or was stopped while waiting, does not start at all:
 * the caller is told so and can try again later. Kept in memory: after a crash nothing is held.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

interface Holder { who: string; dir: string; done: Promise<void> }
const holders = new Set<Holder>();
/** Longer than this nobody waits; the command is then not run. */
export const folderTurnLimits = { longestWaitMs: 10 * 60_000 };

/** One folder has several names on Windows (RUNNER~1, a link, a drive letter that stands for a folder): the lock goes by the one Windows itself gives. */
const plain = (dir: string): string => { let p = path.resolve(dir); try { p = fs.realpathSync.native(p); } catch { /* not there (yet): as it is written */ } p = p.replace(/[\\/]+$/, ''); return process.platform === 'win32' ? p.toLowerCase() : p; };
const touch = (a: string, b: string): boolean => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

export type FolderTurn<T> = { ran: true; result: T; waitedMs: number } | { ran: false; why: 'busy' | 'stopped'; waitedMs: number };

const BUSY = 'Not run: another job of Pandesh is still running a command in this folder,';
export const wasFolderBusy = (text: string): boolean => text.startsWith(BUSY);
/** What the model reads when its command did not get the folder. */
export const folderBusyText = (waitedMs: number): string => `${BUSY} after a wait of ${Math.max(1, Math.round(waitedMs / 60_000))} minute(s). Nothing was changed, and this says nothing about your work. Go on with what does not need this command, then run it once more. If the folder is still busy then, say that this check is still open.`;

/** Runs `work` only while no command of another conversation is at work in this folder, above it or below it. `waitedMs` is 0 when nobody was there. */
export async function inFolderTurn<T>(who: string, dir: string, work: () => Promise<T>, opts: { signal?: AbortSignal; maxWaitMs?: number } = {}): Promise<FolderTurn<T>> {
  const at = Date.now(); const here = plain(dir); const until = at + (opts.maxWaitMs ?? folderTurnLimits.longestWaitMs);
  const others = (): Holder[] => [...holders].filter((h) => h.who !== who && touch(h.dir, here));
  let waited = false;
  for (let l = others(); l.length && Date.now() < until && !opts.signal?.aborted; l = others()) {
    waited = true;
    let timer: NodeJS.Timeout | undefined; let stop: (() => void) | undefined;
    await Promise.race([l[0]!.done, new Promise<void>((r) => { timer = setTimeout(r, until - Date.now()); stop = () => r(); opts.signal?.addEventListener('abort', stop, { once: true }); })]);
    clearTimeout(timer); if (stop) opts.signal?.removeEventListener('abort', stop);
  }
  const waitedMs = waited ? Date.now() - at : 0;
  if (opts.signal?.aborted) return { ran: false, why: 'stopped', waitedMs };
  if (others().length) return { ran: false, why: 'busy', waitedMs };
  let release!: () => void;
  const mine: Holder = { who, dir: here, done: new Promise<void>((r) => { release = r; }) };
  holders.add(mine);
  try { return { ran: true, result: await work(), waitedMs }; } finally { holders.delete(mine); release(); }
}
