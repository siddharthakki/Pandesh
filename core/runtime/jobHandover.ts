/**
 * The handover of a long job: what Core itself recorded about the work so far, for the next round that starts in a
 * fresh context (keepGoing.ts), and for a "continue" in an ordinary chat.
 *
 * Every line comes from Core's own records: the request (the person's words), the tool journal (what each call did),
 * the tool ledger (calls without a recorded outcome), the approvals, the turn's plan record, and the disk as it is now.
 * The model's last text may ride along as notes, marked as unverified and checked against the records; it never
 * replaces a line above it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getAttempt } from '../domain/attempts';
import { getAttemptContext } from '../domain/attemptContext';
import { getRequest } from '../domain/requests';
import { changesForModel, saidWhileRunning, type RequestChange } from '../domain/requestChanges';
import { listEntriesForAttempt, type JournalEntry } from '../domain/toolJournal';
import { getTurnReceipt } from './turnReceipt';
import { isConsequentialTool, REFUSED_PATTERN } from './turnOutcome';
import { normalizedSignature } from './progressGuard';
import { applyPlanUpdate, type PlanItem } from './turnPlan';
import { PLAN_RECORD_TOOL_NAMES } from './bookkeepingTools';
import { isWorkspaceReadCommand } from '../domain/permissionModes';
import { snapshotFiles } from './delegationVerification';
import { changedInputs, inputsInWords, WORK_IT_IN, type ChangedInput } from './changedInputs';
import { goesOnAsServer, saysServerRuns } from './longCommand';
import { IN_PARTS, mapLines, outlineOf } from './codeOutline';
import { isProgramFile } from './folderCompleteness';
import { onlyOldFaults, ordersRepair } from './oldFaults';

/** The most attempts one job chain is followed over (rounds, plus a resume after a restart). */
export const CHAIN_LIMIT = 64;
/** The full handover: about 1,500 tokens at four characters per token. */
export const HANDOVER_MAX_CHARS = 6_000;
/** The map of the files that were read stands beside the handover: the next round read them all again (29 Dec 2026). */
const WHERE_CHARS = 7_000;

const CHECK_TOOLS: ReadonlySet<string> = new Set(['run_checks', 'run_command']);
/** A line of code or a request tried out on the spot: when it fails, a try failed and no check of the work. */
const TRIED_OUT = /^\s*(?:py(?:thon[\w.]*)?\s+-c|node\s+(?:-e|-p|--eval|--print)|(?:powershell|pwsh)(?:\.exe)?\b.*?\s-c(?:ommand)?|curl(?:\.exe)?)\s/i;
const NOT_DONE_AGAIN = /^(?:Already in place|ALREADY DONE|NOT DONE|Not run)\b/;

export interface HandoverFile { path: string; state: 'created' | 'modified'; onDisk: boolean; bytes: number | null; writes: number }
/** `look`: it only looked something up, so nothing is left undone by it; the next round may want to know, the person does not. */
export interface HandoverFailure { what: string; times: number; why: string; stoppedTheRound: boolean; look: boolean }

export interface HandoverFacts {
  goal: string;
  /** What the person said while it ran: it belongs to the goal. */
  changes: RequestChange[];
  folder: string | null;
  rounds: number;
  modelSteps: number;
  toolCalls: number;
  startedAt: string;
  files: HandoverFile[];
  /** What the job read and somebody else changed since, and what came into its folder after its last call. */
  inputsChanged?: ChangedInput[];
  /** What stands in the work folder since the job began and no file tool wrote: a program of the job made it. By folder, with how many. */
  byCommands: string[];
  /** Checks and commands that ended without an error the last time they ran. */
  checksPassed: string[];
  checksFailing: Array<{ what: string; why: string }>;
  /** Checks that fail with exactly the errors they had before the job changed a file. */
  checksAsBefore: string[];
  actions: Array<{ what: string; times: number }>;
  failures: HandoverFailure[];
  unknown: string[];
  planOpen: string[];
  planDone: string[];
  decisions: string[];
  lastSteps: string[];
  /** What Core's own check of the last round found missing. */
  missing: string | null;
  /** Why Core itself ended the last round early (a loop guard), in its own words. */
  stoppedBy: string | null;
  /** What stands where, as of now, in the longer files the job read. */
  whereInFiles: string[];
  notes: string | null;
  noteConflicts: string[];
  /** Many files, several in each step: how many. A fresh context fell back to one file at a time and took three times as long (packaged app, 27 Dec 2026). */
  perStep: number | null;
}

/** The names in the files themselves, so the line numbers are right after every change. Only inside the work folder. */
function whereIn(files: string[], folder: string | null): string[] {
  if (!folder) return [];
  const root = path.resolve(folder).toLowerCase() + path.sep;
  return mapLines(files.filter((f) => isProgramFile(f) && path.resolve(f).toLowerCase().startsWith(root)).slice(-14).flatMap((f) => {
    try { if (fs.statSync(f).size > 1_000_000) return []; const lines = fs.readFileSync(f, 'utf8').split('\n'); return lines.length < 120 ? [] : [{ name: inFolder(f, folder), of: lines.length, entries: outlineOf(lines.map((l, i): [number, string] => [i + 1, l.replace(/\r$/, '')])) }]; } catch { return []; }
  }), WHERE_CHARS);
}

