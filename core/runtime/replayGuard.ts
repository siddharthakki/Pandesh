/**
 * Replay guard (M2, reliability program): a resumed task must never repeat a consequential action an earlier,
 * interrupted attempt of the same request already performed (an email, a calendar event, a file write, a reminder, a
 * purchase). Before a consequential tool call in a successor attempt, Core looks the same call up in the predecessor
 * chain's tool ledger:
 *
 *   done     the identical call succeeded earlier           -> not executed again; the model is told it is already done
 *   unknown  the identical call started and has no outcome  -> not executed; the model must check the real state
 *            (the process died mid-call: the action may or may not have happened) and only then decide
 *   none     never seen                                      -> runs normally (every approval and fence still applies)
 *
 * Matching is on the tool name and the canonical (key-sorted) arguments, so a model that re-emits the same call with the
 * keys in another order is still caught. Read-only tools are never guarded: repeating a read changes nothing.
 */
import { realLineBreaks, withAdded } from './addedLines';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { externalActionDone, externalActionFingerprint } from '../domain/externalActionGuard';
import { repeatAllowed } from '../domain/missions';
import { deliverableLedger, fileNamesIn } from './deliverableLedger';
import { isNonMutatingShellCommand } from '../domain/mutationPolicy';
import { isBookkeepingTool } from './bookkeepingTools';
import { READ_TOOLS } from './readTools';
import { REFUSED_PATTERN } from './turnOutcome';
import { resolveAnchoredEdit } from './textEditProposal';

export interface PriorTwin {
  kind: 'done' | 'unknown';
  /** True when the earlier call differed in wording and was matched by meaning (same reminder time, event, recipients). */
  semantic?: boolean;
  /** True when the earlier call was made in the current attempt (the same turn), not in an interrupted predecessor. */
  sameTurn?: boolean;
  invocationId: string;
  attemptId: string;
  at: string;
  /** The recorded result text of the earlier call (done only), shortened. */
  resultExcerpt: string;
}

/** Argument names that name a file or folder: the same place spelled differently must compare equal. */
const PATH_KEYS = new Set(['filepath', 'path', 'dirpath', 'workspacepath', 'source', 'output', 'destination', 'target', 'targetpath', 'folder', 'cwd', 'file']);

/** One spelling per place: resolved against the workspace, normalised separators, no `..`, case-folded on Windows. */
export function canonicalPath(value: string, workspaceRoot: string | null): string {
  const raw = value.trim();
  if (!raw || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  let full = path.isAbsolute(raw) ? path.resolve(raw) : (workspaceRoot ? path.resolve(workspaceRoot, raw) : path.normalize(raw));
  while (full.length > 1 && (full.endsWith('/') || full.endsWith('\\')) && !/^[a-zA-Z]:[\\/]$/.test(full)) full = full.slice(0, -1);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

export function normalizeArgs(value: unknown, workspaceRoot: string | null, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => normalizeArgs(v, workspaceRoot, key));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = normalizeArgs(v, workspaceRoot, k);
    return out;
  }
  if (typeof value === 'string') return PATH_KEYS.has(key.toLowerCase()) ? canonicalPath(value, workspaceRoot) : value;
  return value;
}

