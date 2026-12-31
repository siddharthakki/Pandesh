/**
 * What the records and the disk say at the end of a turn. Nothing here asks a model, and nothing here believes the reply:
 * the completion gate (turnEndGate.ts) looks at these facts, and the outcome of the turn is judged by them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { listMessages } from '../domain/conversations';
import { claimedOutputFiles } from './actionClaims';
import { changesSince } from './fileCommit';
import { snapshotFiles } from './delegationVerification';
import { mayTakeBack, type RequestChange } from '../domain/requestChanges';
import { deliverableLedger, fileNamesIn, namedOutputFiles, missingTaskDates, missingTaskDependency, missingTaskPriorities, type LedgerResult } from './deliverableLedger';
import { findLeftovers, replacedValues, type Leftover } from './folderLook';
import { operatorSavePaths } from './operatorCapability';
import { leadsTo } from './pageParts';
import { predecessorChain } from './replayGuard';
import { extractToolResultText } from './replyReading';
import { isConsequentialTool } from './turnOutcome';

export interface Call { tool: string; args?: unknown; status: string; result?: unknown; callId?: string }

const isError = (t: Call): boolean => Boolean((t.result as { isError?: boolean } | undefined)?.isError);
/** The calls that finished and did what they were asked. */
export const succeeded = (calls: readonly Call[]): Call[] => calls.filter((t) => t.status === 'completed' && !isError(t));
const arg = (t: Call, ...names: string[]): string => { const g = (t.args ?? {}) as Record<string, unknown>; return String(names.map((n) => g[n]).find((v) => typeof v === 'string' && v.trim()) ?? '').trim(); };

const MAKES_PICTURES = /^(?:comfyui_generate_image|comfyui_run_workflow|comfyui_save_workflow|image_generate|picture_remove_background|picture_change|blender_run|blender_resume_jobs)$/;

/** What the one way to change a file recorded for this turn, with the hash before and after (fileCommit.ts). */
export const committedFiles = (attemptId: string, since: number): string[] => [...new Set(changesSince(since).filter((c) => c.attemptId === attemptId && c.after !== null && c.after !== c.before).map((c) => c.path))].filter((f) => fs.existsSync(f));