/** New files that no file tool wrote. More than three in one folder are counted, not listed. */
function madeByCommands(folder: string, since: number, known: readonly string[]): string[] {
  const own = new Set(known.map((f) => path.resolve(f).toLowerCase())); const byFolder = new Map<string, string[]>();
  for (const [rel, stamp] of snapshotFiles(folder)) {
    if (!(Number(stamp.split(':')[1]) >= since) || own.has(path.resolve(folder, rel).toLowerCase()) || /(?:^|\/)(?:__pycache__|\.[^/]+)(?:\/|$)|\.pyc$/.test(rel)) continue;
    const at = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''; byFolder.set(at, [...(byFolder.get(at) ?? []), rel]);
  }
  return [...byFolder].flatMap(([at, list]) => (at && list.length > 3 ? [`${at}/ (${list.length} files)`] : list)).sort().slice(0, 40);
}

/** How many calls the fuller steps of the job held, when it writes many files; null when there is no such rhythm. */
function paceOf(db: CoreDatabase, chain: string[], written: number): number | null {
  if (written < 10) return null;
  const counts = chain.flatMap((id) => db.all<{ n: number | null }>("SELECT json_extract(metadata, '$.toolCalls') AS n FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'model_call' ORDER BY sequence DESC LIMIT 200", [id])).map((r) => Number(r.n) || 0).filter((n) => n > 0).sort((a, b) => a - b);
  const n = counts[Math.floor(counts.length * 0.75)] ?? 0;
  return n >= 4 ? n : null;
}

/** The attempts of one job, oldest first, ending with `attemptId` (follows predecessorAttemptId; bounded and cycle-safe). */
export function jobChain(db: CoreDatabase, attemptId: string): string[] {
  const chain: string[] = [attemptId];
  let cursor: string | null = attemptId;
  while (cursor && chain.length < CHAIN_LIMIT) {
    const prev: string | null = db.get<{ predecessorAttemptId: string | null }>('SELECT predecessorAttemptId FROM attempts WHERE id = ?', [cursor])?.predecessorAttemptId ?? null;
    if (!prev || chain.includes(prev)) break;
    chain.push(prev);
    cursor = prev;
  }
  return chain.reverse();
}

/** Files that earlier rounds of this job made: the job's own work, no document of the person. */
export function madeByEarlierRounds(db: CoreDatabase, attemptId: string): Set<string> {
  const key = (f: string) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
  if (jobChain(db, attemptId).length < 2) return new Set();
  try { return new Set(collectHandover(db, attemptId).files.filter((f) => f.state === 'created').map((f) => key(f.path))); } catch { return new Set(); }
}

const one = (text: unknown, max: number): string => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

function callInShort(e: Pick<JournalEntry, 'toolName' | 'args'>): string {
  const a = e.args as Record<string, unknown>;
  const target = a.filePath ?? a.path ?? a.command ?? a.dirPath ?? a.url ?? a.query ?? a.expression;
  if (typeof target === 'string' && target.trim()) return `${e.toolName} ${one(target, 90)}`;
  if (a.command && typeof a.command === 'object') return `${e.toolName} (a long command)`;
  const json = JSON.stringify(a ?? {});
  return json === '{}' ? e.toolName : `${e.toolName} ${one(json, 90)}`;
}

/** The line of a failed check that says what is wrong; without one, the end of its output. */
function whyItFailed(output: string): string {
  const said = output.split('\n').slice(1).find((l) => /\b(?:error|failed|failure|expected|exception)\b|Error:/i.test(l));
  return said ? one(said, 260) : one(output.replace(/\s+/g, ' ').trim().slice(-259), 260);
}

/** What the person ordered, with what they said while it ran. */
const orderOf = (db: CoreDatabase, chain: string[]): string => [getRequest(db, getAttempt(db, chain[0]).requestId).currentMessage ?? '', ...saidWhileRunning(db, chain).map((c) => c.text)].join('\n');
const commandKey = (command: unknown): string => String(command ?? '').replace(/\s+/g, ' ').trim();

/** The calls of this round without the checks that failed only with errors from before the job changed a file: they say nothing about the work. */
export function withoutOldFaults<T extends { tool: string; args?: unknown }>(db: CoreDatabase, attemptId: string, calls: readonly T[]): T[] {
  if (!calls.some((c) => CHECK_TOOLS.has(c.tool))) return [...calls];
  const chain = jobChain(db, attemptId);
  if (ordersRepair(orderOf(db, chain))) return [...calls];
  const before = new Map<string, string>(); let wrote = false; const old = new Set<string>();
  for (const e of chain.flatMap((id) => listEntriesForAttempt(db, id))) {
    if (CHECK_TOOLS.has(e.toolName)) {
      if (nothingHappened(e)) continue;
      const same = commandKey((e.args as { command?: unknown } | null)?.command); const said = String(e.resultText ?? ''); const failed = e.status !== 'succeeded';
      if (failed && wrote && onlyOldFaults(said, before.get(same))) old.add(same); else old.delete(same); // the last run of a command counts
      if (failed && !wrote && !before.has(same)) before.set(same, said);
    } else if (e.status === 'succeeded' && e.refs.some((r) => r.role === 'created' || r.role === 'modified') || (e.status === 'succeeded' && e.toolName === 'delete_file')) wrote = true;
  }
  return calls.filter((c) => !CHECK_TOOLS.has(c.tool) || !old.has(commandKey((c.args as { command?: unknown } | undefined)?.command)));
}

