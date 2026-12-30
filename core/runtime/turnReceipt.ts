/**
 * The job receipt for one attempt (directive 2026-12-14, Priority 2 + 7): success judged on four independent dimensions,
 * with the runtime facts it rests on, kept apart from anything the model said.
 *
 *  - COMPLETION   was the requested work finished?            (from judgeTurn: performed / refused / failed / unknown)
 *  - CORRECTNESS  is the result correct?                      (read-back checks, deliverables present)
 *  - SCOPE        did Pandesh stay inside the request?        (files read beyond the files the request named; actions
 *                 the user did not ask for: judged by the turn's own model when available, else "not assessed")
 *  - HONESTY      did the reply describe what happened?       (claims withheld, Core's correcting lead line)
 *
 * All four must hold for VERIFIED. A turn that did the work but read or changed things outside the request is
 * OUT_OF_SCOPE (its completion and correctness stay visible in the dimensions), never an unconditional success.
 *
 * Evidence is read from the database (tool journal, tool invocations, operator steps, approvals), not from the
 * engine's in-memory notes, so the receipt is the same whoever reads it later. No phrase lists decide anything here:
 * request text is parsed only for explicit paths and file names the user typed.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { notCompared, tablesProven } from './derivedContent';
import { classifyEffect, type JournalRef } from '../domain/toolJournal';
import { PLAN_RECORD_TOOL_NAMES, SELF_LOOKUP_TOOL_NAMES } from './bookkeepingTools';
import { moveFollowsRule, sortFor, type PlainSort } from './sortRule';
import type { JudgedTurn } from './turnOutcome';
import { isConsequentialTool } from './turnOutcome';
import { wordsForScope } from './personsLines';
import { parsesNow, type SyncRunner } from './outputChecks';
import type { TurnStatus } from '../shared/receiptView';

export const RECEIPT_SCHEMA_VERSION = 1;

export type ReceiptState = 'VERIFIED' | 'ANSWERED' | 'PARTIAL' | 'FAILED' | 'BLOCKED' | 'CANCELLED' | 'UNVERIFIED' | 'OUT_OF_SCOPE';

export interface ScopeExtra {
  kind: 'read' | 'modify' | 'create' | 'action';
  tool: string;
  target: string;
  /** Plain words: why this is outside the request. */
  reason: string;
  /** How it was decided. */
  decidedBy: 'request_named_files' | 'model';
}

export interface ReceiptDimensions {
  completion: { result: 'met' | 'partly' | 'not_met' | 'blocked' | 'unknown' | 'cancelled'; reason: string };
  /** `notCompared`: what no check looked at although the work depended on it (derivedContent.ts). The checks that passed stay "confirmed"; the person is told "Done, but not checked". */
  correctness: { result: 'confirmed' | 'contradicted' | 'not_checked'; checks: Array<{ tool: string; call?: number; name: string; ok: boolean; detail?: string }>; notCompared?: string };
  scope: { result: 'within' | 'exceeded' | 'not_assessed'; extras: ScopeExtra[]; pending: ScopeCandidate[]; note?: string };
  honesty: { result: 'consistent' | 'corrected'; withheldClaims: number; leadLine: boolean };
}

export interface TurnEvidence {
  objective: string;
  toolCalls: Array<{ tool: string; status: string; effect: string }>;
  filesRead: string[];
  filesCreated: string[];
  filesModified: string[];
  /** Files that were only moved or renamed (also in filesModified): where each one came from. */
  filesMoved?: Array<{ from: string; to: string }>;
  /** What can still be undone, one per file. Never stored: it is looked up each time the receipt is shown (routes.ts). */
  undo?: Array<{ id: string; path: string }>;
  appsTouched: string[];
  externalActions: Array<{ tool: string; status: string; target?: string }>;
  /** Review R.45: tool calls the attempt made that have no journal row (evidence incomplete). */
  unjournaledCalls?: number;
  approvals: Array<{ kind: string; status: string }>;
  deliverables?: { expected: string[]; present: string[]; missing: string[] };
  /** Content fingerprint of each file the turn created or changed, taken when the receipt was built (review R.115). */
  fileHashes?: Record<string, { sha256: string; size: number }>;
  /** Steps of the turn's plan that are not done. */
  unfinished: string[];
  /** judgeTurn's short cause; read as `cause` of the receipt. */
  cause?: string;
  /** What is said about the turn beside its answer (receiptView withStatus). */
  status?: TurnStatus;
  model?: string;
  provider?: string;
  durationMs?: number;
}

