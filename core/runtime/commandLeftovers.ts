/**
 * Programs that Pandesh started for a job and that go on in the background end with it. When Pandesh is cut off (a crash, a hard end), nobody ends
 * them: a page server ran on, held its port and its folder, and the next job could not begin (30 December 2026). So their process ids are written down
 * with the moment Windows says each one began, and the next start of Pandesh ends exactly those, each only while id and moment are still the same.
 * A record of a Pandesh that is still there is left alone. What cannot be recognised for certain is not touched.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface Identity { creationTimeMs: number | null }
export interface LeftoverDeps {
  file: string;
  /** Which of these processes are there, and since when. */
  identities: (pids: number[]) => Promise<Map<number, Identity>>;
  /** The processes below this one. */
  below: (pid: number) => Promise<number[]>;
  kill: (pid: number) => Promise<void> | void;
  self?: { pid: number; since: number };
}
interface Member { pid: number; since: number; about?: true }
interface Record_ { id: string; core: Member; command: string; members: Member[] }
const SAME_MS = 1_500; const ABOUT_MS = 4_000; const MOST = 40;

let deps: LeftoverDeps | null = null; let chain: Promise<unknown> = Promise.resolve();
const me = (d: LeftoverDeps): Member => d.self ?? { pid: process.pid, since: Date.now() - Math.round(process.uptime() * 1000) };
const read = (file: string): Record_[] => { try { const l = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown; return (Array.isArray(l) ? l : []).filter((r): r is Record_ => Boolean(r) && typeof r.id === 'string' && Number.isInteger(r.core?.pid) && Array.isArray(r.members)); } catch { return []; } };
const write = (file: string, l: Record_[]): void => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.tmp`, JSON.stringify(l.slice(-MOST))); fs.renameSync(`${file}.tmp`, file); } catch { /* then this one ends as before, with Pandesh */ } };
/** One change of the file at a time. */
const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const p = chain.then(f, f); chain = p.catch(() => undefined); return p; };
const same = (m: Member, now: Identity | undefined, within = m.about ? ABOUT_MS : SAME_MS): boolean => now?.creationTimeMs != null && Math.abs(now.creationTimeMs - m.since) <= within;

/** Ends what an earlier Pandesh left running, then keeps the record from here on. `unseen`: Windows did not say what is running, so the record stays for another look. */
export function startLeftovers(d: LeftoverDeps): Promise<{ ended: number; unseen?: true }> {
  deps = d;
  return inTurn(async () => {
    const old = read(d.file).filter((r) => r.core.pid !== me(d).pid || Math.abs(r.core.since - me(d).since) > 5_000); if (!old.length) return { ended: 0 };
    const now = await d.identities([...new Set([me(d).pid, ...old.flatMap((r) => [r.core.pid, ...r.members.map((m) => m.pid)])])]);
    if (!now.has(me(d).pid)) return { ended: 0, unseen: true }; // this program is there for certain: an answer without it is no answer
    let ended = 0; const keep: Record_[] = [];
    for (const r of old) {
      if (same(r.core, now.get(r.core.pid), 5_000)) { keep.push(r); continue; }
      for (const m of r.members) if (same(m, now.get(m.pid))) { try { await d.kill(m.pid); ended += 1; } catch { /* it ended by itself meanwhile */ } }
    }
    write(d.file, keep);
    return { ended };
  });
}

/** A command goes on in the background: it and what it started are written down. A slow PC may not say when it began; then the moment Pandesh started it counts. Never throws. */
export function noteRunning(id: string, pid: number, command: string, startedAt?: number): Promise<void> {
  const d = deps; if (!d) return Promise.resolve();
  return inTurn(async () => {
    const all = [pid, ...(await d.below(pid))]; const now = await d.identities(all);
    const members = all.flatMap((p) => { const since = now.get(p)?.creationTimeMs; return since != null ? [{ pid: p, since }] : p === pid && startedAt ? [{ pid: p, since: startedAt, about: true as const }] : []; });
    if (members.length) write(d.file, [...read(d.file).filter((r) => r.id !== id), { id, core: me(d), command: command.slice(0, 120), members }]);
  }).catch(() => undefined);
}
/** It has ended. */
export function noteEnded(id: string): Promise<void> {
  const d = deps; if (!d) return Promise.resolve();
  return inTurn(async () => { const l = read(d.file); if (l.some((r) => r.id === id)) write(d.file, l.filter((r) => r.id !== id)); }).catch(() => undefined);
}
/** For tests: no record is kept any more. */
export function stopLeftovers(): Promise<void> { return inTurn(async () => { deps = null; }); }