/** A call the journal holds as succeeded although nothing happened (Core or the person refused it, or it was already there). */
function nothingHappened(e: JournalEntry): boolean {
  const first = String(e.resultText ?? '').split('\n')[0];
  return REFUSED_PATTERN.test(first) || NOT_DONE_AGAIN.test(first);
}

function resolveIn(folder: string | null, file: string): string {
  return path.isAbsolute(file) ? path.normalize(file) : folder ? path.resolve(folder, file) : file;
}

/** File names a text mentions (report.md, src/app.ts): only words that end in a short extension. */
export function fileNamesMentioned(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s"'`(\[])((?:[\w.-]+[\\/])*[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]{0,5})(?=$|[\s"'`)\],;:!?]|\.(?:\s|$))/g)) {
    const name = m[1];
    if (/^\d+(?:\.\d+)+$/.test(name) || /^(?:e\.g|i\.e|etc|vs|approx)$/i.test(name.replace(/\.$/, ''))) continue;
    found.add(name);
  }
  return [...found].slice(0, 24);
}

/** The model's own text of a round: what stands before Core's "NOT done" line in the stored reply. */
function notesOf(db: CoreDatabase, attemptId: string, conversationId: string | null): string | null {
  let content: string | null = null;
  try {
    const messageId = getTurnReceipt(db, attemptId)?.messageId ?? null;
    if (messageId) content = db.get<{ content: string }>('SELECT content FROM conversation_messages WHERE id = ?', [messageId])?.content ?? null;
  } catch { /* no receipt: the latest reply since the round began */ }
  if (content === null && conversationId) {
    const since = getAttempt(db, attemptId).createdAt;
    content = db.get<{ content: string }>("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'assistant' AND createdAt >= ? ORDER BY seq DESC LIMIT 1", [conversationId, since])?.content ?? null;
  }
  if (!content) return null;
  // Core's own lines in the stored reply are no notes of the model.
  const own = content.split(/This task is NOT done:|I could not do this:/)[0].replace(/\*\*(?:Plan steps not ticked off|Checked by Pandesh)[\s\S]*$/i, '').replace(/^\*\*[^*\n]+\*\* \(checked by Pandesh Core\)[^\n]*$/gim, '').trim();
  return own.length > 12 ? own : null;
}

/** A command that shows something and checks nothing, also several in a row ("git status && echo --- && git diff --stat"). */
export function looksOnly(command: unknown, folder: string | null): boolean {
  const all = String(command ?? '').split(/&&|;/).map((c) => c.trim()).filter(Boolean);
  return all.length > 0 && all.every((c) => /^echo\b[^>|]*$/i.test(c) || /^git\s+(?:status|diff|log|show|branch)\b[^>|]*$/i.test(c) || (Boolean(folder) && isWorkspaceReadCommand(c, folder!)));
}

/**
 * A command that ends in a search or a count ("tsc | find /c "error TS"", "npm test | findstr FAIL"). Windows ends those with 1 when nothing was
 * found, which is an answer and no failure: "0 errors" was run again and called "the fix did not make it pass" (30 December 2026).
 */
export function endsInSearch(command: unknown): boolean {
  if (/&&/.test(String(command ?? ''))) return false; // the first part may be the one that failed
  const last = String(command ?? '').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""').split(/\|\||;|(?<![>\d])&(?!\d)/).pop() ?? '';
  return /(?:^|\|)\s*(?:findstr|find(?:\.exe)?\s+(?:\/[cniv]\s+)*""|grep|egrep|rg|select-string|sls)(?![\w-])[^|]*$/i.test(last);
}
/** The program files a check names, when all of them are gone: a note the model deleted after it had used it. */
export function checksOnlyGoneFiles(command: unknown, folder: string | null): boolean {
  const named = [...String(command ?? '').matchAll(/(?<![\w])[\w@./\\:-]+\.(?:[cm]?[jt]sx?|py|ps1|cmd|bat|sh)\b/g)].map((m) => m[0]).filter((p) => !/node_modules/.test(p));
  return named.length > 0 && Boolean(folder) && named.every((p) => !fs.existsSync(path.resolve(folder!, p)));
}

/** The files a delete_file call names: `path`, or `items` with a path each. */
const pathsIn = (args: unknown): string[] => { const a = (args ?? {}) as { path?: unknown; items?: unknown }; return [a.path, ...(Array.isArray(a.items) ? a.items.map((i: { path?: unknown } | null) => i?.path) : [])].filter((p): p is string => typeof p === 'string'); };

