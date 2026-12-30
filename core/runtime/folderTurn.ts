/**
 * Commands of two jobs in one folder take turns. A list that builds in the background and a chat that runs the tests of the same project wrote into the
 * same build folder at once, and each blamed its own work for what the other broke. Files are safe already (a file changed since it was read is not
 * overwritten); a command writes where it likes.
 *
 * Only commands that may change something, only of different conversations, only while they are waited for: one that goes on in the background (a server)
 * gives the folder back. Every command has a time limit, so every wait ends. Kept in memory: after a crash nothing is held.
 */
import * as path from 'node:path';

interface Holder { who: string; dir: string; done: Promise<void> }
const holders = new Set<Holder>();
/** Longer than this nobody waits; the command then runs beside the other one, as before. */
export const LONGEST_TURN_WAIT_MS = 10 * 60_000;

const plain = (dir: string): string => { const p = path.resolve(dir).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? p.toLowerCase() : p; };
const touch = (a: string, b: string): boolean => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

/** Runs `work` when no command of another conversation is at work in this folder, above it or below it. `waitedMs` is 0 when nobody was there. */
export async function inFolderTurn<T>(who: string, dir: string, work: () => Promise<T>, opts: { signal?: AbortSignal; maxWaitMs?: number } = {}): Promise<{ result: T; waitedMs: number }> {
  const at = Date.now(); const here = plain(dir); const until = at + (opts.maxWaitMs ?? LONGEST_TURN_WAIT_MS);
  const others = (): Holder[] => [...holders].filter((h) => h.who !== who && touch(h.dir, here));
  let waited = false;
  for (let l = others(); l.length && Date.now() < until && !opts.signal?.aborted; l = others()) {
    waited = true;
    let timer: NodeJS.Timeout | undefined; let stop: (() => void) | undefined;
    await Promise.race([l[0]!.done, new Promise<void>((r) => { timer = setTimeout(r, until - Date.now()); stop = () => r(); opts.signal?.addEventListener('abort', stop, { once: true }); })]);
    clearTimeout(timer); if (stop) opts.signal?.removeEventListener('abort', stop);
  }
  let release!: () => void;
  const mine: Holder = { who, dir: here, done: new Promise<void>((r) => { release = r; }) };
  holders.add(mine);
  const waitedMs = waited ? Date.now() - at : 0;
  try { return { result: await work(), waitedMs }; } finally { holders.delete(mine); release(); }
}