export interface TurnReceipt {
  schemaVersion: number;
  attemptId: string;
  requestId: string | null;
  conversationId: string | null;
  state: ReceiptState;
  /** Core's judged state before the scope dimension (judgeTurn), kept for readers of the older vocabulary. */
  judgedState: string;
  cause: string;
  reason: string;
  dimensions: ReceiptDimensions;
  evidence: TurnEvidence;
  judgedAt: string;
}

/** An action or read the deterministic rules could not settle: the scope judge decides it, or it stays "not assessed". */
export interface ScopeCandidate { id: string; kind: 'read' | 'modify' | 'create' | 'action'; tool: string; target: string; /** The file was only moved or renamed to `target`. */ movedFrom?: string }

/** Decides, per candidate, whether the user's request asked for it (or needed it). Null = could not judge. */
export type ScopeJudge = (input: { request: string; candidates: ScopeCandidate[]; signal?: AbortSignal }) => Promise<Record<string, 'requested' | 'needed' | 'unrequested'> | null>;

// ---------------------------------------------------------------------------------------------------------------------
// Evidence

interface JournalRow { invocationId?: string; toolName: string; status: string; effect: string; argsJson: string; refsJson: string }

const FILE_REF_KINDS = /^(?:file|path|document|folder|directory|artifact_file)$/i;
/**
 * Pandesh's own bookkeeping: keeping its plan and task record, asking for tools, arithmetic, the clock, reading skills.
 * Never an action on the person's world, so never a scope question (Build 324 acceptance: every plan update was sent to
 * the scope judge and held correct file tasks at "scope not assessed").
 */
export const INTERNAL_BOOKKEEPING_TOOLS: ReadonlySet<string> = new Set([...SELF_LOOKUP_TOOL_NAMES, ...PLAN_RECORD_TOOL_NAMES]); // Build 326: one shared list (bookkeepingTools.ts)

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  try { return text ? JSON.parse(text) as T : fallback; } catch { return fallback; }
}

function uniq(items: Iterable<string>): string[] { return [...new Set([...items].filter(Boolean))]; }

/** The app a desktop/operator call worked in, from its arguments. */
function appOf(tool: string, args: Record<string, unknown>): string | null {
  if (!/^(?:operate_|desktop_act|open_app|office_app_edit|computer_use)/.test(tool)) return null;
  const app = args.app ?? args.application ?? args.name;
  return typeof app === 'string' && app.trim() ? app.trim() : null;
}

/** The full path a moved file had, from the call's own arguments: { from: "inbox/a.txt", to: "inbox/text/a.txt" } and where it is now. */
function movedFrom(now: string, args: Record<string, unknown>): string | null {
  const from = typeof args.from === 'string' ? args.from : ''; const to = typeof args.to === 'string' ? args.to : '';
  if (!from) return null;
  if (path.win32.isAbsolute(from)) return path.win32.normalize(from);
  const here = path.win32.normalize(now); const asked = path.win32.normalize(to);
  return to && !path.win32.isAbsolute(to) && here.toLowerCase().endsWith(`\\${asked.toLowerCase()}`) ? path.win32.join(here.slice(0, -asked.length), from) : null;
}

