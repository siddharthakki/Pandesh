/**
 * What a piece of work was made from, and whether somebody else changed it since.
 *
 * A job reads sixty letters, writes a table, and is cut off. While it stands still the person corrects letter 5. The files the job MADE were
 * already watched (listFiles.ts, replayGuard.ts); the ones it had READ were not, so the job went on and its table kept the old letter 5.
 *
 * Everything is read from Core's own records. For every file the work read:
 *  - with the digest that was taken at the read (read_file): any other content now is a change, however old the file's time is;
 *  - without one (a PDF, a workbook, a record from before): a file time later than the read.
 * A change the work made itself is none: a file it wrote after it read it, or one that changed while a command of the work ran.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { isNonMutatingShellCommand } from '../domain/mutationPolicy';
import { isBookkeepingTool } from './bookkeepingTools';
import { READ_TOOLS } from './readTools';
import { canonicalPath, COMMAND_TOOLS, fileSha256 } from './replayGuard';

export interface ChangedInput { path: string; what: 'changed' | 'gone' | 'new'; /** When the work read it; for a new file, when it came. */ at: string }

/** The file system's clock against ours, and the moment between the end of a write and the end of its call. */
const GRACE_MS = 2_000;
const READS_A_FILE: ReadonlySet<string> = new Set(['read_file', 'document_read', 'document_ocr', 'media_inspect']);
/** What programs write for themselves: no source of anybody's work. */
const NO_SOURCE_FILE = /(?:^|[\\/])(?:node_modules|__pycache__|dist|build|coverage|\.[^\\/]+)(?:[\\/]|$)|\.(?:log|tmp|temp|bak|lock|pyc|db|sqlite|db-wal|db-shm|db-journal)$|(?:^|[\\/])~\$/i;

interface Call { toolName: string; status: string; startedAt: string; endedAt: string | null; argsSummary: string; evidence: string | null; refsJson: string | null }
const parse = <T>(s: string | null, none: T): T => { try { return (JSON.parse(s ?? '') as T) ?? none; } catch { return none; } };
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

function filesRead(args: Record<string, unknown>): string[] {
  const one = (a: Record<string, unknown>) => text(a.filePath) ?? text(a.path) ?? text(a.file);
  const single = one(args);
  return single ? [single] : Array.isArray(args.files) ? (args.files as unknown[]).map((f) => (typeof f === 'string' ? f : one((f ?? {}) as Record<string, unknown>))).filter((f): f is string => Boolean(f)) : [];
}