/** Every file this turn put on the disk, whichever tool did it. */
export function filesWritten(calls: readonly Call[], workspace: string): string[] {
  const done = succeeded(calls);
  const there = (list: string[]): string[] => list.filter((p) => fs.existsSync(p));
  return [
    ...done.filter((t) => t.tool === 'write_file').map((t) => arg(t, 'filePath')).filter(Boolean).map((p) => path.resolve(workspace, p)),
    // The save confirmations Pandesh measured on disk name the file an app wrote; no write_file call did.
    ...there(operatorSavePaths(calls as Call[]).map((p) => path.resolve(p))),
    ...there(done.filter((t) => /^(?:office_app_edit|create_office_document)$/.test(t.tool)).map((t) => arg(t, 'output')).filter(Boolean).map((p) => path.resolve(workspace, p))),
    ...there(done.filter((t) => MAKES_PICTURES.test(t.tool))
      .flatMap((t) => [...extractToolResultText(t.result).replace(/\\n/g, '\n').replace(/\\\\/g, '\\').matchAll(/(?:^|\n)(?:File|Saved): ([^\n"]+)/g)].map((m) => m[1].trim()))
      .filter((p) => path.isAbsolute(p))),
  ];
}

/** Writes that found the file as asked: the result is there although nothing changed. */
export const filesUnchanged = (calls: readonly Call[], workspace: string): string[] => calls
  .filter((t) => t.status === 'completed' && t.tool === 'write_file' && /^UNCHANGED:/i.test(extractToolResultText(t.result).trim()))
  .map((t) => path.resolve(workspace, arg(t, 'filePath')));

/** The files and folders the request asks for, against the disk. A schedule set up in this turn makes its own files later. */
/**
 * The request as it stands at the end. What the person named while it ran is wanted too. What only the first wording names and is not there may be
 * exactly what they took back ("call it damsons instead"): then nobody says that it is missing.
 */
function withChanges(first: LedgerResult, requestText: string, changes: readonly RequestChange[], ledgerOf: (text: string) => LedgerResult): LedgerResult {
  if (!changes.length) return first;
  const stem = (f: string) => path.posix.basename(f).replace(/\.[^.]+$/, '').toLowerCase(); const ext = (f: string) => path.extname(f).toLowerCase();
  // Taken back: by words that rename or leave out, by its own name, or because another file of the same kind is named instead.
  const takenBack = (file: string, by: readonly RequestChange[]): boolean => by.some((c) => mayTakeBack(c.text) || (stem(file).length > 2 && c.text.toLowerCase().includes(stem(file))) || (c.correction && fileNamesIn(c.text).some((n) => ext(n) === ext(file))));
  const named = namedOutputFiles(requestText);
  const gone = new Set(first.missing.filter((m) => { const file = named.find((n) => m === n || m.startsWith(`${n} holds exactly`)); return file ? takenBack(file, changes) : /output files, one for each/.test(m) && changes.some((c) => mayTakeBack(c.text)); }));
  const out: LedgerResult = { expected: first.expected.filter((e) => !gone.has(e)), missing: first.missing.filter((m) => !gone.has(m)), present: [...first.present] };
  changes.forEach((c, i) => {
    const l = ledgerOf(c.text); const later = changes.slice(i + 1);
    for (const e of l.expected) {
      if (out.expected.includes(e) || (l.missing.includes(e) && takenBack(e, later))) continue;
      out.expected.push(e); (l.missing.includes(e) ? out.missing : out.present).push(e);
    }
  });
  return out;
}

export function deliverablesNow(q: { db: CoreDatabase; attemptId: string; requestText: string; changes?: readonly RequestChange[]; workspace: string; calls: readonly Call[]; moved: readonly string[]; startTime: number }): LedgerResult {
  const chain = predecessorChain(q.db, q.attemptId);
  let since = q.startTime; let before: string[] = [];
  if (chain.length) {
    // A continued task: what the interrupted attempts wrote counts, from their start on.
    const ids = chain.map(() => '?').join(',');
    const first = q.db.get<{ createdAt: string }>(`SELECT MIN(createdAt) AS createdAt FROM attempts WHERE id IN (${ids})`, chain)?.createdAt;
    if (first && Number.isFinite(Date.parse(first))) since = Math.min(q.startTime, Date.parse(first));
    // Not what they read: 450 guides of the person were searched for broken links, and a finished job was called failed (packaged app, 27 Dec 2026).
    before = q.db.all<{ toolName: string; argsSummary: string }>(`SELECT toolName, argsSummary FROM tool_invocations WHERE attemptId IN (${ids}) AND status = 'succeeded'`, chain).filter((r) => isConsequentialTool(r.toolName))
      .map((r) => { try { const g = JSON.parse(r.argsSummary) as Record<string, unknown>; return String(g.filePath ?? g.output ?? g.outputPath ?? g.path ?? g.to ?? ''); } catch { return ''; } })
      .filter((p) => /\.[a-z0-9]{1,5}$/i.test(p)).map((p) => path.resolve(q.workspace, p));
  }
  const same = [...filesUnchanged(q.calls, q.workspace), ...q.moved];
  const facts = { workspace: q.workspace, writtenFiles: [...before, ...filesWritten(q.calls, q.workspace), ...committedFiles(q.attemptId, q.startTime), ...same], unchangedFiles: same, turnStartMs: since };
  const ledger = withChanges(deliverableLedger({ requestText: q.requestText, ...facts }), q.requestText, q.changes ?? [], (requestText) => deliverableLedger({ requestText, ...facts }));
  const scheduled = q.calls.filter((t) => t.tool === 'schedule_task' && t.status === 'completed').map((t) => arg(t, 'instruction'));
  if (!scheduled.length) return ledger;
  const holds = (text: string, name: string): boolean => text.split('\\').join('/').toLowerCase().includes(name);
  return { ...ledger, missing: ledger.missing.filter((m) => {
    const name = m.split('\\').join('/').trim().toLowerCase().split('/').pop() ?? '';
    return !name || !(scheduled.some((s) => holds(s, name)) || holds(q.requestText, name));
  }) };
}

/** What the file tools of this turn changed, as they recorded it. */
export const diffsOf = (calls: readonly Call[]): Array<{ file: string; diff: string }> => calls.filter((t) => t.status === 'completed').flatMap((t) => {
  const d = (t.result as { details?: { absolutePath?: string; activity?: { diff?: string } } } | undefined)?.details;
  return d?.absolutePath && d.activity?.diff ? [{ file: d.absolutePath, diff: d.activity.diff }] : [];
});

/** A value that was replaced in one file and still stands in another. */
export function leftoversNow(calls: readonly Call[], workspace: string | null, requestText: string, isNew: (file: string) => boolean = () => false): Leftover[] {
  if (!workspace) return [];
  // In a file made in this turn the maker changes its own draft: nobody's value was replaced there. (A paper theatre whose scenes were
  // numbered anew was called PARTLY DONE because "Scene 2" still stood in it, 24 December 2026.)
  return findLeftovers(workspace, replacedValues(diffsOf(calls).filter((d) => !isNew(d.file))), requestText);
}

/** Dates, order and priorities the person gave that the stored tasks do not have. */
export const tasksNotStored = (requestText: string, calls: readonly Call[]): string[] => [...missingTaskDates(requestText, calls), ...missingTaskDependency(requestText, calls), ...missingTaskPriorities(requestText, calls)];

/** Files a workspace holds, by name; read once per question. */
function namesIn(workspace: string): () => Set<string> {
  let names: Set<string> | null = null;
  return () => (names ??= new Set([...snapshotFiles(workspace).keys()].map((k) => path.basename(k).toLowerCase())));
}

const DESCRIBES_BEHAVIOUR = /\b(?:will|would|when(?:ever)?|each time|once you|are saved|is saved|gets? (?:saved|created)|at runtime|on first run)\b/i;

/**
 * Files the reply says exist that are nowhere on the disk. A line about what a program does when it runs is no claim about this
 * turn, and a name taken from a file that was read is that file's word, not the reply's.
 */
export function claimedButMissing(reply: string, calls: readonly Call[], workspace: string): string[] {
  const names = namesIn(workspace); const said = reply.toLowerCase();
  const read = new Set(calls.filter((t) => /^(?:read_file|document_read|list_directory|search_files)$/.test(t.tool))
    .flatMap((t) => `${JSON.stringify(t.args ?? '')} ${extractToolResultText(t.result)}`.match(/[\w.-]+\.[A-Za-z0-9]{1,6}/g) ?? []).map((n) => n.toLowerCase()));
  const inside = (ref: string): boolean => !path.isAbsolute(ref) || !path.relative(workspace, path.resolve(ref)).startsWith('..');
  const there = (ref: string): boolean => {
    const clean = ref.replace(/[\\/]+$/, '');
    return fs.existsSync(path.resolve(workspace, clean)) || (!path.isAbsolute(clean) && fs.existsSync(path.join(workspace, path.basename(clean)))) || names().has(path.basename(clean).toLowerCase())
      // The last word of a name with spaces: "mail to choir - friendly.docx" is there, "friendly.docx" alone never was meant.
      || [...names()].some((n) => n.endsWith(` ${path.basename(clean).toLowerCase()}`) && said.includes(n));
  };
  return [...new Set(reply.split('\n').filter((line) => !DESCRIBES_BEHAVIOUR.test(line)).flatMap((line) => claimedOutputFiles(line)))]
    .filter((f) => inside(f) && !read.has(path.basename(f).toLowerCase()) && !there(f)).slice(0, 3);
}

/** Whether a file the request names is in the folder, or attached to the chat. */
export function inputExists(workspace: string, attachedNames: () => Iterable<string>): (ref: string) => boolean {
  const names = namesIn(workspace);
  let attached: Set<string> | null = null;
  return (ref) => {
    const base = path.basename(ref).toLowerCase();
    if (!attached) { try { attached = new Set([...attachedNames()].map((n) => n.toLowerCase())); } catch { attached = new Set(); } }
    if (attached.has(base)) return true;
    return path.isAbsolute(ref) ? fs.existsSync(ref) : fs.existsSync(path.resolve(workspace, ref)) || names().has(base);
  };
}

/** The last thing the assistant said before this message. */
export function previousAnswer(db: CoreDatabase, conversationId: string | null | undefined): string {
  if (!conversationId) return '';
  try {
    const all = listMessages(db, conversationId).filter((m) => m.role === 'user' || m.role === 'assistant');
    const asked = all.map((m) => m.role).lastIndexOf('user');
    return String([...all.slice(0, asked)].reverse().find((m) => m.role === 'assistant')?.content ?? '');
  } catch { return ''; }
}

/**
 * The pages a changed file belongs to: the page itself, or the pages that load the changed script, style or data, directly or through a
 * script of theirs. A corrected prices.js is seen in the page that shows the prices.
 */
export function pagesOf(changed: readonly string[], root: string): string[] {
  const pages = new Set(changed.filter((f) => /\.html?$/i.test(f)));
  const parts = changed.filter((f) => /\.(?:m?js|css|json|csv|txt|svg)$/i.test(f));
  if (!parts.length) return [...pages];
  const here = [...snapshotFiles(root).keys()].map((k) => (path.isAbsolute(k) ? k : path.resolve(root, k)));
  const read = (f: string): string => { try { return fs.statSync(f).size <= 500_000 ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
  const wanted = parts.map((p) => path.resolve(p));
  const scripts = here.filter((f) => /\.m?js$/i.test(f)).slice(0, 60).map((f) => ({ f, text: read(f) }));
  for (const page of here.filter((f) => /\.html?$/i.test(f)).slice(0, 60)) {
    if (pages.size >= 4) break;
    const text = read(page); const dir = path.dirname(page);
    if (wanted.some((w) => leadsTo(text, page, w)) || scripts.some((s) => leadsTo(text, page, s.f) && wanted.some((w) => leadsTo(s.text, s.f, w, dir)))) pages.add(page);
  }
  return [...pages];
}