/** Everything Core recorded about the job that ends (for now) with `attemptId`. Reads only. */
export function collectHandover(db: CoreDatabase, attemptId: string): HandoverFacts {
  const chain = jobChain(db, attemptId);
  const first = getAttempt(db, chain[0]);
  const request = getRequest(db, first.requestId);
  const context = getAttemptContext(db, attemptId);
  const folder = (context as { workspaceRoot?: string | null }).workspaceRoot ?? null;

  const files = new Map<string, HandoverFile>();
  const checks = new Map<string, { what: string; passed: boolean; why: string; at: number; old?: number | null }>();
  const before = new Map<string, string>(); const repairs = ordersRepair(orderOf(db, chain));
  let lastWrite = 0;
  const actions = new Map<string, { what: string; times: number }>(); const ownTrials = new Set<string>();
  const failures = new Map<string, HandoverFailure>(); const read = new Map<string, string>();
  const steps: string[] = [];
  let toolCalls = 0;
  let plan: PlanItem[] = [];

  for (const id of chain) {
    for (const row of db.all<{ argsSummary: string; status: string }>("SELECT argsSummary, status FROM tool_invocations WHERE attemptId = ? AND toolName = 'update_plan' ORDER BY startedAt ASC, rowid ASC", [id])) {
      if (row.status !== 'succeeded') continue;
      try { const next = applyPlanUpdate(plan, JSON.parse(row.argsSummary)); if (!next.error) plan = next.items; } catch { /* an unreadable plan call changes nothing */ }
    }
    for (const e of listEntriesForAttempt(db, id)) {
      toolCalls += 1;
      const signature = normalizedSignature(e.toolName, e.args);
      const ok = e.status === 'succeeded' && !nothingHappened(e);
      if (ok && e.toolName === 'read_file' && typeof (e.args as { filePath?: unknown }).filePath === 'string') { const full = resolveIn(folder, String((e.args as { filePath?: unknown }).filePath)); read.delete(full.toLowerCase()); read.set(full.toLowerCase(), full); }
      if (PLAN_RECORD_TOOL_NAMES.includes(e.toolName)) continue; // the model's own notes: neither work done nor something that failed
      steps.push(`${callInShort(e)} → ${ok ? 'ok' : e.status === 'succeeded' ? 'not run' : e.status}`);
      // A command that lists or shows files checks nothing: when it fails, no check fails.
      const command = (e.args as { command?: unknown } | null)?.command; const shows = CHECK_TOOLS.has(e.toolName) && typeof command === 'string' && (TRIED_OUT.test(command) || (Boolean(folder) && isWorkspaceReadCommand(command, folder!)));
      if (CHECK_TOOLS.has(e.toolName) && (ok || !shows)) {
        // The same command with another time limit is the same check: a report listed one type check three times (29 Dec 2026).
        const same = commandKey(command); const check = same ? `${same}\n${resolveIn(folder, String((e.args as { workspacePath?: unknown }).workspacePath ?? '') || '.').toLowerCase()}` : signature;
        if (saysServerRuns(String(e.resultText ?? '')) || goesOnAsServer(String(command ?? ''), String(e.resultText ?? ''))) { checks.delete(check); failures.delete(signature); continue; } // up, and no check of anything
        if (nothingHappened(e)) continue; // held back by Core or the person: the last real result stands
        failures.delete(signature);
        const said = String(e.resultText ?? ''); const old = ok || repairs ? null : onlyOldFaults(said, before.get(same));
        if (!ok && !lastWrite && !before.has(same)) before.set(same, said);
        checks.set(check, { what: callInShort(e), passed: ok, why: ok ? '' : whyItFailed(said), at: toolCalls, old });
        continue;
      }
      if (!ok) {
        if (e.status === 'succeeded' && NOT_DONE_AGAIN.test(String(e.resultText ?? ''))) continue; // "already in place" is no failure
        const known = failures.get(signature);
        failures.set(signature, { what: callInShort(e), times: (known?.times ?? 0) + 1, why: one(e.resultText || e.summary, 200), stoppedTheRound: false, look: shows || !isConsequentialTool(e.toolName) });
        continue;
      }
      failures.delete(signature); // it worked in the end
      // What the job itself took away again (its own trial server) is not missing.
      if (e.toolName === 'delete_file' && pathsIn(e.args).length) {
        for (const p of pathsIn(e.args)) {
          const full = resolveIn(folder, p); const key = process.platform === 'win32' ? full.toLowerCase() : full;
          if (files.get(key)?.state === 'created') ownTrials.add(key); else if (!ownTrials.has(key)) actions.set(`gone ${key}`, { what: `delete_file ${inFolder(full, folder)}`, times: 1 });
          files.delete(key);
        }
        lastWrite = toolCalls; continue;
      }
      if (!isConsequentialTool(e.toolName)) continue;
      const fileRefs = e.refs.filter((r) => (r.role === 'created' || r.role === 'modified') && (r.kind === 'file' || r.kind === 'document' || /[\\/]|\.\w{1,6}$/.test(r.id)));
      if (fileRefs.length) {
        lastWrite = toolCalls;
        const inThisCall = new Set<string>();
        for (const r of fileRefs) {
          const full = resolveIn(folder, r.id);
          const key = process.platform === 'win32' ? full.toLowerCase() : full;
          if (inThisCall.has(key)) continue; // one call may name its file twice (as given and resolved)
          inThisCall.add(key);
          const known = files.get(key);
          files.delete(key); // the newest write goes to the end
          files.set(key, { path: full, state: known?.state ?? (r.role === 'created' ? 'created' : 'modified'), onDisk: false, bytes: null, writes: (known?.writes ?? 0) + 1 });
        }
      } else {
        const what = callInShort(e);
        actions.set(signature, { what, times: (actions.get(signature)?.times ?? 0) + 1 });
      }
    }
  }
  for (const f of files.values()) {
    try { const stat = fs.statSync(f.path); f.onDisk = stat.isFile() || stat.isDirectory(); f.bytes = stat.isFile() ? stat.size : null; } catch { f.onDisk = false; }
  }

  // Calls that started and have no recorded outcome (the process died in the middle).
  const unknown: string[] = [];
  for (const id of chain) {
    for (const r of db.all<{ toolName: string; argsSummary: string }>("SELECT toolName, argsSummary FROM tool_invocations WHERE attemptId = ? AND status IN ('pending','outcome_unknown')", [id])) {
      if (!isConsequentialTool(r.toolName)) continue;
      let file = ''; try { const a = JSON.parse(r.argsSummary) as Record<string, unknown>; file = String(a.filePath ?? a.output ?? ''); } catch { /* the raw text is shown */ }
      const full = file ? resolveIn(folder, file) : ''; const known = full ? files.get(process.platform === 'win32' ? full.toLowerCase() : full) : undefined;
      let there = false; try { there = Boolean(full) && fs.statSync(full).size > 0; } catch { /* not there */ }
      if (known && there) continue; // written again since, and on record
      unknown.push(full ? `${r.toolName} ${inFolder(full, folder)}${there ? ' (a file of that name is there now)' : ' (no such file now)'}` : `${r.toolName} ${one(r.argsSummary, 110)}`);
    }
  }

  // A loop guard ended the last round: name the call, so the next round takes another way.
  let stoppedBy: string | null = null;
  const guard = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'progress_guard_stopped' ORDER BY sequence DESC LIMIT 1", [attemptId]);
  if (guard) {
    try {
      const meta = JSON.parse(guard.metadata) as { reason?: string; toolName?: string };
      stoppedBy = one(meta.reason ?? 'a loop guard stopped the round', 240);
      const last = [...failures.values()].reverse().find((f) => f.what.startsWith(String(meta.toolName ?? '\u0000')));
      if (last) last.stoppedTheRound = true;
    } catch { stoppedBy = 'a loop guard stopped the round'; }
  }

  const decisions: string[] = [];
  if (folder) decisions.push(`Work folder: ${folder}`);
  for (const id of chain) {
    for (const a of db.all<{ kind: string; status: string; summary: string }>("SELECT kind, status, summary FROM approvals WHERE attemptId = ? AND status IN ('approved','rejected','expired') ORDER BY requestedAt ASC", [id])) {
      let what = a.kind;
      try { const s = JSON.parse(a.summary) as { toolName?: string; title?: string }; what = String(s.title ?? s.toolName ?? a.kind); } catch { /* the kind says enough */ }
      // The Auto folder's own record of what it covered is no answer of the person to a card.
      if (what === 'authorize_mission') { const line = 'This folder is on Auto: file work inside it needs no card; deletes, installs, sends and anything outside it still ask'; if (!decisions.includes(line)) decisions.push(line); continue; }
      decisions.push(`${a.status === 'approved' ? 'The person said yes to' : a.status === 'rejected' ? 'The person said NO to' : 'The person did not answer'}: ${one(what, 120)}`);
    }
  }

  const notes = notesOf(db, attemptId, request.conversationId ?? null);
  const noteConflicts: string[] = [];
  if (notes) {
    const known = new Set([...files.values()].map((f) => path.basename(f.path).toLowerCase()));
    for (const name of fileNamesMentioned(notes)) {
      const base = path.basename(name).toLowerCase();
      if (known.has(base)) continue;
      const onDisk = folder ? fs.existsSync(resolveIn(folder, name)) : path.isAbsolute(name) && fs.existsSync(name);
      // Only a claim of having made it is a conflict; a file that was merely read or named is not.
      if (!onDisk && new RegExp(`\\b(?:wrote|written|created|saved|generated|made|added|finished|completed|updated)\\b[^.\\n]{0,80}${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^.\\n]{0,60}\\b(?:is|was|has been) (?:written|created|saved|done|finished|complete|ready)\\b`, 'i').test(notes)) {
        noteConflicts.push(`The notes say ${name} was made: Core has no record of a write to it and it is not on disk.`);
      }
    }
    const failing = [...checks.values()].filter((c) => !c.passed && !c.old);
    if (/\b(?:all )?(?:tests?|checks?|build)\b[^.\n]{0,40}\b(?:pass(?:es|ed)?|succeed(?:s|ed)?|green|ok)\b|\bverified\b/i.test(notes)) {
      if (failing.length) noteConflicts.push(`The notes say a check passes: Core's last record of ${failing[0].what} is a FAILURE.`);
      else if (!checks.size) noteConflicts.push('The notes say a check passes: Core recorded no check at all in this job.');
    }
  }

  const modelSteps = chain.reduce((sum, id) => sum + (db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'model_call'", [id])?.n ?? 0), 0);
  return {
    goal: String(request.currentMessage ?? ''),
    changes: saidWhileRunning(db, chain),
    folder,
    rounds: chain.length,
    modelSteps,
    toolCalls,
    startedAt: first.createdAt,
    files: [...files.values()],
    inputsChanged: changedInputs(db, chain, { root: folder, folder: folder ? snapshotFiles(folder).keys() : [] }),
    byCommands: folder && [...checks.values()].some((c) => c.passed) ? madeByCommands(folder, Date.parse(first.createdAt), [...files.values()].map((f) => f.path)) : [],
    checksPassed: [...checks.values()].filter((c) => c.passed).map((c) => (c.at < lastWrite ? `${c.what} (files were written after it: run it again before relying on it)` : c.what)),
    checksFailing: [...checks.values()].filter((c) => !c.passed && !c.old).map((c) => ({ what: c.what, why: c.why })),
    checksAsBefore: [...checks.values()].filter((c) => c.old).map((c) => `${c.what} (${c.old} ${c.old === 1 ? 'error' : 'errors'}, none new)`),
    actions: [...actions.values()],
    failures: [...failures.values()],
    unknown,
    whereInFiles: whereIn([...read.values()], folder),
    planOpen: plan.filter((p) => p.status !== 'completed').map((p) => p.content),
    planDone: plan.filter((p) => p.status === 'completed').map((p) => p.content),
    decisions,
    lastSteps: steps.slice(-5),
    missing: one((getAttempt(db, attemptId).failureReason ?? '').replace(/^(?:Partly done|Interrupted):\s*/, ''), 300) || null,
    stoppedBy,
    notes: notes ? one(notes, 700) : null,
    noteConflicts,
    perStep: paceOf(db, chain, files.size),
  };
}

const inFolder = (file: string, folder: string | null): string => (folder && file.toLowerCase().startsWith(folder.toLowerCase()) ? file.slice(folder.length).replace(/^[\\/]+/, '') : file);
function fileLine(f: HandoverFile, folder: string | null): string {
  const shown = inFolder(f.path, folder);
  return f.onDisk ? `${shown}${f.bytes !== null ? ` (${f.bytes} bytes${f.writes > 1 ? `, written ${f.writes} times` : ''})` : ''}` : `${shown} (written, but NOT on disk now)`;
}

function listOf(items: string[], limit: number, more: string): string {
  if (items.length <= limit) return items.join('; ');
  return `${items.slice(-limit).join('; ')} (and ${items.length - limit} ${more} before these)`;
}

function clampTo(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 60).replace(/\n[^\n]*$/, '')}\n[shortened to fit; the full record is in the execution journal]`;
}

/** What is proven and what is open, as lines (shared by the handover and the closing report). */
function provenLines(f: HandoverFacts, fileLimit: number): string[] {
  const lines: string[] = [];
  const present = f.files.filter((x) => x.onDisk);
  if (present.length) lines.push(`- files on disk now (${present.length}): ${listOf(present.map((x) => fileLine(x, f.folder)), fileLimit, 'more')}`);
  if (f.checksPassed.length) lines.push(`- checks and commands that ended without an error the last time they ran: ${listOf(f.checksPassed, 6, 'more')}`);
  if (f.checksAsBefore?.length) lines.push(`- checks that fail exactly as they did before this job changed anything: ${listOf(f.checksAsBefore, 4, 'more')}`);
  if (f.actions.length) lines.push(`- other completed actions: ${listOf(f.actions.map((a) => `${a.what}${a.times > 1 ? ` ×${a.times}` : ''}`), 8, 'more')}`);
  return lines;
}

/** What the person said NO to is never dropped for a longer list of yeses. */
function decisionLines(decisions: string[]): string[] {
  const no = decisions.filter((d) => /^The person (?:said NO|did not answer)/.test(d)).slice(-6);
  return [...decisions.filter((d) => !no.includes(d)).slice(-(8 - no.length)), ...no];
}

function openLines(f: HandoverFacts): string[] {
  const lines: string[] = [];
  if (f.missing) lines.push(`- Core's check after the last round: ${f.missing}`);
  if (f.planOpen.length) lines.push(`- plan steps not finished: ${listOf(f.planOpen.map((p) => one(p, 120)), 12, 'more')}`);
  for (const c of f.checksFailing.slice(-4)) lines.push(`- check failing now: ${c.what}${c.why ? ` — ${c.why}` : ''}`);
  const gone = f.files.filter((x) => !x.onDisk);
  if (gone.length) lines.push(`- written earlier but missing on disk now: ${listOf(gone.map((x) => fileLine(x, f.folder)), 8, 'more')}`);
  return lines;
}