export function argsHash(args: unknown): string {
  return crypto.createHash('sha256').update(canonical(args)).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

/** The attempts this one continues, nearest first (the chain follows predecessorAttemptId). */
export function predecessorChain(db: CoreDatabase, attemptId: string, max = 16): string[] {
  const chain: string[] = [];
  let cursor = db.get<{ predecessorAttemptId: string | null }>('SELECT predecessorAttemptId FROM attempts WHERE id = ?', [attemptId])?.predecessorAttemptId ?? null;
  while (cursor && chain.length < max && !chain.includes(cursor)) {
    chain.push(cursor);
    cursor = db.get<{ predecessorAttemptId: string | null }>('SELECT predecessorAttemptId FROM attempts WHERE id = ?', [cursor])?.predecessorAttemptId ?? null;
  }
  return chain;
}

// ---------------------------------------------------------------- semantic twins (M2: reworded repeats)

const tokens = (s: unknown): string[] => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
/** Word overlap of two texts (Jaccard over distinct words); two empty texts are the same. */
function similarity(a: unknown, b: unknown): number {
  const x = new Set(tokens(a)); const y = new Set(tokens(b));
  if (!x.size && !y.size) return 1;
  let both = 0; for (const t of x) if (y.has(t)) both += 1;
  return both / (x.size + y.size - both);
}
const stripReplyPrefix = (s: unknown): string => String(s ?? '').replace(/^(\s*(re|aw|fwd?|wg)\s*:\s*)+/i, '');
const emails = (a: unknown): string[] => (Array.isArray(a) ? a : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean).sort();
const REMINDER_TOLERANCE_MS = 5 * 60_000;

/** The instant a reminder call means, from its own arguments and when it was made (inMinutes is relative to that moment). */
function reminderDueMs(args: Record<string, unknown>, at: string): number | null {
  try {
    if (args.date && args.time) { const t = new Date(`${String(args.date)}T${String(args.time)}`).getTime(); return Number.isNaN(t) ? null : t; }
    if (args.inMinutes !== undefined) { const base = new Date(at).getTime(); return Number.isNaN(base) ? null : base + Number(args.inMinutes) * 60_000; }
    if (args.dueAt) { const t = new Date(String(args.dueAt)).getTime(); return Number.isNaN(t) ? null : t; }
  } catch { /* unparseable: not comparable */ }
  return null;
}
function eventStartMs(v: unknown): number | null { const t = new Date(String(v ?? '')).getTime(); return Number.isNaN(t) ? null : t; }

/**
 * Whether two calls of the same consequential tool ask for the same real-world thing in different words: a reminder
 * with the same subject at the same time, an event with the same title and start, a draft to the same people with the same
 * subject, a note, promise or routine with the same wording. Conservative on purpose (a clear overlap, not a hunch), because
 * a false match only asks the person once, while a false miss repeats an email or event.
 */
export function semanticallySame(tool: string, a: Record<string, unknown>, aAt: string, b: Record<string, unknown>, bAt: string): boolean {
  switch (tool) {
    case 'create_reminder': {
      const x = reminderDueMs(a, aAt); const y = reminderDueMs(b, bAt);
      return x !== null && y !== null && Math.abs(x - y) <= REMINDER_TOLERANCE_MS && similarity(a.title, b.title) >= 0.75;
    }
    case 'calendar_create_event': case 'calendar_update_event': case 'calendar_delete_event': {
      if (tool !== 'calendar_create_event') return String(a.eventId ?? '') !== '' && a.eventId === b.eventId && JSON.stringify(a) === JSON.stringify(b);
      const x = eventStartMs(a.start); const y = eventStartMs(b.start);
      const sameStart = x !== null && y !== null ? Math.abs(x - y) <= 60_000 : String(a.start ?? '').trim() === String(b.start ?? '').trim();
      return sameStart && similarity(a.title, b.title) >= 0.75;
    }
    case 'gmail_create_draft': {
      const ra = [...emails(a.to), ...emails(a.cc)].join(','); const rb = [...emails(b.to), ...emails(b.cc)].join(',');
      return ra !== '' && ra === rb && similarity(stripReplyPrefix(a.subject), stripReplyPrefix(b.subject)) >= 0.8 && String(a.threadId ?? '') === String(b.threadId ?? '');
    }
    case 'create_note': return similarity(a.title, b.title) >= 0.75 && similarity(a.body, b.body) >= 0.85;
    case 'create_commitment': return similarity(a.title, b.title) >= 0.75 && String(a.relatedId ?? '') === String(b.relatedId ?? '');
    case 'schedule_task': return similarity(a.title, b.title) >= 0.75 && String(a.dailyTime ?? '') === String(b.dailyTime ?? '') && String(a.date ?? '') === String(b.date ?? '') && String(a.time ?? '') === String(b.time ?? '') && ['weekdays', 'weekOfMonth', 'monthDay', 'months', 'everyDays', 'everyHours', 'everyMinutes', 'from', 'to', 'until', 'whenMail', 'whenFolder', 'minutesBeforeEvent', 'whenCalendarChanges'].every((k) => String(a[k] ?? '') === String(b[k] ?? ''));
    default: return false;
  }
}

/**
 * What Core's own records say about an action whose outcome the journal could not settle (it started, the process died).
 *   'happened'      a matching record exists, created at or after the earlier call began
 *   'not_happened'  Core owns this store and holds no such record
 *   'unverifiable'  the effect lives outside Core (email, calendar): fail closed, the person decides
 */
export function reconcileOwnAction(db: CoreDatabase, tool: string, args: Record<string, unknown>, since: string): { state: 'happened' | 'not_happened' | 'unverifiable'; id?: string } {
  const from = new Date(new Date(since).getTime() - 60_000).toISOString();
  try {
    if (tool === 'create_reminder') {
      const due = reminderDueMs(args, new Date().toISOString());
      const rows = db.all<{ id: string; title: string; dueAt: string }>("SELECT id, title, dueAt FROM everyday_reminders WHERE status != 'cancelled' AND createdAt >= ?", [from]);
      const hit = rows.find((r) => similarity(r.title, args.title) >= 0.75 && (due === null || Math.abs(new Date(r.dueAt).getTime() - due) <= REMINDER_TOLERANCE_MS + 60_000 * 60));
      return hit ? { state: 'happened', id: hit.id } : { state: 'not_happened' };
    }
    if (tool === 'create_note') {
      const rows = db.all<{ id: string; title: string; body: string }>('SELECT id, title, body FROM everyday_notes WHERE deletedAt IS NULL AND createdAt >= ?', [from]);
      const hit = rows.find((r) => similarity(r.body, args.body) >= 0.85);
      return hit ? { state: 'happened', id: hit.id } : { state: 'not_happened' };
    }
    if (tool === 'create_commitment') {
      const rows = db.all<{ id: string; title: string }>('SELECT id, title FROM commitments WHERE createdAt >= ?', [from]);
      const hit = rows.find((r) => similarity(r.title, args.title) >= 0.75);
      return hit ? { state: 'happened', id: hit.id } : { state: 'not_happened' };
    }
    if (tool === 'schedule_task') {
      const rows = db.all<{ id: string; title: string }>('SELECT id, title FROM scheduled_tasks WHERE enabled = 1 AND createdAt >= ?', [from]);
      const hit = rows.find((r) => similarity(r.title, args.title) >= 0.75);
      return hit ? { state: 'happened', id: hit.id } : { state: 'not_happened' };
    }
  } catch { return { state: 'unverifiable' }; }
  return { state: 'unverifiable' };
}

/**
 * Record-creating tools whose identical repeat inside ONE turn is never what the person asked for (Build 326: the same
 * reminder, note, promise, memory, phone message, routine, draft or event created up to three times in one turn). Left out
 * on purpose, because repeating them with the same arguments can be intended: open_app, operate_* and desktop_act (a click
 * or key press), run_checks / run_command (verification after a fix), write_file / move_file (a later edit makes the same
 * call meaningful again), windows_* and play_media (volume or track steps), gmail_send_draft (bound to its draft digest and
 * covered by externalActionGuard), the update_/delete_ tools, and schedule_task: it has its own duplicate handling, which
 * also catches a reworded repeat and answers "Already scheduled" (core/test/scheduleOnceNotNow.test.ts).
 */
export const ONCE_PER_TURN_TOOLS: ReadonlySet<string> = new Set([
  'create_reminder', 'create_note', 'create_commitment', 'memory_remember', 'send_to_phone',
  'gmail_create_draft', 'calendar_create_event',
]);

/**
 * The earlier identical call, if any. `includeCurrent` also looks at THIS attempt, and then only at calls that already
 * succeeded in it (a call still running or without an outcome is not a twin inside the same turn).
 */
export function findPriorTwin(db: CoreDatabase, attemptId: string, toolName: string, args: Record<string, unknown>, workspaceRoot: string | null = null, includeCurrent = false): PriorTwin | null {
  const chain = predecessorChain(db, attemptId);
  if (includeCurrent) chain.unshift(attemptId);
  if (!chain.length) return null;
  const rows = db.all<{ id: string; attemptId: string; argsSummary: string; status: string; startedAt: string; endedAt: string | null; result: string | null }>(
    `SELECT ti.id, ti.attemptId, ti.argsSummary, ti.status, ti.startedAt, ti.endedAt, tj.resultText AS result
       FROM tool_invocations ti LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id
      WHERE ti.attemptId IN (${chain.map(() => '?').join(',')}) AND ti.toolName = ? AND ti.status IN ('succeeded','pending','outcome_unknown')
      ORDER BY ti.startedAt DESC`,
    [...chain, toolName],
  ).filter((r) => !(includeCurrent && r.attemptId === attemptId && r.status !== 'succeeded'))
    // The person was shown this very call and said that it may be done again.
    .filter((r) => r.status === 'succeeded' || !repeatAllowed(db, r.id));
  const wanted = canonical(normalizeArgs(args, workspaceRoot));
  const wantedRaw = argsHash(args);
  let unknown: PriorTwin | null = null;
  for (const r of rows) {
    let theirs: unknown; try { theirs = JSON.parse(r.argsSummary); } catch { continue; }
    // Arguments over the storage bound were stored as {truncated, argsHash}: compare by hash, never skip them (audit: a large
    // write could be repeated because its twin could not be read).
    const t = theirs as { truncated?: boolean; argsHash?: string };
    if (t && t.truncated) { if (!t.argsHash || t.argsHash !== wantedRaw) continue; }
    else if (canonical(normalizeArgs(theirs, workspaceRoot)) !== wanted) continue;
    // A call Core or the owner REFUSED is stored 'succeeded' (no error result) but nothing happened: it is not 'done' (review finding).
    if (r.status === 'succeeded' && REFUSED_PATTERN.test(String(r.result ?? '').split('\n')[0])) continue;
    if (r.status === 'succeeded') return { kind: 'done', ...(r.attemptId === attemptId ? { sameTurn: true } : {}), invocationId: r.id, attemptId: r.attemptId, at: r.endedAt ?? r.startedAt, resultExcerpt: String(r.result ?? '').slice(0, 300) };
    unknown ??= { kind: 'unknown', invocationId: r.id, attemptId: r.attemptId, at: r.startedAt, resultExcerpt: '' };
  }
  if (unknown) return unknown;
  // No identical call. The same request reworded (another title wording, another time spelling, reordered recipients) is
  // still the same action: match it by meaning for the tools where that is well defined.
  for (const r of rows) {
    let theirs: Record<string, unknown>; try { theirs = JSON.parse(r.argsSummary); } catch { continue; }
    if (!theirs || (theirs as { truncated?: boolean }).truncated) continue;
    if (!semanticallySame(toolName, args, new Date().toISOString(), theirs, r.startedAt)) continue;
    if (r.status === 'succeeded' && REFUSED_PATTERN.test(String(r.result ?? '').split('\n')[0])) continue;
    if (r.status === 'succeeded') return { kind: 'done', semantic: true, ...(r.attemptId === attemptId ? { sameTurn: true } : {}), invocationId: r.id, attemptId: r.attemptId, at: r.endedAt ?? r.startedAt, resultExcerpt: String(r.result ?? '').slice(0, 300) };
    return { kind: 'unknown', semantic: true, invocationId: r.id, attemptId: r.attemptId, at: r.startedAt, resultExcerpt: '' };
  }
  return null;
}

/** The attempt ended because something was taken away from it (a restart, the model server), not because its work was judged wrong. */
const CUT_OFF = /^Interrupted:|ECONNREFUSED|Lost the connection to the local model server|stopped responding before a reply|timed out loading/i;

/** The SHA-256 of a file's bytes, or null when it cannot be read or is too large to hash on every call. */
export function fileSha256(file: string): string | null {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= 50 * 1024 * 1024 ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
  } catch { return null; }
}
/** What the files of a read_file call hold right now, by canonical path: kept with the call (its evidence), so a later write can tell whether they changed. */
export function shasForRead(args: Record<string, unknown>, workspaceRoot: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of readsIn(args)) { const file = canonicalPath(r.filePath, workspaceRoot); const sha = fileSha256(file); if (sha) out[file] = sha; }
  return out;
}
/** Whether the model was given every line of what it asked read_file for: a plain read stops after some hundred lines, and a long result is shortened. */
export function readWhole(details: unknown, shown: number, cap: number): boolean {
  const d = (details ?? {}) as { batch?: unknown[]; startLine?: number; endLine?: number; totalLines?: number; cutLine?: number };
  if (shown > cap || d.cutLine) return false;
  return Array.isArray(d.batch) ? d.batch.every((x) => readWhole(x, 0, cap)) : d.startLine === 1 && typeof d.totalLines === 'number' && Number(d.endLine) >= d.totalLines;
}
/** The reads in one read_file call: one file, or several. `whole` is false for a range of lines. */
function readsIn(args: Record<string, unknown>): Array<{ filePath: string; whole: boolean }> {
  const one = (a: Record<string, unknown>) => ({ filePath: String(a.filePath ?? ''), whole: a.startLine == null && a.endLine == null });
  const list = !args.filePath && Array.isArray(args.files) ? (args.files as unknown[]).slice(0, 10).map((f) => one((f ?? {}) as Record<string, unknown>)) : [one(args)];
  return list.filter((r) => r.filePath);
}