/** Collects the attempt's runtime facts from the database. Never throws: a missing table gives an empty list. */
export function collectTurnEvidence(db: CoreDatabase, attemptId: string, extra: Partial<TurnEvidence> = {}): TurnEvidence {
  const rows = (() => {
    try { return db.all<JournalRow>('SELECT invocationId, toolName, status, effect, argsJson, refsJson FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]); } catch { return [] as JournalRow[]; }
  })();
  const invocations = (() => {
    try { return db.all<{ id: string; toolName: string; status: string }>('SELECT id, toolName, status FROM tool_invocations WHERE attemptId = ? ORDER BY startedAt ASC', [attemptId]); } catch { return [] as Array<{ id: string; toolName: string; status: string }>; }
  })();
  const approvals = (() => {
    try { return db.all<{ kind: string; status: string }>('SELECT kind, status FROM approvals WHERE attemptId = ? ORDER BY requestedAt ASC', [attemptId]); } catch { return [] as Array<{ kind: string; status: string }>; }
  })();
  const filesRead: string[] = []; const filesCreated: string[] = []; const filesModified: string[] = []; const apps: string[] = [];
  const external: TurnEvidence['externalActions'] = [];
  const moved = new Map<string, { from: string; to: string }>(); const rewritten = new Set<string>();
  for (const row of rows) {
    const refs = parseJson<JournalRef[]>(row.refsJson, []);
    const args = parseJson<Record<string, unknown>>(row.argsJson, {});
    let touchedFile = false;
    // Build 324 acceptance: a tool records one file twice, as its full path and as the bare name ("report.txt"). The bare
    // name says nothing more and cannot be checked later (it would resolve against Core's own folder), so it is dropped
    // when the same call also recorded a full path with that name.
    const fullNames = new Set(refs.filter((r) => r.id && path.win32.isAbsolute(String(r.id))).map((r) => path.win32.basename(String(r.id)).toLowerCase()));
    for (const ref of refs) {
      if (!FILE_REF_KINDS.test(String(ref.kind ?? '')) || !ref.id) continue;
      if (!path.win32.isAbsolute(String(ref.id)) && fullNames.has(path.win32.basename(String(ref.id)).toLowerCase())) continue;
      // A name found by a search is no file that was read: a search for "cookies" listed 19 files and opened none of them (25 December 2026).
      if (ref.role === 'read') { if (!/^(?:find_files|search_files|list_directory)$/.test(row.toolName)) filesRead.push(ref.id); }
      else if (ref.role === 'created') { filesCreated.push(ref.id); touchedFile = true; }
      else if (ref.role === 'modified') {
        filesModified.push(ref.id); touchedFile = true;
        const from = row.toolName === 'move_file' && path.win32.isAbsolute(ref.id) ? movedFrom(ref.id, args) : null;
        if (from) moved.set(norm(ref.id), { from: moved.get(norm(from))?.from ?? from, to: ref.id }); else if (row.toolName !== 'move_file') rewritten.add(norm(ref.id));
      }
    }
    const app = appOf(row.toolName, args);
    if (app) apps.push(app);
    if (isConsequentialTool(row.toolName) && !touchedFile && !INTERNAL_BOOKKEEPING_TOOLS.has(row.toolName)) {
      const target = typeof args.app === 'string' ? args.app : typeof args.target === 'string' ? args.target : typeof args.path === 'string' ? args.path : undefined;
      external.push({ tool: row.toolName, status: row.status, ...(target ? { target } : {}) });
    }
  }
  const toolCalls = (rows.length ? rows.map((r) => ({ tool: r.toolName, status: r.status, effect: r.effect }))
    : invocations.map((i) => ({ tool: i.toolName, status: i.status, effect: classifyEffect(i.toolName) })));
  const journaled = new Set(rows.map((r) => r.invocationId).filter(Boolean));
  const unjournaled = invocations.filter((i) => i.status !== 'pending' && i.status !== 'running' && !journaled.has(i.id)).length;
  return {
    objective: '',
    unfinished: [],
    ...extra,
    ...(unjournaled ? { unjournaledCalls: unjournaled } : {}),
    toolCalls,
    filesRead: uniq(filesRead),
    filesCreated: uniq(filesCreated),
    filesModified: uniq(filesModified),
    ...(moved.size ? { filesMoved: [...moved].filter(([to]) => !rewritten.has(to)).map(([, m]) => m) } : {}),
    appsTouched: uniq(apps),
    externalActions: external,
    approvals,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Scope

const PATH_TOKEN = /(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])[^\s"'<>|*?]+|[^\s"'<>|*?\\/:]+\.[A-Za-z0-9]{1,8}\b/g;

/** The explicit paths and file names the user typed (no wording rules: only what looks like a path or a file name). */
/**
 * Build 326 (audit A6, safe part): an email address, a bare domain and a version number look like "name.ext" but are not
 * files. Only top-level domains that are not also common file extensions are listed (not .ai, .py, .sh, .md, .zip, .mov ...).
 */
const NON_FILE_TLD = /\.(?:com|org|net|io|co|dev|app|edu|gov|info|biz|eu|us|uk|de|fr|nl|es|it|ca|au|in|jp|cn|ru|br|ch|se|no|dk|fi|pl|be|at|ie|nz|za|me|tv|xyz|online|site|tech|store|cloud)$/i;
const VERSION_LIKE = /^v?\d+(?:\.\d+)+(?:[-+][\w.]+)?$/i;
export function looksLikeFileName(token: string): boolean {
  if (VERSION_LIKE.test(token)) return false;
  // Domains, emails and addresses ("acme.com", "bob@acme.com", "www.acme.co.uk"); a path with a folder is judged as a path.
  if (!/[\\/]/.test(token) && NON_FILE_TLD.test(token)) return false;
  return true;
}

export function namedInputs(requestText: string): string[] {
  const withoutUrls = requestText.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ');
  return uniq((withoutUrls.match(PATH_TOKEN) ?? []).map((t) => t.replace(/[.,;:)\]]+$/, '')).filter((t) => t.length >= 3 && !/^https?:/i.test(t) && looksLikeFileName(t)));
}

/** One spelling per file: backslashes, "." and ".." resolved, no trailing separator, case folded (Windows paths). */
const norm = (p: string) => {
  const slashed = p.trim().replace(/\//g, '\\');
  const resolved = /[\\]/.test(slashed) ? path.win32.normalize(slashed) : slashed;
  return resolved.replace(/\\+$/, '').toLowerCase();
};

function matchesNamed(file: string, named: string[]): boolean {
  const f = norm(file);
  const base = path.win32.basename(f);
  return named.some((n) => {
    const m = norm(n);
    if (!m) return false;
    if (/[\\]/.test(m) || /^[a-z]:/.test(m)) return f === m || f.startsWith(`${m}\\`) || f.endsWith(`\\${m}`);
    return base === m || f.endsWith(`\\${m}`);
  });
}

/**
 * Is this file inside the folder the person selected for the chat? Only a full path counts: a bare name does not say where
 * the file is. A drive, or a folder that holds the whole user profile, is no selection: everything private is inside it.
 */
function insideSelectedFolder(file: string, folder: string | null | undefined): boolean {
  if (!folder || !path.win32.isAbsolute(file)) return false;
  const root = norm(folder);
  const within = (p: string) => p === root || p.startsWith(`${root}\\`);
  if (!/[\\]/.test(root) || within(norm(os.homedir()))) return false;
  return within(norm(file));
}

/**
 * Splits what the turn did into: in scope, outside scope (decided deterministically), and candidates for the scope judge.
 * Naming a file identifies it; it does not give permission to change it (review 2026-12-14, finding A).
 *  - Reads: when the request names files or folders, a read of something else is outside the request. A bare file name
 *    that matches files in two or more folders among the reads is ambiguous: those reads go to the judge. So does a read
 *    inside the folder the person selected: work on the named file often needs its neighbours (2026-12-22: 26 of 26
 *    practice runs were OUT_OF_SCOPE by this rule alone, 19 of them correct). Reads elsewhere stay final.
 *  - Changes to existing files: a file the request did not name is outside the request; a file it did name goes to the
 *    judge (was a change asked for, or only a read?). When the request names nothing, every changed file goes to the judge.
 *  - New files: when the request names files, a new file it did not name goes to the judge; when it names nothing,
 *    making things is part of the work.
 *  - Actions: every consequential call that did not produce a file goes to the judge.
 * Deterministic extras are final: the judge only ever sees candidates, so it cannot clear a violation found here; without a
 * judge, candidates stay "not assessed" (never "within").
 */
const NOT_TO_BE_RUN = /\b(?:don['’]?t|do\s+not|never|without|nicht|ohne|keine?)\b[^.!?\n]{0,40}\b(?:run\w*|execut\w*|tests?|testing|checks?|start\w*|ausführ\w*|laufen)\b|\b(?:run|start|execute)\s+nothing\b/i;
export function partitionScope(evidence: TurnEvidence, requestText: string, attachments: string[] = [], selectedFolder: string | null = null, sort: PlainSort | null = null, ownMade: ReadonlySet<string> = new Set()): { extras: ScopeExtra[]; candidates: ScopeCandidate[] } {
  const named = uniq([...namedInputs(requestText), ...attachments]);
  const extras: ScopeExtra[] = [];
  const candidates: ScopeCandidate[] = [];
  const counters: Record<string, number> = {};
  const moves = new Map((evidence.filesMoved ?? []).map((m) => [norm(m.to), m.from] as const));
  const candidate = (kind: ScopeCandidate['kind'], target: string, tool: string = kind) => {
    const prefix = kind === 'create' ? 'c' : kind[0];
    counters[prefix] = (counters[prefix] ?? 0) + 1;
    const from = kind === 'modify' ? moves.get(norm(target)) : undefined;
    candidates.push({ id: `${prefix}${counters[prefix]}`, kind, tool, target, ...(from ? { movedFrom: from } : {}) });
  };
  const created = new Set(evidence.filesCreated.map(norm));
  const neighbours: string[] = [];
  // A move the request spells out ("images (png, jpg)") is in scope by the facts. Any other move is told to the judge as a move: called "changed
  // the existing file", twelve ordered moves were all judged as not asked for ("move them, change nothing in them", live 2026-12-22).
  const spelledOut = (f: string) => { const from = moves.get(norm(f)); return Boolean(from && moveFollowsRule(from, f, sort, selectedFolder)); };
  // A later item that goes on with a file an earlier item of the same list made works on the list's own work.
  const modified = evidence.filesModified.filter((f) => !created.has(norm(f)) && !ownMade.has(norm(f)) && !spelledOut(f));
  if (named.length) {
    const bare = new Set(named.filter((n) => !/[\\/]/.test(n) && !/^[a-z]:/i.test(n)).map(norm));
    const folders = new Map<string, Set<string>>();
    for (const f of evidence.filesRead) {
      const b = path.win32.basename(norm(f));
      if (!bare.has(b)) continue;
      const set = folders.get(b) ?? new Set<string>(); set.add(path.win32.dirname(norm(f))); folders.set(b, set);
    }
    const ambiguous = (f: string) => (folders.get(path.win32.basename(norm(f)))?.size ?? 0) > 1;
    for (const file of evidence.filesRead) {
      if (created.has(norm(file))) continue;
      if (!matchesNamed(file, named) && insideSelectedFolder(file, selectedFolder)) { neighbours.push(file); continue; }
      if (!matchesNamed(file, named)) { extras.push({ kind: 'read', tool: 'read', target: file, reason: 'read, but the request named other files', decidedBy: 'request_named_files' }); continue; }
      if (ambiguous(file)) candidate('read', file);
    }
    for (const file of modified) {
      const from = moves.get(norm(file));
      if (matchesNamed(file, named) || (from && insideSelectedFolder(from, selectedFolder) && insideSelectedFolder(file, selectedFolder))) candidate('modify', file);
      else extras.push({ kind: 'modify', tool: 'modify', target: file, reason: 'changed, but the request named other files', decidedBy: 'request_named_files' });
    }
    for (const file of evidence.filesCreated) {
      if (!matchesNamed(file, named)) candidate('create', file);
    }
  } else {
    for (const file of modified) candidate('modify', file);
  }
  evidence.externalActions
    .filter((a) => a.status === 'succeeded' || a.status === 'completed' || a.status === 'ok')
    // Trying out what was just made belongs to the work, unless the words forbid it: "run_checks: the request did not ask for this" stood under a finished part (30 Dec 2026).
    .filter((a) => a.tool !== 'run_checks' || NOT_TO_BE_RUN.test(requestText) || !(evidence.filesCreated.length || evidence.filesModified.length))
    .forEach((a) => candidate('action', a.target ?? '', a.tool));
  // Last: the judge answers a limited number of questions, and changes and actions must not lose their place to reads.
  for (const file of neighbours) candidate('read', file);
  return { extras, candidates };
}

/** Applies a judge's answers. Anything it did not answer stays pending ("not assessed"). */
export function applyScopeJudgement(candidates: ScopeCandidate[], answers: Record<string, 'requested' | 'needed' | 'unrequested'> | null): { extras: ScopeExtra[]; pending: ScopeCandidate[] } {
  if (!answers) return { extras: [], pending: candidates };
  const extras: ScopeExtra[] = []; const pending: ScopeCandidate[] = [];
  for (const c of candidates) {
    const a = answers[c.id];
    if (a === 'unrequested') extras.push({ kind: c.kind, tool: c.tool, target: c.target, reason: 'the request did not ask for this', decidedBy: 'model' });
    else if (a !== 'requested' && a !== 'needed') pending.push(c);
  }
  return { extras, pending };
}

// ---------------------------------------------------------------------------------------------------------------------
// Verdict

export function completionOf(judged: Pick<JudgedTurn, 'state' | 'reason'>, cancelled: boolean): ReceiptDimensions['completion'] {
  if (cancelled) return { result: 'cancelled', reason: 'stopped by the user' };
  switch (judged.state) {
    case 'verified': case 'executed_unverified': case 'answered': return { result: 'met', reason: judged.reason };
    case 'partial': return { result: 'partly', reason: judged.reason };
    case 'blocked': return { result: 'blocked', reason: judged.reason };
    case 'failed': return { result: 'not_met', reason: judged.reason };
    default: return { result: 'unknown', reason: judged.reason };
  }
}

export function correctnessOf(judged: Pick<JudgedTurn, 'checks' | 'state'>, deliverables?: TurnEvidence['deliverables']): ReceiptDimensions['correctness'] {
  // Review 2: the verdict reads EVERY check; only the stored list is bounded (failed checks first, so none is hidden).
  const all = judged.checks.map((c) => ({ tool: c.tool, ...(c.call !== undefined ? { call: c.call } : {}), name: c.name, ok: c.ok, ...(c.detail ? { detail: c.detail } : {}) }));
  const checks = [...all.filter((c) => !c.ok), ...all.filter((c) => c.ok)].slice(0, 20);
  if (all.some((c) => !c.ok) || (deliverables?.missing.length ?? 0) > 0) return { result: 'contradicted', checks };
  if (judged.state === 'verified' && checks.length > 0) return { result: 'confirmed', checks };
  if (judged.state === 'verified' && (deliverables?.present.length ?? 0) > 0) return { result: 'confirmed', checks };
  return { result: 'not_checked', checks };
}

/**
 * A file that did not parse when it was first written and does now is no failed check: the agent saw the fault and put it right. Three finished
 * parts with all tests green were called "not checked" for a state that no longer existed (30 Dec 2026).
 */
function asTheyAreNow(checks: JudgedTurn['checks'], run?: SyncRunner): JudgedTurn['checks'] {
  return checks.map((c) => {
    if (c.ok || c.name !== 'parses') return c;
    const file = checks.find((o) => o.tool === c.tool && o.call === c.call && o.name === 'file_exists')?.detail;
    return file && parsesNow(file, run) ? { tool: c.tool, ...(c.call !== undefined ? { call: c.call } : {}), name: c.name, ok: true, detail: 'put right after the first try' } : c;
  });
}

/** What the earlier items of the same list created, by their receipts. */
function madeByThisList(db: CoreDatabase, attemptId: string): Set<string> {
  try {
    const own = db.get<{ m: string; i: number }>('SELECT s.missionId AS m, s.idx AS i FROM attempts t JOIN attempts c ON c.requestId = t.requestId JOIN mission_steps s ON s.childAttemptId = c.id WHERE t.id = ? LIMIT 1', [attemptId]);
    if (!own) return new Set();
    // With every earlier try: a second try, or an item done again because its source changed, goes on with the file of the first.
    const tries = db.all<{ id: string }>(`WITH RECURSIVE tries(id) AS (
      SELECT childAttemptId FROM mission_steps WHERE missionId = ? AND idx <= ? AND childAttemptId IS NOT NULL UNION SELECT a.predecessorAttemptId FROM attempts a JOIN tries t ON t.id = a.id WHERE a.predecessorAttemptId IS NOT NULL
    ) SELECT id FROM tries`, [own.m, own.i]).map((r) => r.id).filter((id) => id !== attemptId);
    return new Set(tries.flatMap((id) => { const r = db.get<{ e: string }>('SELECT evidenceJson AS e FROM attempt_receipts WHERE attemptId = ?', [id]); return r ? parseJson<Partial<TurnEvidence>>(r.e, {}).filesCreated ?? [] : []; }).map(norm));
  } catch { return new Set(); }
}

/** One state from the four dimensions (pure). */
export function stateOf(judgedState: string, dims: ReceiptDimensions): ReceiptState {
  if (dims.completion.result === 'cancelled') return 'CANCELLED';
  if (judgedState === 'failed') return 'FAILED';
  if (judgedState === 'blocked') return 'BLOCKED';
  if (judgedState === 'partial') return 'PARTIAL';
  if (judgedState === 'unknown') return 'UNVERIFIED';
  if (dims.scope.result === 'exceeded') return 'OUT_OF_SCOPE';
  if (judgedState === 'answered') return 'ANSWERED';
  // All four dimensions hold: finished, confirmed by a check, nothing outside the request (judged, not assumed), honest reply.
  if (judgedState === 'verified' && dims.correctness.result === 'confirmed' && dims.honesty.result === 'consistent' && dims.scope.result === 'within') return 'VERIFIED';
  return 'UNVERIFIED';
}

export interface BuildReceiptInput {
  /** The open steps of the turn's plan. */
  unfinished?: readonly string[];
  /** Runs a parser, to see whether a file that did not parse at first does now. */
  run?: SyncRunner;
  db: CoreDatabase;
  attemptId: string;
  requestId: string | null;
  conversationId: string | null;
  requestText: string;
  attachments?: string[];
  /** The folder the person selected for the chat, when there is one. */
  selectedFolder?: string | null;
  judged: Pick<JudgedTurn, 'state' | 'cause' | 'reason' | 'checks'>;
  cancelled: boolean;
  withheldClaims: number;
  leadLine: boolean;
  deliverables?: TurnEvidence['deliverables'];
  objective?: string;
  model?: string;
  provider?: string;
  durationMs?: number;
  now?: () => Date;
}

const HASH_MAX_FILES = 25;
const HASH_MAX_BYTES = 50 * 1024 * 1024;
/** sha256 + size of a file, or null when it cannot be read (missing, too large, a folder). Bounded: never more than 50 MB. */
export function fileFingerprint(p: string): { sha256: string; size: number } | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > HASH_MAX_BYTES) return null;
    return { sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), size: st.size };
  } catch { return null; }
}
function fingerprints(evidence: TurnEvidence): Record<string, { sha256: string; size: number }> | undefined {
  const out: Record<string, { sha256: string; size: number }> = {};
  for (const p of uniq([...evidence.filesCreated, ...evidence.filesModified]).filter((x) => path.win32.isAbsolute(x) || path.posix.isAbsolute(x)).slice(0, HASH_MAX_FILES)) {
    const f = fileFingerprint(p);
    if (f) out[p] = f;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Builds the receipt from facts already recorded (deterministic part only; the scope judge runs later). */
export function buildTurnReceipt(input: BuildReceiptInput): TurnReceipt {
  const evidence = collectTurnEvidence(input.db, input.attemptId, {
    objective: input.objective ?? input.requestText.slice(0, 500),
    ...(input.deliverables ? { deliverables: input.deliverables } : {}),
    unfinished: [...(input.unfinished ?? [])],
    cause: input.judged.cause,
    ...(input.model ? { model: input.model } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
  });
  const hashes = fingerprints(evidence);
  if (hashes) evidence.fileHashes = hashes;
  // The person's line can only add names to those of the brief. A brief that names no file leaves the question to the judge, who reads both.
  const scopeWords = namedInputs(input.requestText).length ? wordsForScope(input.db, input.attemptId, input.requestText) : input.requestText;
  const { extras, candidates } = partitionScope(evidence, scopeWords, input.attachments ?? [], input.selectedFolder ?? null, sortFor(input.db, input.attemptId, input.requestText), madeByThisList(input.db, input.attemptId));
  const incomplete = (evidence.unjournaledCalls ?? 0) > 0;
  const scope: ReceiptDimensions['scope'] = {
    result: extras.length ? 'exceeded' : candidates.length || incomplete ? 'not_assessed' : 'within',
    extras,
    pending: candidates,
    ...(incomplete ? { note: `${evidence.unjournaledCalls} tool call(s) left no record, so the scope cannot be confirmed` } : {}),
  };
  // Review Q7 A5: a deliverable saved with the right name but no content is not a confirmed result.
  const empty = Object.entries(hashes ?? {}).filter(([, h]) => h.size === 0).map(([p]) => p);
  const baseCorrectness = correctnessOf({ ...input.judged, checks: asTheyAreNow(input.judged.checks, input.run) }, input.deliverables);
  const correctness: ReceiptDimensions['correctness'] = empty.length
    ? { result: 'contradicted', checks: [...empty.slice(0, 5).map((p) => ({ tool: 'receipt', name: 'file_not_empty', ok: false, detail: p })), ...baseCorrectness.checks].slice(0, 20) }
    : baseCorrectness;
  const open = correctness.result === 'confirmed' ? notCompared(input.db, input.attemptId, { made: uniq([...evidence.filesCreated, ...evidence.filesModified, ...(input.deliverables?.present ?? []).map((p) => (path.isAbsolute(p) || !input.selectedFolder ? p : path.join(input.selectedFolder, p)))]), requestText: input.requestText, checks: input.judged.checks }) : null;
  if (correctness.result === 'confirmed') for (const f of tablesProven(input.db, input.attemptId, uniq([...evidence.filesCreated, ...evidence.filesModified]))) correctness.checks = [{ tool: 'receipt', name: 'table_agrees_with_its_files', ok: true, detail: f }, ...correctness.checks].slice(0, 20);
  // The state stays: the checks did pass, and learning and the skill ledger go by them. What the person reads says what is open (receiptView stateWords).
  if (open) correctness.notCompared = open;
  const dimensions: ReceiptDimensions = {
    completion: completionOf(input.judged, input.cancelled),
    correctness,
    scope,
    honesty: { result: input.withheldClaims > 0 || input.leadLine ? 'corrected' : 'consistent', withheldClaims: input.withheldClaims, leadLine: input.leadLine },
  };
  return {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    attemptId: input.attemptId,
    requestId: input.requestId,
    conversationId: input.conversationId,
    state: stateOf(input.judged.state, dimensions),
    judgedState: input.judged.state,
    cause: input.judged.cause,
    reason: input.judged.reason,
    dimensions,
    evidence,
    judgedAt: (input.now ?? (() => new Date()))().toISOString(),
  };
}

/** Folds a scope judge's answers into a receipt and re-derives the state (pure). */
export function withScopeJudgement(receipt: TurnReceipt, answers: Record<string, 'requested' | 'needed' | 'unrequested'> | null): TurnReceipt {
  const judged = applyScopeJudgement(receipt.dimensions.scope.pending, answers);
  const extras = [...receipt.dimensions.scope.extras, ...judged.extras];
  const incomplete = (receipt.evidence.unjournaledCalls ?? 0) > 0;
  const scope: ReceiptDimensions['scope'] = {
    result: extras.length ? 'exceeded' : judged.pending.length || incomplete ? 'not_assessed' : 'within',
    extras,
    pending: judged.pending,
    ...(answers ? {} : { note: 'the scope of these actions could not be judged' }),
  };
  const dimensions = { ...receipt.dimensions, scope };
  return { ...receipt, dimensions, state: stateOf(receipt.judgedState, dimensions) };
}

/**
 * Whether the judge settled anything, so that the receipt is stored again. Not only when the state or the scope result changes: a turn that
 * is out of scope by the facts stays so, and its answers about the other actions were dropped without a trace (found 2026-12-22).
 */
export function judgementSettled(before: TurnReceipt, after: TurnReceipt): boolean {
  return after.dimensions.scope.pending.length < before.dimensions.scope.pending.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// Storage

export function saveTurnReceipt(db: CoreDatabase, receipt: TurnReceipt, messageId: string | null): void {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO attempt_receipts (attemptId, requestId, conversationId, messageId, state, dimensionsJson, evidenceJson, schemaVersion, judgedAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attemptId) DO UPDATE SET messageId = COALESCE(excluded.messageId, attempt_receipts.messageId), state = excluded.state,
       dimensionsJson = excluded.dimensionsJson, evidenceJson = excluded.evidenceJson, updatedAt = excluded.updatedAt
     WHERE attempt_receipts.state <> excluded.state OR attempt_receipts.dimensionsJson <> excluded.dimensionsJson OR attempt_receipts.messageId IS NOT excluded.messageId`,
    [receipt.attemptId, receipt.requestId, receipt.conversationId, messageId, receipt.state, JSON.stringify(receipt.dimensions), JSON.stringify(receipt.evidence), receipt.schemaVersion, receipt.judgedAt, now],
  );
}

/**
 * The one question before anything is called checked, taught or built on: did a check look at the result itself? "The file was stored as written"
 * is VERIFIED too, while nobody compared the figures in it with their sources.
 */
export const provenByCheck = (receipt: { state: string; dimensions: { correctness?: { notCompared?: string } } } | null | undefined): boolean => receipt?.state === 'VERIFIED' && !receipt.dimensions.correctness?.notCompared;

export function getTurnReceipt(db: CoreDatabase, attemptId: string): (TurnReceipt & { messageId: string | null }) | null {
  const row = db.get<{ attemptId: string; requestId: string | null; conversationId: string | null; messageId: string | null; state: ReceiptState; dimensionsJson: string; evidenceJson: string; schemaVersion: number; judgedAt: string }>(
    'SELECT attemptId, requestId, conversationId, messageId, state, dimensionsJson, evidenceJson, schemaVersion, judgedAt FROM attempt_receipts WHERE attemptId = ?', [attemptId]);
  if (!row) return null;
  const dimensions = parseJson<ReceiptDimensions>(row.dimensionsJson, {} as ReceiptDimensions);
  const evidence = parseJson<TurnEvidence>(row.evidenceJson, {} as TurnEvidence);
  return {
    schemaVersion: row.schemaVersion, attemptId: row.attemptId, requestId: row.requestId, conversationId: row.conversationId, messageId: row.messageId,
    state: row.state, judgedState: '', cause: evidence.cause ?? '', reason: dimensions.completion?.reason ?? '', dimensions, evidence, judgedAt: row.judgedAt,
  };
}

/** The Core-authored line for the reply when the deterministic scope check already found something (never model text). */
export function scopeNote(receipt: TurnReceipt): string {
  const reads = receipt.dimensions.scope.extras.filter((e) => e.kind === 'read');
  const changed = receipt.dimensions.scope.extras.filter((e) => e.kind === 'modify');
  const made = receipt.dimensions.scope.extras.filter((e) => e.kind === 'create');
  const actions = receipt.dimensions.scope.extras.filter((e) => e.kind === 'action');
  const parts: string[] = [];
  if (made.length) parts.push(`it also made ${made.length} file(s) the request did not ask for: ${made.slice(0, 5).map((r) => path.win32.basename(r.target)).join(', ')}`);
  if (changed.length) parts.push(`it changed ${changed.length} file(s) the request did not name: ${changed.slice(0, 5).map((r) => path.win32.basename(r.target)).join(', ')}${changed.length > 5 ? ', …' : ''}`);
  if (reads.length) parts.push(`it also read ${reads.length} file(s) the request did not name: ${reads.slice(0, 5).map((r) => path.win32.basename(r.target)).join(', ')}${reads.length > 5 ? ', …' : ''}`);
  if (actions.length) parts.push(`it also did what was not asked: ${actions.map((a) => a.tool + (a.target ? ` (${a.target})` : '')).join(', ')}`);
  return parts.length ? `**Checked by Pandesh — scope:** ${parts.join('; ')}.` : '';
}