const unknownLines = (f: HandoverFacts): string[] => f.unknown.slice(0, 6).map((u) => `- ${u}`);

function failureLines(f: HandoverFacts): string[] {
  return f.failures.slice(-8).map((x) => `- ${x.what}${x.times > 1 ? ` — failed ${x.times} times` : ''}: ${x.why || 'no message recorded'}${x.stoppedTheRound ? ' (this call ended the last round: do not repeat it, another way is needed)' : ''}`);
}

export interface HandoverRenderOptions {
  /** 'round': Core goes on by itself; 'continue': the person asked to go on. */
  purpose: 'round' | 'continue';
  /** Shown for a round: "round 3 of at most 16". */
  round?: number;
  maxRounds?: number;
}

/** The full handover, as the next context gets it. Bounded by HANDOVER_MAX_CHARS. */
export function renderHandover(f: HandoverFacts, options: HandoverRenderOptions): string {
  const lines: string[] = [];
  lines.push(options.purpose === 'round'
    ? `HANDOVER (written by Pandesh Core from its own records, not by a model). This job reached the limit of one working round, or a restart cut it off, so it goes on here in a fresh context${options.round ? `: round ${options.round}${options.maxRounds ? ` of at most ${options.maxRounds}` : ''}` : ''}. So far: ${f.rounds} round${f.rounds === 1 ? '' : 's'}, ${f.modelSteps} model steps, ${f.toolCalls} tool calls.`
    : `HANDOVER (written by Pandesh Core from its own records, not by a model). The person asks to go on with the job below, which stopped unfinished after ${f.modelSteps} model steps and ${f.toolCalls} tool calls.`);
  lines.push(`GOAL, in the person's own words:\n${one(f.goal, 1_200)}`);
  if (f.changes.length) lines.push(clampTo(changesForModel(f.changes), 2_000));
  if (f.decisions.length) lines.push(`DECISIONS AND LIMITS OF THE PERSON:\n- ${decisionLines(f.decisions).join('\n- ')}\n- Every permission is as before: nothing wider. What needed a card still needs its card.`);
  if (f.inputsChanged?.length) lines.push(`CHANGED BY SOMEBODY ELSE SINCE THIS JOB USED IT (Core compared the files with what the job read): ${inputsInWords(f.inputsChanged, f.folder)}.\n${WORK_IT_IN}`);
  const proven = provenLines(f, 30);
  lines.push(proven.length ? `DONE AND PROVEN (do not do it again):\n${proven.join('\n')}` : 'DONE AND PROVEN: nothing yet. No file was written and no check passed.');
  if (f.byCommands.length) lines.push(`ALSO NEW IN THE FOLDER, made by programs of this job (not checked): ${few(f.byCommands, 20)}`);
  const open = openLines(f);
  if (open.length) lines.push(`OPEN:\n${open.join('\n')}`);
  if (f.unknown.length) lines.push(`UNVERIFIED (started, and its end is not on record: it may or may not have happened. Look at the real state first. What is there is done; what is missing you do with a new call that does only that. A command that works only inside this folder may simply be run again):\n${unknownLines(f).join('\n')}`);
  const failed = failureLines(f);
  if (failed.length) lines.push(`FAILED, AND WHY:\n${failed.join('\n')}`);
  if (f.stoppedBy) lines.push(`CORE ENDED THE LAST ROUND EARLY: ${f.stoppedBy}. The same call will fail the same way; choose a different way to reach the goal.`);
  if (f.planDone.length) lines.push(`PLAN STEPS THE MODEL TICKED OFF (its own bookkeeping, not proof): ${listOf(f.planDone.map((p) => one(p, 120)), 8, 'more')}`);
  if (f.perStep) lines.push(`PACE: the rounds before made about ${f.perStep} calls in one step: they read several files at once and wrote several in the next step. Go on that way; one file at a time takes several times as long.`);
  if (f.lastSteps.length) lines.push(`LAST STEPS BEFORE THE CUT (oldest first):\n- ${f.lastSteps.join('\n- ')}`);
  // Core's check stands before the notes, so a long record can cut the notes but never leave them unchecked.
  if (f.noteConflicts.length) lines.push(`CORE'S CHECK OF THE MODEL'S NOTES BELOW:\n- ${f.noteConflicts.join('\n- ')}`);
  if (f.notes) lines.push(`THE MODEL'S OWN NOTES FROM THE LAST ROUND (unverified; where they differ from the record above, the record is right):\n${f.notes}`);
  const last = '\n\nGo on with the SAME goal from here. Do not start over and do not ask whether to continue. Do what is still open, check it, and at the end say exactly what exists.';
  const where = f.whereInFiles?.length ? `\n\nWHAT STANDS WHERE in the files this job read (line and name, as of now):\n${f.whereInFiles.join('\n')}\n${IN_PARTS}` : '';
  return clampTo(lines.join('\n\n'), HANDOVER_MAX_CHARS - last.length) + where + last;
}