interface FileCall { file: string; at: number; sha: string | null; whole: boolean; finished: boolean }
/** The files an attempt named in its calls of one tool, newest call first. Successful calls; of writes also those whose end was never recorded. */
function filesOf(db: CoreDatabase, attemptId: string, tool: 'read_file' | 'write_file', workspaceRoot: string | null): FileCall[] {
  return db.all<{ argsSummary: string; endedAt: string | null; startedAt: string; status: string; evidence: string | null; result: string | null }>(
    `SELECT ti.argsSummary, ti.endedAt, ti.startedAt, ti.status, ti.evidence, tj.resultText AS result FROM tool_invocations ti LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id
      WHERE ti.attemptId = ? AND ti.toolName = ? AND ti.status IN (${tool === 'write_file' ? "'succeeded','pending','running','outcome_unknown'" : "'succeeded'"}) ORDER BY ti.startedAt DESC, ti.rowid DESC`, [attemptId, tool],
    // A write Core or the owner refused is stored 'succeeded' too, but nothing was written (as in findPriorTwin). Not asked of a read:
    // its result starts with the file's own name and text, and a file about something "declined" would never count as read.
  ).filter((x) => tool !== 'write_file' || !REFUSED_PATTERN.test(String(x.result ?? '').split('\n')[0]))
    .flatMap((x) => {
      try {
        let kept: { fileSha256?: Record<string, string>; readWhole?: boolean } = {};
        try { kept = JSON.parse(x.evidence ?? '{}') as typeof kept; } catch { /* recorded before digests were */ }
        return readsIn(JSON.parse(x.argsSummary) as Record<string, unknown>).map((r) => {
          const file = canonicalPath(r.filePath, workspaceRoot);
          return { file, at: Date.parse(x.endedAt ?? x.startedAt), sha: kept.fileSha256?.[file] ?? null, whole: kept.readWhole ?? r.whole, finished: x.status === 'succeeded' };
        });
      } catch { return []; }
    });
}