type Row = Call & { attemptId: string };
/** Every recorded call of these attempts, in order: read once when many items ask about the same list. */
export function callsOf(db: CoreDatabase, attemptIds: readonly string[]): Row[] {
  const calls: Row[] = [];
  for (let i = 0; i < attemptIds.length; i += 400) {
    const part = attemptIds.slice(i, i + 400);
    calls.push(...db.all<Row>(`SELECT ti.attemptId, ti.toolName, ti.status, ti.startedAt, ti.endedAt, ti.argsSummary, ti.evidence, tj.refsJson FROM tool_invocations ti
       LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id WHERE ti.attemptId IN (${part.map(() => '?').join(',')}) ORDER BY ti.startedAt, ti.rowid`, part));
  }
  return calls.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/**
 * The files `readers` read and somebody else changed or took away since. `calls`: the calls whose writes and commands count as the work's
 * own (the whole list, when one of its items asks). `folder`: also the files that came or changed in it since the last call of the work ended,
 * read or not: the 61st letter.
 */
export function changedInputs(db: CoreDatabase, readers: readonly string[], options: { calls?: readonly Row[]; root: string | null; folder?: Iterable<string> }): ChangedInput[] {
  if (!readers.length) return [];
  const mine = new Set(readers); const key = (p: string) => canonicalPath(p, options.root); const full = (p: string) => (path.isAbsolute(p) || !options.root ? path.resolve(p) : path.resolve(options.root, p));
  const calls = options.calls ?? callsOf(db, readers);
  const read = new Map<string, { path: string; at: string; sha: string | null }>(); const wrote = new Map<string, string>(); const ran: Array<{ from: number; until: number }> = [];
  let last = 0;
  for (const c of calls) {
    last = Math.max(last, Date.parse(c.endedAt ?? c.startedAt));
    const args = parse<Record<string, unknown>>(c.argsSummary, {});
    if (READ_TOOLS.has(c.toolName)) {
      if (c.status !== 'succeeded' || !mine.has(c.attemptId) || !READS_A_FILE.has(c.toolName)) continue;
      const shas = parse<{ fileSha256?: Record<string, string> }>(c.evidence, {}).fileSha256 ?? {};
      for (const f of filesRead(args)) read.set(key(f), { path: full(f), at: c.startedAt, sha: shas[key(f)] ?? null });
      continue;
    }
    if (isBookkeepingTool(c.toolName)) continue;
    for (const r of parse<Array<{ id?: string; role?: string; kind?: string }>>(c.refsJson, [])) if (r.id && (r.kind === 'file' || r.kind === 'document')) wrote.set(key(r.id), c.endedAt ?? c.startedAt);
    for (const f of [args.filePath, args.output, args.from, args.to]) if (text(f) && c.status !== 'failed') wrote.set(key(String(f)), c.endedAt ?? c.startedAt);
    if (c.toolName === 'write_file' || c.toolName === 'move_file' || /^delegate_to/.test(c.toolName) || (COMMAND_TOOLS.has(c.toolName) && isNonMutatingShellCommand(String(args.command ?? '')))) continue;
    // One that was cut off has no known end: it explains what changed right after its start, and no edit of a day later.
    ran.push({ from: Date.parse(c.startedAt) - GRACE_MS, until: Date.parse(c.endedAt ?? c.startedAt) + GRACE_MS });
  }
  const byCommand = (ms: number) => ran.some((r) => ms >= r.from && ms <= r.until);

  const out = new Map<string, ChangedInput>();
  for (const [k, r] of read) {
    if ((wrote.get(k) ?? '') >= r.at) continue; // the work's own file by now; whoever changes that is noticed elsewhere
    let st: fs.Stats | null = null; try { st = fs.statSync(r.path); } catch { /* gone */ }
    const readAt = Date.parse(r.at);
    if (!st) { if (!ran.some((x) => x.until > readAt)) out.set(k, { path: r.path, what: 'gone', at: r.at }); continue; }
    if (!st.isFile() || byCommand(st.mtimeMs) && st.mtimeMs > readAt) continue;
    if (r.sha ? fileSha256(r.path) !== r.sha : st.mtimeMs > readAt) out.set(k, { path: r.path, what: 'changed', at: r.at });
  }
  if (last) for (const f of options.folder ?? []) {
    const p = full(f); const k = key(p); if (out.has(k) || wrote.has(k) || read.has(k) || NO_SOURCE_FILE.test(options.root ? path.relative(options.root, p) : p)) continue;
    try {
      const st = fs.statSync(p); const came = Math.max(st.mtimeMs, st.birthtimeMs); // a copy keeps the old time of its content
      if (st.isFile() && came > last + GRACE_MS && !byCommand(came)) out.set(k, { path: p, what: st.birthtimeMs > last + GRACE_MS ? 'new' : 'changed', at: new Date(came).toISOString() });
    } catch { /* gone again */ }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

const inside = (p: string, folder: string | null): string => (folder && p.toLowerCase().startsWith(folder.toLowerCase()) ? p.slice(folder.length).replace(/^[\\/]+/, '') : p);
/** "letters/05.txt (changed), letters/61.txt (new)", at most `limit` by name. */
export function inputsInWords(list: readonly ChangedInput[], folder: string | null, limit = 25): string {
  return `${list.slice(0, limit).map((c) => `${inside(c.path, folder)} (${c.what})`).join(', ')}${list.length > limit ? ` and ${list.length - limit} more` : ''}`;
}
/** What to do about it, in the same words for a job and for an item of a list. */
export const WORK_IT_IN = 'Read each of these again now, whatever your notes say about it. If something you already made came from it, correct exactly that part where it stands; do not add it a second time. Work out again every sum and count it goes into. Something that is gone counts no more; something new counts if the request covers it. Everything else you made stays as it is, and say in your answer what changed in between and what you corrected because of it.';