/**
 * What the last round of a long piece of making is told: the maker has gone, and the one who ordered it looks. A website of 82 steps was called
 * finished with a wrong sum on its last page. Asked to look as a strict guest, the same model named twelve faults and repaired eleven; what it did
 * not find were a claim nobody had made ("everything is halal") and what only a picture shows (test copy, 29 Dec 2026).
 */
export function renderFreshLook(f: HandoverFacts): string {
  const files = f.files.filter((x) => x.onDisk);
  const moved = f.inputsChanged?.length ? `\n\nCHANGED BY SOMEBODY ELSE SINCE IT WAS USED: ${inputsInWords(f.inputsChanged, f.folder)}.\n${WORK_IT_IN}` : '';
  return clampTo(`A FRESH LOOK (from Pandesh Core, not from the user). The work for the request below was made in ${f.toolCalls} steps, and its maker says that it is finished. You did not make it. You are the strict person who ordered it: do not believe the maker, and do not start anew.

1. Take the request apart, sentence by sentence, and look for each whether it is really so. Use the thing as its user would and do not only read its code: run the program; open the page at the width of a phone and of a desk and look at the picture; go every way through to its last step, once with right and once with wrong entries. Compare every sum and every number wherever it stands again.
2. Go through every statement the work makes to its reader: a name, a price, a date, a promise, a word about quality, contents or people. Who said so? What stands in no file of the person and in no word of the request was invented: take it out, or mark it as missing. Text in the wrong language and remarks meant for the maker go too.
3. Look at it with eyes: what covers something else, is crooked, cut off, hard to read, empty or dull?
4. Write your findings down for yourself, the worst first. Then repair them in that order with small changes, and look at each again before you call it repaired. What is good stays as it is.

Your last answer takes the place of the maker's${moved ? ' (first work in what is named at the end)' : ''}: what there is now, what you found and repaired, what you could not look at, and what the person still has to give. If you found nothing, say what you looked at.

MADE (by Core's own record):
${files.slice(0, 40).map((x) => `- ${fileLine(x, f.folder)}`).join('\n')}${files.length > 40 ? `\n- and ${files.length - 40} more` : ''}${moved}${f.changes.length ? `\n\n${clampTo(changesForModel(f.changes), 1_500)}` : ''}${f.decisions.length ? `\n\nDECISIONS AND LIMITS OF THE PERSON:\n- ${decisionLines(f.decisions).join('\n- ')}` : ''}`, HANDOVER_MAX_CHARS);
}