/** The file is as this call left or saw it. The digest recorded with the call proves it; without one there is only the old evidence below. */
function asItWas(call: FileCall, slackMs = 0): boolean {
  if (!call.finished) return false;
  const now = call.sha ? fileSha256(call.file) : null;
  return now ? now === call.sha : notNewerThan(call, slackMs);
}
/**
 * OLD EVIDENCE, weaker than a digest: the file's time is not later than the call. For calls recorded before digests were kept, and for files too
 * large to hash. A program that keeps or sets back a file's time defeats it; nothing new should rely on it.
 */
function notNewerThan(call: FileCall, slackMs: number): boolean {
  try { return fs.statSync(call.file).mtimeMs <= call.at + slackMs; } catch { return false; }
}

/**
 * `left`: the files the attempts before this one wrote before they were cut off, still exactly as they left them. Empty after a judged
 * failure, and without the files somebody changed or removed since.
 * `lost`: files an earlier attempt wrote that are changed, gone, of unknown state, or from a judged failure.
 */
function earlierWrites(db: CoreDatabase, attemptId: string, workspaceRoot: string | null): { left: string[]; lost: string[] } {
  const left = new Set<string>(); const seen = new Set<string>();
  for (const id of predecessorChain(db, attemptId)) {
    const cutOff = CUT_OFF.test(db.get<{ f: string | null }>('SELECT failureReason AS f FROM attempts WHERE id = ?', [id])?.f ?? '');
    for (const w of filesOf(db, id, 'write_file', workspaceRoot)) {
      if (seen.has(w.file)) continue; // the latest write of a file decides
      seen.add(w.file);
      if (cutOff && asItWas(w, 2_000)) left.add(w.file);
    }
  }
  return { left: [...left], lost: [...seen].filter((f) => !left.has(f)) };
}

