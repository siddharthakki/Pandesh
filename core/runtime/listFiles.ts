/**
 * Long work: which files of a list changed while an item ran, and whether the item did it. An item runs for minutes, so that is when a
 * person usually edits one of the list's files. After an item only its own changes are taken in as the list's; a file somebody else
 * changed keeps its old entry, so changedSince() finds it and the list pauses before the next item. Everything is read from Core's records:
 *
 *  - a write Core made itself (write_file) left the digest of what it wrote. Any other content is somebody else's, however soon it came.
 *  - a tool that names the file but leaves no digest (a document, a workbook): its own unless the file was changed after that call ended.
 *  - a command, or any other tool that does not say which files it changed: Core cannot tell. Chosen: a change counts as the item's own only
 *    when it was made WHILE such a call ran (from the answer on its card, if it had one), not because the item ran a command at some time.
 *    So a coding list goes on after a build or a formatter, and an edit made while the model was thinking still pauses it. What stays open:
 *    an edit in the very seconds of a command counts as the command's; and a file that a command removed pauses the list, because a removal
 *    leaves no time to compare. A call that was cut off has no known end and explains nothing.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { isNonMutatingShellCommand } from '../domain/mutationPolicy';
import { missionStepAttemptIds, type MissionStep, type SeenFile } from '../domain/missions';
import { isBookkeepingTool } from './bookkeepingTools';
import { changedSince, seeFiles } from './missionList';
import { READ_TOOLS } from './readTools';
import { canonicalPath, COMMAND_TOOLS, fileSha256, predecessorChain } from './replayGuard';

/** Clock steps of the file system, and the moment between the end of a write and the end of its call. */
const GRACE_MS = 2_000;
/** Tools that take files away from where they were on purpose. */
const MOVING_TOOLS: ReadonlySet<string> = new Set(['pc_organize_apply', 'pc_organize_undo', 'undo_last_change']);

interface Call { attemptId: string; toolName: string; status: string; startedAt: string; endedAt: string | null; argsSummary: string; evidence: string | null; refsJson: string | null }
const parse = <T>(s: string | null, none: T): T => { try { return (JSON.parse(s ?? '') as T) ?? none; } catch { return none; } };

/**
 * The files of the list after this item. `made`: the files its receipt names. An entry that no longer fits the file on disk means that
 * somebody else changed it.
 */
export function filesAfterItem(db: CoreDatabase, seen: Record<string, SeenFile>, step: MissionStep, made: readonly string[], root: string | null): Record<string, SeenFile> {
  const key = (p: string) => canonicalPath(p, root);
  // An agent often names a file by its place in the folder ("costs.xlsx"). Looked for as written, it was nowhere, and the list stopped following it (live 2026-12-23).
  const full = (p: string) => (path.isAbsolute(p) || !root ? p : path.resolve(root, p));
  // A second try of the item is a new attempt: the first one's work is the item's too.
  const attempts = step.childAttemptId ? [...new Set([...missionStepAttemptIds(db, step), ...predecessorChain(db, step.childAttemptId)])] : [];
  const marks = attempts.map(() => '?').join(',');
  const calls = !attempts.length ? [] : db.all<Call>(
    `SELECT ti.attemptId, ti.toolName, ti.status, ti.startedAt, ti.endedAt, ti.argsSummary, ti.evidence, tj.refsJson FROM tool_invocations ti
       LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id WHERE ti.attemptId IN (${marks}) AND ti.endedAt IS NOT NULL ORDER BY ti.endedAt`, attempts);
  const cards = !attempts.length ? [] : db.all<{ resolvedAt: string; requestedAt: string; summary: string }>(`SELECT resolvedAt, requestedAt, summary FROM approvals WHERE attemptId IN (${marks}) AND resolvedAt IS NOT NULL`, attempts)
    .map((c) => ({ ...c, tool: parse<{ toolName?: string }>(c.summary, {}).toolName }));

  const named = new Map<string, { path: string; until: number; sha: string | null }>();
  const moved = new Set<string>();
  const ran: Array<{ from: number; until: number }> = [];
  let movesAny = false;
  for (const c of calls) {
    if (READ_TOOLS.has(c.toolName) || isBookkeepingTool(c.toolName) || ['pending', 'running', 'outcome_unknown'].includes(c.status)) continue;
    const until = Date.parse(c.endedAt!);
    const args = parse<Record<string, unknown>>(c.argsSummary, {});
    const ok = c.status === 'succeeded';
    const written = c.toolName === 'write_file' ? parse<{ fileSha256?: Record<string, string> }>(c.evidence, {}).fileSha256 : undefined;
    if (ok) {
      for (const r of parse<Array<{ id?: string; role?: string; kind?: string }>>(c.refsJson, [])) {
        if (r.id && (r.kind === 'file' || r.kind === 'document') && (r.role === 'created' || r.role === 'modified')) named.set(key(r.id), { path: full(r.id), until, sha: null });
      }
      for (const [p, sha] of Object.entries(written ?? {})) named.set(key(p), { path: named.get(key(p))?.path ?? full(p), until, sha });
      if (c.toolName === 'move_file' && typeof args.from === 'string') moved.add(key(args.from));
      if (MOVING_TOOLS.has(c.toolName)) movesAny = true;
    }
    // These say exactly what they did; a helper's own calls are in the list themselves.
    if (c.toolName === 'write_file' || c.toolName === 'move_file' || /^delegate_to/.test(c.toolName)) continue;
    if (COMMAND_TOOLS.has(c.toolName) && isNonMutatingShellCommand(String(args.command ?? ''))) continue;
    const answered = cards.filter((k) => k.tool === c.toolName && k.requestedAt >= c.startedAt && k.resolvedAt <= c.endedAt!).map((k) => Date.parse(k.resolvedAt));
    ran.push({ from: Math.max(Date.parse(c.startedAt), ...answered), until });
  }
  const lastEnd = Math.max(0, ...calls.map((c) => Date.parse(c.endedAt!)));
  for (const p of made) if (!named.has(key(p))) named.set(key(p), { path: p, until: lastEnd || Infinity, sha: null });

  const spelled = new Map(Object.keys(seen).map((p) => [key(p), p]));
  const out: Record<string, SeenFile> = {};
  for (const k of new Set([...spelled.keys(), ...named.keys()])) {
    const p = spelled.get(k) ?? named.get(k)!.path;
    const was = seen[p] as SeenFile | undefined;
    const own = named.get(k);
    let st: fs.Stats | null = null; try { st = fs.statSync(p); } catch { /* gone */ }
    if (!st) { if (was && !moved.has(k) && !movesAny) out[p] = was; continue; }
    if (!st.isFile()) continue;
    const mtime = st.mtimeMs;
    const mine = (was && !changedSince({ [p]: was }).length)
      || ran.some((r) => mtime >= r.from - GRACE_MS && mtime <= r.until + GRACE_MS)
      || (own && (own.sha ? fileSha256(p) === own.sha : mtime <= own.until + GRACE_MS));
    // Somebody else's: the old entry stays, or for a new file one that fits nothing but what the item itself wrote.
    if (mine) Object.assign(out, seeFiles([p])); else out[p] = was ?? { size: -1, mtimeMs: -1, sha: own?.sha ?? null };
  }
  return Object.fromEntries(Object.entries(out).slice(-300));
}