export function durationWords(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return 'under a minute';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** One command or call for a person: without the name of the tool, and short. */
const few = (items: string[], limit: number): string => `${items.slice(0, limit).join(', ')}${items.length > limit ? ` and ${items.length - limit} more` : ''}`;
const plainly = (what: string): string => one(what.replace(/^(?:run_checks|run_command)\s+/, ''), 70);

/**
 * The one closing report of a job that went on by itself: how it ended, how long, what is there, what is open. For a person who was away
 * (live 2026-12-27: it listed the size of every file, the model's own notes as "completed actions", and one failed note as "not done").
 */
export function renderJobReport(f: HandoverFacts, ended: string, nowMs: number): string {
  const lines: string[] = ['**Job report**'];
  lines.push(`**Ended:** ${ended} It took ${durationWords(nowMs - Date.parse(f.startedAt))}${f.rounds > 1 ? `, in ${f.rounds} rounds` : ''}.`);
  const there = f.files.filter((x) => x.onDisk).map((x) => inFolder(x.path, f.folder));
  const done: string[] = [];
  if (f.byCommands.length) done.push(`- made by its programs: ${few(f.byCommands, 12)}`);
  if (there.length) done.push(`- ${f.byCommands.length ? 'written directly' : `${there.length} file${there.length === 1 ? '' : 's'}`}: ${few(there, 12)}`);
  const stale = f.checksPassed.filter((c) => c.includes('(files were written after it'));
  const holds = f.checksPassed.filter((c) => !stale.includes(c));
  if (holds.length) done.push(`- ran without an error: ${few(holds.map(plainly), 4)}`);
  if (stale.length) done.push(`- ${stale.length} earlier command${stale.length === 1 ? '' : 's'} ran without an error too, but files were changed after that`);
  if (f.checksAsBefore?.length) done.push(`- fails exactly as it did before this job: ${few(f.checksAsBefore.map((c) => `${plainly(c.replace(/ \([^()]*\)$/, ''))}${/ \([^()]*\)$/.exec(c)?.[0] ?? ''}`), 4)}`);
  if (f.actions.length) done.push(`- also: ${few(f.actions.map((a) => `${plainly(a.what)}${a.times > 1 ? ` ×${a.times}` : ''}`), 6)}`);
  lines.push(done.length ? `**There now:**\n${done.join('\n')}` : '**There now:** nothing. No file was written and no check passed.');
  if (f.unknown.length) lines.push(`**Please look at this** (it was started, and whether it happened is not on record):\n${unknownLines(f).join('\n')}`);
  const open = openLines(f);
  lines.push(open.length ? `**Still open:**\n${open.join('\n')}` : '**Still open:** nothing that Pandesh knows of.');
  const failed = failureLines({ ...f, failures: f.failures.filter((x) => !x.look) });
  if (failed.length) lines.push(`**Did not work on the way:**\n${failed.join('\n')}`);
  return clampTo(lines.join('\n\n'), 12_000);
}

/** Size of a text in tokens, by the same four-characters estimate the engine uses for its window. */
export const tokensOf = (text: string): number => Math.ceil(text.length / 4);