/**
 * A model never writes the same document twice word for word, so the twin check above misses it (live 2026-12-22: Pandesh was killed
 * right after a mission step wrote its document, and the continued step wrote another one over it). The continued attempt has to read
 * such a file first; then it may change it. Returns the refusal, or null when the write may run.
 *
 * It holds for every file an earlier attempt of the chain wrote, or began to write, that is there now:
 *  - unchanged since: read first, except after a judged failure, whose own work may be done anew without looking;
 *  - changed since (the person, another program): read first, whatever ended the earlier attempt;
 *  - gone: nothing can be lost, it may be written again.
 * The read has to be of the file as it is at the moment of the write: if it changed again after that, it is read again. A whole rewrite
 * needs a read of the whole file; a find/replace keeps everything it does not name, so a read of some lines is enough for it.
 * What stays open: a change in the moment between this check and the write itself. A write that waits for a card is checked once more
 * after the answer (piAgentEngine, staleWriteText).
 */
export function unreadEarlierWrite(db: CoreDatabase, attemptId: string, args: Record<string, unknown>, workspaceRoot: string | null): string | null {
  const wanted = canonicalPath(String(args.filePath ?? ''), workspaceRoot);
  if (!wanted || !fs.existsSync(wanted)) return null;
  let earlier: { write: FileCall; cutOff: boolean } | null = null;
  for (const id of predecessorChain(db, attemptId)) {
    const write = filesOf(db, id, 'write_file', workspaceRoot).find((w) => w.file === wanted); // the latest write decides
    if (write) { earlier = { write, cutOff: CUT_OFF.test(db.get<{ f: string | null }>('SELECT failureReason AS f FROM attempts WHERE id = ?', [id])?.f ?? '') }; break; }
  }
  if (!earlier) return null;
  const unchanged = asItWas(earlier.write, 2_000);
  if (unchanged && !earlier.cutOff) return null;
  const name = path.basename(wanted);
  const rewrite = typeof args.find !== 'string';
  const own = [...filesOf(db, attemptId, 'read_file', workspaceRoot), ...filesOf(db, attemptId, 'write_file', workspaceRoot)].filter((x) => x.file === wanted && x.finished);
  const seen = own.filter((x) => x.whole || !rewrite);
  if (seen.some((x) => asItWas(x))) return null;
  const keep = 'What was changed must be kept: change only the part you mean with find and replace, or write the whole file with those changes in it.';
  if (seen.length) return `Not written: ${name} was changed again after you read it. Call read_file on it once more. ${keep}`;
  if (own.length) return `Not written: you have read only some lines of ${name}, and writing the whole file would replace the rest too. Read all of it with read_file, or, when it is too long for one read, change only the part you mean with find and replace.`;
  if (!earlier.write.finished) return `Not written: this same task had begun to write ${name} before it was cut off, and the file is there now. Pandesh cannot tell whether it is that text or somebody's change. Call read_file on it now and check it against what was asked. ${keep}`;
  if (!unchanged) return `Not written: ${name} was written by this same task before, and it was changed since by somebody else. Call read_file on it now. ${keep}`;
  return `Not written: ${name} was already written by this same task before it was cut off, and it is still on disk as it was left. Call read_file on it now and check it against what was asked. If it is right, do not write it again: say it is there and go on. Only if something is missing or wrong, write the corrected file.`;
}

/**
 * The files that make a continued attempt's work complete although it wrote nothing itself, or none. All of it must hold: everything the
 * cut-off attempt wrote is unchanged on disk and was read again by this attempt, whole, and is still as it was read; every file the brief
 * names is one of those, or was read (an input) and has not changed since; and the deliverable ledger misses nothing. The names are checked besides the ledger, because it takes only the first
 * file of "create a.md and b.md". In doubt none: the step then stays "not done" and is shown with that caveat.
 */
export function completeFromCutOff(db: CoreDatabase, attemptId: string, brief: string, workspaceRoot: string | null): string[] {
  const { left, lost } = earlierWrites(db, attemptId, workspaceRoot);
  if (!workspaceRoot || !left.length || lost.length) return [];
  const reads = filesOf(db, attemptId, 'read_file', workspaceRoot);
  if (!left.every((f) => reads.some((x) => x.file === f && x.whole && asItWas(x)))) return [];
  const read = new Set([attemptId, ...predecessorChain(db, attemptId)].flatMap((id) => filesOf(db, id, 'read_file', workspaceRoot)).filter((x) => asItWas(x)).map((x) => x.file));
  const known = new Set([...left, ...read].map((f) => path.basename(f).toLowerCase()));
  if (!fileNamesIn(brief).every((name) => known.has(path.basename(name).toLowerCase()))) return [];
  const ledger = deliverableLedger({ requestText: brief, workspace: workspaceRoot, writtenFiles: left, unchangedFiles: left, turnStartMs: Date.now() });
  return ledger.missing.length ? [] : left;
}

export function replayRefusal(twin: PriorTwin, toolName: string): string {
  if (twin.sameTurn) {
    return `Already done in this turn: this ${twin.semantic ? 'same ' + toolName + ' request (in other words)' : 'exact ' + toolName + ' call'} already succeeded earlier in this turn at ${twin.at}${twin.resultExcerpt ? ` (it returned: ${twin.resultExcerpt.replace(/\s+/g, ' ')})` : ''}. It was NOT repeated. Do not call it again; tell the user it is done once.`;
  }
  return twin.kind === 'done'
    ? `Already done: this ${twin.semantic ? 'same ' + toolName + ' request (in other words)' : 'exact ' + toolName + ' call'} succeeded in the interrupted attempt ${twin.attemptId} at ${twin.at}${twin.resultExcerpt ? ` (it returned: ${twin.resultExcerpt.replace(/\s+/g, ' ')})` : ''}. It was NOT repeated. Continue with what is still missing, and do not report it as done again by doing it twice.`
    : `Not repeated: this ${twin.semantic ? 'same ' + toolName + ' request (in other words)' : 'exact ' + toolName + ' call'} was STARTED in the interrupted attempt ${twin.attemptId} at ${twin.at} but its outcome was never recorded, so Pandesh cannot tell whether it happened and will not repeat it on its own. Do NOT call it again. If a read tool can show the real state, check it and report what you find; otherwise tell the user plainly that this step may or may not have been done and ask them whether to repeat it.`
}

/**
 * Operation-level reconciliation for a file write: the real file decides, not the journal. A crash can fall between the side
 * effect and the journal commit, so "the journal has no outcome" says nothing about the disk.
 *   'in_place'  the file already holds exactly this content: writing again changes nothing (treated as done)
 *   'differs'   the file is missing or holds other content: the earlier write did not (fully) happen or was changed since
 */
/**
 * What the disk says about a file write that may or may not have happened:
 *   in_place       the content asked for is there: done
 *   missing        the file is not there: a whole-file write did not happen and may run
 *   differs        an anchored change is still to do (the old text is there exactly once): may run
 *   other_content  a whole-file write, and the file exists with OTHER content. Core cannot tell an interrupted write that never
 *                  started from a file the person edited afterwards, so it is never overwritten on its own (review 2026-12-17).
 *   unverifiable   Core cannot tell
 */
export type FileWriteState = 'in_place' | 'missing' | 'differs' | 'other_content' | 'unverifiable';
/** The states in which a write recorded as "started, outcome unknown" certainly did not happen, so it may run. */
export const fileWriteNotDone = (state: FileWriteState): boolean => state === 'missing' || state === 'differs';

export function reconcileFileWrite(args: Record<string, unknown>, workspaceRoot: string | null): FileWriteState {
  const raw = typeof args.filePath === 'string' ? args.filePath : typeof args.path === 'string' ? args.path : '';
  const anchored = typeof args.find === 'string' && typeof args.replace === 'string';
  if (!raw || (typeof args.content !== 'string' && !anchored)) return 'unverifiable';
  try {
    const full = path.isAbsolute(raw) ? path.resolve(raw) : (workspaceRoot ? path.resolve(workspaceRoot, raw) : null);
    if (!full) return 'unverifiable';
    if (!fs.existsSync(full)) return 'missing';
    const have = fs.readFileSync(full, 'utf8');
    const norm = (t: string) => t.replace(/\r\n/g, '\n');
    // Build 326: an anchored change (find/replace). Done when the new text is there and the old text is gone; still to do
    // when the old text is there once; anything else (both, neither, several) Core cannot tell.
    if (anchored && typeof args.content !== 'string') {
      const text = norm(have);
      const find = norm(String(args.find));
      const replace = norm(String(args.replace));
      const finds = find ? text.split(find).length - 1 : 0;
      // A find that was only quoted differently may still be waiting: without this a deletion would read as done.
      const forgiven = finds === 0 && find ? resolveAnchoredEdit(have, String(args.find), String(args.replace)) : null;
      // All places are changed in one write: one of the old ones left means that it did not happen.
      if (args.replaceAll === true && finds > 0 && !replace.includes(find)) return 'differs';
      if (forgiven?.ok && norm(forgiven.content) !== text) return replace === '' || !text.includes(replace) ? 'differs' : 'unverifiable';
      if (finds === 0 && (replace === '' || text.includes(replace))) return 'in_place';
      if (finds === 1 && (replace === '' || !text.includes(replace) || find.includes(replace))) return 'differs';
      return 'unverifiable';
    }
    if (args.append === true) return withAdded(full, have, realLineBreaks(full, String(args.content))) === null || norm(have).trimEnd().endsWith(norm(realLineBreaks(full, String(args.content))).trim()) ? 'in_place' : 'differs';
    return have === args.content || norm(have) === norm(String(args.content)) ? 'in_place' : 'other_content';
  } catch { return 'unverifiable'; }
}

/** Tools that make one file, named in `output`. */
const MAKES_ONE_FILE: ReadonlySet<string> = new Set(['create_office_document', 'office_app_edit', 'export_document_pdf', 'pdf_merge', 'pdf_extract_pages']);

/**
 * "Already done" about a file is a statement about the disk, not about the record (dry run 2026-12-23: a finished file was broken by somebody
 * else, the job wrote the right text back word for word, and was told "Already done" round after round while the broken file lay there).
 * Asked when an earlier attempt of the chain made exactly this call. Null: the disk does not show its result any more, so the call may run, and the
 * tool's own rules hold (a move or a copy overwrites nothing; a write over somebody's change needs a read first, unreadEarlierWrite). A text: it
 * may not run yet, and why. 'done': its result is there, or Core cannot tell (no file named, an edit whose traces are not clear, a tool that
 * acts outside the disk): then the record counts as before, and what goes out is never repeated.
 */
export function earlierFileResult(db: CoreDatabase, attemptId: string, toolName: string, args: Record<string, unknown>, twin: PriorTwin, workspaceRoot: string | null): 'done' | null | { refusal: string } {
  if (twin.kind !== 'done') return 'done';
  const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  if (toolName === 'write_file') {
    const state = reconcileFileWrite(args, workspaceRoot);
    return state === 'missing' || state === 'differs' || state === 'other_content' ? null : 'done';
  }
  if (toolName === 'move_file' || toolName === 'copy_file') {
    const from = canonicalPath(String(args.from ?? ''), workspaceRoot); const to = String(args.to ?? '');
    if (!from || !to) return 'done';
    // "to" is a place in the folder, a folder that takes the file, or only a new name beside the old one.
    const there = [canonicalPath(to, workspaceRoot), path.join(canonicalPath(to, workspaceRoot), path.basename(from)), path.join(path.dirname(from), to)].filter(isFile);
    if (toolName === 'move_file') return there.length && !isFile(from) ? 'done' : null;
    const sha = fileSha256(from);
    return there.some((p) => sha !== null && fileSha256(p) === sha) ? 'done' : null;
  }
  if (!MAKES_ONE_FILE.has(toolName) || typeof args.output !== 'string' || !args.output.trim()) return 'done';
  const file = canonicalPath(args.output, workspaceRoot);
  if (!isFile(file)) return null;
  // These leave no digest: the file's own time tells whether it was changed after the call.
  if (notNewerThan({ file, at: Date.parse(twin.at), sha: null, whole: true, finished: true }, 2_000)) return 'done';
  if (filesOf(db, attemptId, 'read_file', workspaceRoot).some((r) => r.file === file && asItWas(r))) return null;
  return { refusal: `Not done: ${path.basename(file)} was made by this same task before, and it was changed since. Call read_file on it now. What was changed must be kept: leave the file as it is when it is right, and make it again only if something is wrong.` };
}

/** Tools whose outcome can be checked against real state by Core itself. Everything else that is consequential fails closed. */
export const RECONCILABLE_TOOLS: ReadonlySet<string> = new Set(['write_file']);
/** Records in Core's own stores: reconcileOwnAction finds out whether an unfinished one exists, and a reworded repeat is recognised. */
const OWN_RECORD_TOOLS: ReadonlySet<string> = new Set(['create_reminder', 'create_note', 'create_commitment', 'schedule_task']);
/**
 * External actions Core puts on record when they are done (externalActionGuard, by connector and exact arguments) and also recognises in other
 * words (semanticallySame), so a finished one is not repeated by a reworded call. A mail draft is not among them: it is not put on record.
 */
const RECOGNISED_EXTERNAL_TOOLS: ReadonlyMap<string, string> = new Map([['calendar_create_event', 'google_calendar']]);
export const COMMAND_TOOLS: ReadonlySet<string> = new Set(['run_checks', 'run_command']);
/** A failure whose text says that nothing was done: something it needed was not there, or the call itself was not valid. */
const NOTHING_DONE = /not found|does not exist|no such (?:file|tool)|ENOENT|\b(?:is|are) (?:required|missing|invalid)\b|invalid (?:argument|request|path)|not connected|NOT (?:DONE|WRITTEN|OPENED|MOVED|SENT|RUN)\b/i;
/** ... unless it also says that the end was not seen. */
const END_NOT_SEEN = /timed? ?out|timeout|ECONNRESET|ECONNABORTED|EPIPE|socket hang up|connection (?:was )?(?:lost|reset|closed)|aborted/i;

/**
 * The tools of this attempt whose effect a second run could repeat or leave half done, because Core can neither check it against real
 * state nor recognise its repeat. Empty means: the task may be run again by itself. Safe is only what is known to be safe; every other
 * tool is named here, also one nobody has listed (a custom agent's, a new one).
 *  - tools that only look (READ_TOOLS) and Pandesh's own bookkeeping;
 *  - file writes and Core's own records: Core looks at the real state, whatever the journal says;
 *  - an event that finished and is itself on record, with these arguments (externalActionGuard): its repeat is refused, also in other words;
 *  - a command: only one that is known to read (isNonMutatingShellCommand);
 *  - everything else (sends, installs, moves, deletes, clicks, delegated work): never. The same call would be refused, but a model words
 *    it differently the second time. One that was refused, or whose failure says that nothing was done, does not count.
 */
export function notSafeToRepeat(db: CoreDatabase, attemptId: string): string[] {
  // Each call by its own arguments. (Not by attempt: the record sits on the helper attempt the connector call ran under.) Arguments too long to be kept prove nothing.
  const onRecord = (tool: string, argsJson: string): boolean => {
    try {
      const args = JSON.parse(argsJson) as Record<string, unknown>;
      return args.truncated !== true && externalActionDone(db, externalActionFingerprint(RECOGNISED_EXTERNAL_TOOLS.get(tool)!, tool, args)) !== null;
    } catch { return false; }
  };
  return namesOf(changingCalls(db, attemptId).filter((r) => {
    if (COMMAND_TOOLS.has(r.toolName)) return true;
    if (r.status === 'failed') return !NOTHING_DONE.test(r.said) || END_NOT_SEEN.test(r.said);
    return !(r.status === 'succeeded' && RECOGNISED_EXTERNAL_TOOLS.has(r.toolName) && onRecord(r.toolName, r.argsSummary));
  }));
}

interface ChangingCall { id: string; toolName: string; status: string; startedAt: string; argsSummary: string; command: string; said: string }
const namesOf = (calls: ChangingCall[]) => [...new Set(calls.map((r) => r.toolName))];
/** The calls of an attempt that changed something, or may have, and that Core can neither look up nor settle by itself. Refused calls are left out. */
function changingCalls(db: CoreDatabase, attemptId: string): ChangingCall[] {
  return db.all<{ id: string; toolName: string; status: string; startedAt: string; argsSummary: string; evidence: string | null; result: string | null }>(
    `SELECT ti.id, ti.toolName, ti.status, ti.startedAt, ti.argsSummary, ti.evidence, tj.resultText AS result FROM tool_invocations ti LEFT JOIN tool_execution_journal tj ON tj.invocationId = ti.id
      WHERE ti.attemptId = ? ORDER BY ti.startedAt`, [attemptId]).flatMap((r) => {
    const tool = r.toolName;
    if (isBookkeepingTool(tool) || READ_TOOLS.has(tool) || RECONCILABLE_TOOLS.has(tool) || OWN_RECORD_TOOLS.has(tool)) return [];
    const said = String(r.result ?? '');
    if (r.status === 'succeeded' && REFUSED_PATTERN.test(said.split('\n')[0])) return []; // refused: nothing happened
    let command = '';
    if (COMMAND_TOOLS.has(tool)) {
      try { command = String((JSON.parse(r.argsSummary) as { command?: unknown }).command ?? ''); } catch { /* too long to be kept: not known to read */ }
      if (isNonMutatingShellCommand(command)) return [];
    }
    return [{ id: r.id, toolName: tool, status: r.status, startedAt: r.startedAt, argsSummary: r.argsSummary, command, said: `${said}\n${r.evidence ?? ''}` }];
  });
}

/**
 * The tools of this attempt of which nobody can say whether their last call happened: it was cut off, or it failed without its end being
 * seen (a send that timed out). `cardAttemptIds` are the attempts its approval cards sit on. Not counted:
 *  - a call that never ran, because its last card was not answered or was refused. The first may be Core's own yes, which did not stand because the
 *    command could not be held in its folder: a list of 47 items ended at the fifth over a command that never started (30 December 2026);
 *  - a command that Windows held inside the mission's own folder (approved under the mission's file permission): it can have changed only
 *    files there, and those are looked at anyway; and a command that ran into its time limit, which was ended and says so;
 *  - a call the person allowed to be done again (repeatAllowed).
 */
export const unknownOutcomes = (db: CoreDatabase, attemptId: string, cardAttemptIds: readonly string[] = [attemptId]): string[] => namesOf(unknownCalls(db, attemptId, cardAttemptIds));
export function unknownCalls(db: CoreDatabase, attemptId: string, cardAttemptIds: readonly string[] = [attemptId]): ChangingCall[] {
  const all = changingCalls(db, attemptId); const calls = all.filter((r) => ['pending', 'running', 'outcome_unknown', 'cancelled'].includes(r.status) || (r.status === 'failed' && !COMMAND_TOOLS.has(r.toolName) && END_NOT_SEEN.test(r.said)));
  if (!calls.length) return [];
  const ids = [...new Set([attemptId, ...cardAttemptIds])];
  const cards = db.all<{ status: string; requestedAt: string; summary: string | null }>(`SELECT status, requestedAt, summary FROM approvals WHERE attemptId IN (${ids.map(() => '?').join(',')}) ORDER BY requestedAt, rowid`, ids)
    .map((c) => { let s: Record<string, unknown> = {}; try { s = JSON.parse(c.summary ?? '{}') as Record<string, unknown>; } catch { /* no facts on it */ } return { ...c, s }; });
  return calls.filter((r) => {
    if (repeatAllowed(db, r.id)) return false;
    const own = cards.filter((c) => c.s.toolName === r.toolName && c.requestedAt >= r.startedAt);
    if (own.length && own.every((c) => c.status !== 'approved')) return false;
    // Its own cards alone: those before the next call of this tool, and for a command those that name it.
    const next = all.find((o) => o.toolName === r.toolName && o.startedAt > r.startedAt)?.startedAt;
    const last = own.filter((c) => (!next || c.requestedAt < next) && (!r.command || c.s.command === r.command)).at(-1);
    if (last && last.status !== 'approved') return false;
    return !(COMMAND_TOOLS.has(r.toolName) && r.command && own.some((c) => c.status === 'approved' && c.s.standingAuthorizationCategory === 'mission_files' && c.s.command === r.command));
  });
}
/** One call in words for the person: what it was, and the short facts in it (to whom, which file, which command). */
export function callInWords(r: Pick<ChangingCall, 'toolName' | 'argsSummary'>): string {
  let args: Record<string, unknown> = {}; try { args = JSON.parse(r.argsSummary) as Record<string, unknown>; } catch { /* only its name then */ }
  const facts = ['to', 'subject', 'title', 'name', 'app', 'command', 'path', 'filePath', 'from', 'target', 'draftId'].flatMap((k) => { const v = args[k]; const t = Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? v : ''; return t.trim() ? [`${k}: ${t.replace(/\s+/g, ' ').trim().slice(0, 100)}`] : []; });
  return `${r.toolName.replace(/_/g, ' ')}${facts.length ? ` (${facts.slice(0, 4).join('; ')})` : ''}`;
}
