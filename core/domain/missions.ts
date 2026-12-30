/**
 * Missions: one objective, ordered specialist steps, run in the background.
 *
 * A delegation (`delegate_to_agent`) makes the lead wait for one specialist. A mission is the same hand-off made
 * durable and asynchronous: the lead writes the plan (which specialist does what, in which order, and whether an
 * independent review follows), Core stores it here and runs each step as an ordinary delegated task
 * (core/domain/delegation.ts: the same scope intersection, limits and approvals), and the lead's turn ends at once so
 * the person can keep talking. Every step keeps what Core recorded about it — the tools that really ran, the files it
 * produced, its report — so the final report separates what was executed and checked from what an agent only said.
 *
 * Nothing here schedules or executes; core/runtime/missionRunner.ts does. This file is the durable record.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { newId, nowIso } from './ids';
import { expireApproval, getApproval } from './approvals';
import { getAttempt, settleCancelledAttempt } from './attempts';
import { isTerminalAttemptStatus } from './attemptTransitions';
import { appendMessage } from './conversations';
import { enqueueNotification } from './notificationOutbox';
import { approvalDecidedByPerson } from './personDecision';
import { workspaceInFrozenAutoFolder } from './permissionModes';

export type MissionStatus = 'running' | 'completed' | 'completed_with_issues' | 'failed' | 'cancelled' | 'interrupted' | 'paused';
export type MissionStepStatus = 'pending' | 'running' | 'succeeded' | 'unverified' | 'failed' | 'skipped' | 'cancelled';
export type MissionStepKind = 'work' | 'review';

export const TERMINAL_MISSION_STATUSES: ReadonlySet<MissionStatus> = new Set(['completed', 'completed_with_issues', 'failed', 'cancelled']);
/** A mission that stopped before its plan finished and can be continued from the first unfinished step. */
export const RESUMABLE_MISSION_STATUSES: ReadonlySet<MissionStatus> = new Set(['failed', 'cancelled', 'interrupted', 'paused']);

export interface MissionStepEvidence {
  /** Successful tool calls that bear on the step, by tool (count). */
  verified: Array<{ tool: string; count: number }>;
  unrelated: string[];
  failed: string[];
  /** Tools the report names that never ran successfully. */
  unbacked: string[];
  totalCalls: number;
  modelCalls?: number;
  seconds?: number;
  /** What the step's own tools said they did not establish or left out ("NOT VERIFIED: …", "INCOMPLETE: …"). */
  caveats?: string[];
  /** What Core's checks of this step show, in plain words. */
  checked?: string;
  /** What no check looked at. A step without `checked` was not checked at all. */
  notChecked?: string[];
  /** Build 334: this step ran on a cloud model, under the person's cloud permission for the mission, after the local models could not finish it. */
  cloud?: { provider: string; model: string };
}

export interface MissionArtifact { /** Written by this item, not only read by it. */ made?: boolean; path: string; bytes: number | null; kind: string; exists: boolean }

/** Why a list item is open. `item`: the reason lies in the item itself; the others would stop the next item too. `unknown`: something it did may or may not have happened. `parked`: nobody answered its card. */
export interface OpenCause { kind: 'item' | 'model' | 'disk' | 'permission' | 'no_progress' | 'unknown'; text: string; parked?: true; /** Only the step behind the card was left out; the rest of the item was done. */ restDone?: true }

/** A file as it was last seen: size and time tell quickly that it is the same, the digest (none for very large files) decides. */
export interface SeenFile { size: number; mtimeMs: number; sha: string | null }

/** A mission that is a list (long work): its items are its steps, and these are the person's limits for it. */
export interface MissionList {
  maxWorkMs: number;
  until: string | null;
  /** The person asked to pause after the item that is running. */
  pauseRequested?: boolean;
  /** Work done before the person last continued the list: their time limit counts from there. */
  workedBefore?: number;
  /** When the person last continued the list. The items left open before that do not count towards its stop rules any more. */
  continuedAt?: string;
  /** Core continued the list by itself after a restart (as opposed to the person). */
  byItself?: boolean;
  /** Parked items that have had their one more try. */
  triedAgain?: string[];
  /** Items that failed and get one more try when the rest is done: step id and how the first try ended. Once in the life of a list, until the person continues it. */
  oneMore?: Record<string, string>;
  /** The files the items made or changed, as the list last left them: how Core notices that somebody else changed one. */
  files?: Record<string, SeenFile>;
  /** Items done again because somebody changed what they were made from: how often, and what the item is told. */
  redone?: Record<string, { times: number; text: string }>;
  /** Items whose work had ended when Core stopped, before the list had taken note of it: step id and the attempt to take the result from. */
  endedUnseen?: Record<string, string>;
  /** The step that looks at the whole at the end (closingItem.ts); set once in the life of a list. */
  closing?: string;
}

export interface MissionStep {
  id: string;
  missionId: string;
  idx: number;
  agentId: string;
  kind: MissionStepKind;
  title: string;
  brief: string;
  /** May run at the same time as the step before it (it does not need that step's result). */
  parallel: boolean;
  status: MissionStepStatus;
  handoffId: string | null;
  childAttemptId: string | null;
  childConversationId: string | null;
  resultText: string | null;
  evidence: MissionStepEvidence | null;
  artifacts: MissionArtifact[];
  error: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** List items: what has to be true for the item to be done. */
  doneWhen: string | null;
  /** List items: the items (idx) whose results this one needs. */
  dependsOn: number[];
  /** List items: what was not checked or is still missing. */
  open: string[];
  cause: OpenCause | null;
  /** List items: time worked over all tries. */
  workMs: number;
}

export interface Mission {
  id: string;
  conversationId: string;
  parentAttemptId: string;
  clientId: string;
  objective: string;
  status: MissionStatus;
  workspaceRoot: string | null;
  selectedProvider: string | null;
  selectedModel: string | null;
  egressApprovalId: string | null;
  /**
   * Build 333: the person's one approval for file work inside the mission folder (core/domain/permissionModes.ts
   * missionFileGrantFor decides what it covers). Frozen at approval: the approval id, the real folder and the expiry.
   * Revoked when the mission ends, fails or is cancelled; an interrupted mission keeps it for its continuation.
   */
  fileGrantApprovalId: string | null;
  fileGrantFolder: string | null;
  fileGrantExpiresAt: string | null;
  fileGrantRevokedAt: string | null;
  /**
   * Build 334: the person's separate, off-by-default yes to ONE free cloud model for a step of this mission that the local
   * models could not finish. Frozen at approval (approval id, provider, model, expiry); revoked when the mission ends or is
   * cancelled. Core reads it back from here (liveCloudGrant) before every cloud attempt: no flag a caller sets stands in for it.
   */
  cloudGrantApprovalId: string | null;
  cloudGrantProvider: string | null;
  cloudGrantModel: string | null;
  cloudGrantExpiresAt: string | null;
  cloudGrantRevokedAt: string | null;
  /** How many times Core continued this mission on its own after a restart (bounded by MAX_AUTO_RESUMES). */
  autoResumes: number;
  reportMessageId: string | null;
  resultSummary: string | null;
  cancelRequestedAt: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** Set for a list mission. */
  list: MissionList | null;
  steps: MissionStep[];
}

export interface MissionStepInput { agentId: string; title: string; brief: string; kind?: MissionStepKind; parallel?: boolean; doneWhen?: string; dependsOn?: number[] }

/** Longer is refused, never cut: the end of it may be the limit the person set. */
export const MAX_OBJECTIVE_CHARS = 2000;
export const MAX_MISSION_STEPS = 20;
/** A list is worked through one item at a time, so it may be long. */
export const MAX_LIST_ITEMS = 200;
export const MAX_ACTIVE_MISSIONS = 3;
/** A mission's file permission ends with the mission, and at the latest after this long. */
export const MISSION_FILE_GRANT_HOURS = 24;
/** Core continues an interrupted mission on its own at most this often; after that a person continues it. */
export const MAX_AUTO_RESUMES = 1;

const parse = <T>(raw: unknown, fallback: T): T => { try { return raw ? JSON.parse(String(raw)) as T : fallback; } catch { return fallback; } };

function rowToStep(r: Record<string, unknown>): MissionStep {
  return {
    id: String(r.id), missionId: String(r.missionId), idx: Number(r.idx), agentId: String(r.agentId), kind: (String(r.kind) === 'review' ? 'review' : 'work'),
    title: String(r.title), brief: String(r.brief), parallel: Number(r.parallel ?? 0) === 1, status: String(r.status) as MissionStepStatus,
    handoffId: (r.handoffId as string) ?? null, childAttemptId: (r.childAttemptId as string) ?? null, childConversationId: (r.childConversationId as string) ?? null,
    resultText: (r.resultText as string) ?? null, evidence: parse<MissionStepEvidence | null>(r.evidenceJson, null), artifacts: parse<MissionArtifact[]>(r.artifactsJson, []),
    error: (r.error as string) ?? null, startedAt: (r.startedAt as string) ?? null, completedAt: (r.completedAt as string) ?? null,
    doneWhen: (r.doneWhen as string) ?? null, dependsOn: parse<number[]>(r.dependsOnJson, []), open: parse<string[]>(r.openJson, []), cause: parse<OpenCause | null>(r.causeJson, null), workMs: Number(r.workMs ?? 0),
  };
}

function rowToMission(db: CoreDatabase, r: Record<string, unknown>): Mission {
  const steps = db.all<Record<string, unknown>>('SELECT * FROM mission_steps WHERE missionId = ? ORDER BY idx', [String(r.id)]).map(rowToStep);
  return {
    id: String(r.id), conversationId: String(r.conversationId), parentAttemptId: String(r.parentAttemptId), clientId: String(r.clientId), objective: String(r.objective),
    status: String(r.status) as MissionStatus, workspaceRoot: (r.workspaceRoot as string) ?? null, selectedProvider: (r.selectedProvider as string) ?? null,
    selectedModel: (r.selectedModel as string) ?? null, egressApprovalId: (r.egressApprovalId as string) ?? null,
    fileGrantApprovalId: (r.fileGrantApprovalId as string) ?? null, fileGrantFolder: (r.fileGrantFolder as string) ?? null, fileGrantExpiresAt: (r.fileGrantExpiresAt as string) ?? null,
    fileGrantRevokedAt: (r.fileGrantRevokedAt as string) ?? null,
    cloudGrantApprovalId: (r.cloudGrantApprovalId as string) ?? null, cloudGrantProvider: (r.cloudGrantProvider as string) ?? null, cloudGrantModel: (r.cloudGrantModel as string) ?? null,
    cloudGrantExpiresAt: (r.cloudGrantExpiresAt as string) ?? null, cloudGrantRevokedAt: (r.cloudGrantRevokedAt as string) ?? null, autoResumes: Number(r.autoResumes ?? 0), reportMessageId: (r.reportMessageId as string) ?? null,
    resultSummary: (r.resultSummary as string) ?? null, cancelRequestedAt: (r.cancelRequestedAt as string) ?? null,
    createdAt: String(r.createdAt), updatedAt: String(r.updatedAt), completedAt: (r.completedAt as string) ?? null, list: parse<MissionList | null>(r.listJson, null), steps,
  };
}

/** Everything about a plan that can be known without the person. It is asked before the start card, so nobody approves a plan Core then refuses. */
export function checkMissionPlan(db: CoreDatabase, input: { objective: string; steps: readonly MissionStepInput[]; list?: MissionList | null }): void {
  const objective = input.objective.trim();
  if (objective.length < 8) throw new CoreError('invalid_request', 'a mission needs an objective that says what the result should be');
  if (objective.length > MAX_OBJECTIVE_CHARS) throw new CoreError('invalid_request', `the objective is limited to ${MAX_OBJECTIVE_CHARS} characters and this one has ${objective.length}; keep every limit the user set in it and move details into the briefs`);
  if (!input.steps.length) throw new CoreError('invalid_request', 'a mission needs at least one step');
  if (input.list) checkListItems(input.steps, 0);
  else if (input.steps.length > MAX_MISSION_STEPS) throw new CoreError('invalid_request', `a mission is limited to ${MAX_MISSION_STEPS} steps; merge related work into one step`);
  checkBriefs(input.steps);
  const active = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM missions WHERE status = 'running'")?.n ?? 0;
  if (active >= MAX_ACTIVE_MISSIONS) throw new CoreError('invalid_request', `${MAX_ACTIVE_MISSIONS} missions are already running; wait for one to finish or cancel one`);
}

export function createMission(db: CoreDatabase, input: {
  conversationId: string; parentAttemptId: string; clientId: string; objective: string; steps: MissionStepInput[];
  workspaceRoot?: string | null; selectedProvider?: string | null; selectedModel?: string | null; egressApprovalId?: string | null;
  /** The approved card and the real folder it named. Stored only when a person approved that card in the app. */
  fileGrant?: { approvalId: string; folder: string } | null;
  /** The approved cloud card and the model it named. Stored only when a person approved that card in the app. */
  cloudGrant?: { approvalId: string; provider: string; model: string } | null;
  /** A list: its items run one at a time, and an item that cannot be done does not end it. */
  list?: MissionList | null;
}): Mission {
  const objective = input.objective.trim();
  checkMissionPlan(db, input);
  const id = newId('msn');
  const now = nowIso();
  // A file permission needs a person's own approval on record; anything else (Core's automatic approval, an API client) grants nothing.
  const grant = input.fileGrant && path.isAbsolute(input.fileGrant.folder) && approvalDecidedByPerson(db, input.fileGrant.approvalId) ? input.fileGrant : null;
  const cloud = input.cloudGrant && input.cloudGrant.provider && input.cloudGrant.model && approvalDecidedByPerson(db, input.cloudGrant.approvalId) ? input.cloudGrant : null;
  return db.transaction(() => {
    db.run(`INSERT INTO missions (id, conversationId, parentAttemptId, clientId, objective, status, workspaceRoot, selectedProvider, selectedModel, egressApprovalId, fileGrantApprovalId, fileGrantFolder, fileGrantExpiresAt, cloudGrantApprovalId, cloudGrantProvider, cloudGrantModel, cloudGrantExpiresAt, createdAt, updatedAt, listJson)
            VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.conversationId, input.parentAttemptId, input.clientId, objective, input.workspaceRoot ?? null, input.selectedProvider ?? null, input.selectedModel ?? null, input.egressApprovalId ?? null,
      grant?.approvalId ?? null, grant?.folder ?? null, grant ? new Date(Date.parse(now) + MISSION_FILE_GRANT_HOURS * 3_600_000).toISOString() : null,
      cloud?.approvalId ?? null, cloud?.provider ?? null, cloud?.model ?? null, cloud ? new Date(Date.parse(now) + MISSION_FILE_GRANT_HOURS * 3_600_000).toISOString() : null, now, now, input.list ? JSON.stringify(input.list) : null]);
    input.steps.forEach((s, idx) => insertStep(db, id, idx, s, Boolean(input.list)));
    return getMission(db, id);
  });
}

function insertStep(db: CoreDatabase, missionId: string, idx: number, s: MissionStepInput, isList: boolean): void {
  // The first step has nothing to run beside, a review always waits for the work it checks, and a list runs one item at a time.
  const parallel = !isList && idx > 0 && s.parallel === true && s.kind !== 'review' ? 1 : 0;
  db.run(`INSERT INTO mission_steps (id, missionId, idx, agentId, kind, title, brief, parallel, status, doneWhen, dependsOnJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [newId('mst'), missionId, idx, s.agentId, s.kind === 'review' ? 'review' : 'work', s.title.trim().slice(0, 120) || `Step ${idx + 1}`, s.brief.trim(), parallel, isList ? s.doneWhen!.trim() : null, isList && s.dependsOn?.length ? JSON.stringify([...new Set(s.dependsOn)]) : null]);
}

/** A list item says when it is done, and needs only items before it (so there is always an order that works). */
function checkListItems(items: readonly MissionStepInput[], existing: number): void {
  if (existing + items.length > MAX_LIST_ITEMS) throw new CoreError('invalid_request', `a list is limited to ${MAX_LIST_ITEMS} items`);
  for (const [i, s] of items.entries()) {
    const nr = existing + i + 1;
    const done = s.doneWhen?.trim() ?? '';
    if (done.length < 8) throw new CoreError('invalid_request', `item ${nr} does not say when it is done (done_when)`);
    if (done.length > 500) throw new CoreError('invalid_request', `item ${nr}: "done when" is limited to 500 characters`);
    const wrong = (s.dependsOn ?? []).find((d) => !Number.isInteger(d) || d < 0 || d >= nr - 1);
    if (wrong !== undefined) throw new CoreError('invalid_request', `item ${nr} can only need items before it, and it names item ${wrong + 1} (the first item is number 1)`);
  }
}

/** Adds items to the end of a list, also while it runs. */
export function addListItems(db: CoreDatabase, id: string, items: MissionStepInput[]): Mission {
  return db.transaction(() => {
    const m = getMission(db, id);
    if (!m.list) throw new CoreError('invalid_request', 'items can only be added to a list');
    if ((m.status !== 'running' && m.status !== 'paused') || m.cancelRequestedAt) throw new CoreError('invalid_request', `this list is ${m.cancelRequestedAt ? 'stopping' : m.status.replace(/_/g, ' ')}; items can only be added while it runs or is paused`);
    if (!items.length) throw new CoreError('invalid_request', 'no item was given');
    checkBriefs(items, m.steps.length);
    checkListItems(items, m.steps.length);
    items.forEach((s, i) => insertStep(db, id, m.steps.length + i, s, true));
    return updateMission(db, id, {});
  });
}

function checkBriefs(steps: readonly MissionStepInput[], existing = 0): void {
  for (const [i, s] of steps.entries()) {
    if (s.brief.trim().length < 8) throw new CoreError('invalid_request', `step ${existing + i + 1} needs a brief that states what to do and what to return`);
    if (s.brief.length > 3000) throw new CoreError('invalid_request', `step ${existing + i + 1}: a brief is limited to 3000 characters`);
  }
}

export const isItemDone = (s: Pick<MissionStep, 'status'>): boolean => s.status === 'succeeded' || s.status === 'unverified';
/** A list that came to its end with open items may be continued: only those items run again. */
export function canContinueMission(m: Mission): boolean {
  return RESUMABLE_MISSION_STATUSES.has(m.status) || (m.list !== null && m.status === 'completed_with_issues' && m.steps.some((s) => !isItemDone(s)));
}

export function getMission(db: CoreDatabase, id: string): Mission {
  const row = db.get<Record<string, unknown>>('SELECT * FROM missions WHERE id = ?', [id]);
  if (!row) throw new CoreError('not_found', `mission '${id}' does not exist`);
  return rowToMission(db, row);
}

export function findMission(db: CoreDatabase, id: string): Mission | null {
  const row = db.get<Record<string, unknown>>('SELECT * FROM missions WHERE id = ?', [id]);
  return row ? rowToMission(db, row) : null;
}

export function listMissions(db: CoreDatabase, filter: { conversationId?: string; activeOnly?: boolean; limit?: number } = {}): Mission[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.conversationId) { where.push('conversationId = ?'); args.push(filter.conversationId); }
  if (filter.activeOnly) where.push("status = 'running'");
  const rows = db.all<Record<string, unknown>>(`SELECT * FROM missions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY createdAt DESC LIMIT ?`, [...args, Math.min(100, Math.max(1, filter.limit ?? 20))]);
  return rows.map((r) => rowToMission(db, r));
}

export function updateMission(db: CoreDatabase, id: string, patch: Partial<Pick<Mission, 'status' | 'resultSummary' | 'reportMessageId' | 'cancelRequestedAt' | 'completedAt'>>): Mission {
  const sets: string[] = ['updatedAt = ?'];
  const args: unknown[] = [nowIso()];
  for (const [k, v] of Object.entries(patch)) { sets.push(`${k} = ?`); args.push(v ?? null); }
  // A mission that reached an end state authorizes nothing any more: its file permission is revoked in the same write.
  if (patch.status && TERMINAL_MISSION_STATUSES.has(patch.status)) { const t = nowIso(); sets.push('fileGrantRevokedAt = COALESCE(fileGrantRevokedAt, ?)', 'cloudGrantRevokedAt = COALESCE(cloudGrantRevokedAt, ?)'); args.push(t, t); }
  db.run(`UPDATE missions SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
  return getMission(db, id);
}

export function updateMissionStep(db: CoreDatabase, stepId: string, patch: Partial<Pick<MissionStep, 'status' | 'handoffId' | 'childAttemptId' | 'childConversationId' | 'resultText' | 'error' | 'startedAt' | 'completedAt'>> & { evidence?: MissionStepEvidence | null; artifacts?: MissionArtifact[]; open?: string[]; cause?: OpenCause | null }): void {
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'evidence') { sets.push('evidenceJson = ?'); args.push(v ? JSON.stringify(v) : null); }
    else if (k === 'artifacts') { sets.push('artifactsJson = ?'); args.push(JSON.stringify(v ?? [])); }
    else if (k === 'open') { sets.push('openJson = ?'); args.push(Array.isArray(v) && v.length ? JSON.stringify(v) : null); }
    else if (k === 'cause') { sets.push('causeJson = ?'); args.push(v ? JSON.stringify(v) : null); }
    else { sets.push(`${k} = ?`); args.push(v ?? null); }
  }
  if (!sets.length) return;
  db.run(`UPDATE mission_steps SET ${sets.join(', ')} WHERE id = ?`, [...args, stepId]);
  const missionId = db.get<{ missionId: string }>('SELECT missionId FROM mission_steps WHERE id = ?', [stepId])?.missionId;
  if (missionId) db.run('UPDATE missions SET updatedAt = ? WHERE id = ?', [nowIso(), missionId]);
}

/**
 * Every attempt a step's approval cards can sit on: the step's own task, the anchors that task owns, and the governed
 * anchor of the step's own conversation (core/domain/capabilityDispatch.ts).
 */
export function missionStepAttemptIds(db: CoreDatabase, step: Pick<MissionStep, 'childAttemptId' | 'childConversationId'>): string[] {
  if (!step.childAttemptId) return [];
  return db.all<{ id: string }>(
    `SELECT id FROM attempts WHERE id = ? OR parentAttemptId = ?
     UNION SELECT anchor.id FROM attempts anchor JOIN requests ar ON ar.id = anchor.requestId
      WHERE ar.routeReason = 'm38_capability_dispatch' AND ar.correlationId = ?`,
    [step.childAttemptId, step.childAttemptId, step.childConversationId ?? '']).map((r) => r.id);
}

/**
 * A step that is over (failed, cancelled, interrupted by a restart) can no longer act on an answer. Its unanswered
 * cards are retired as expired, never as a refusal, so they neither linger as something to decide nor block the
 * conversation (found live: a card left by a restart was restored as the chat's active decision).
 */
export function expireStepApprovals(db: CoreDatabase, step: Pick<MissionStep, 'childAttemptId' | 'childConversationId'>, reason: string): number {
  const ids = missionStepAttemptIds(db, step);
  if (!ids.length) return 0;
  const pending = db.all<{ id: string }>(`SELECT id FROM approvals WHERE status = 'pending' AND attemptId IN (${ids.map(() => '?').join(',')})`, ids);
  let n = 0;
  for (const a of pending) { try { expireApproval(db, a.id, { actor: 'core:mission', reason }); n += 1; } catch { /* answered or expired meanwhile */ } }
  return n;
}

/** The unanswered card of a step that has waited longest, or null. */
export function pendingStepApproval(db: CoreDatabase, step: Pick<MissionStep, 'childAttemptId' | 'childConversationId'>): { id: string; requestedAt: string; toolName: string; text: string } | null {
  const ids = missionStepAttemptIds(db, step);
  if (!ids.length) return null;
  const row = db.get<{ id: string; requestedAt: string; summary: string | null }>(`SELECT id, requestedAt, summary FROM approvals WHERE status = 'pending' AND attemptId IN (${ids.map(() => '?').join(',')}) ORDER BY requestedAt LIMIT 1`, ids);
  if (!row) return null;
  const s = parse<Record<string, unknown>>(row.summary, {});
  return { id: row.id, requestedAt: row.requestedAt, toolName: String(s.toolName ?? 'an action'), text: String(s.cardText ?? '').replace(/\s+/g, ' ').trim() };
}

/** The tool name on the card that asks for a list's file permission again. Nothing can be dispatched under it. */
export const RENEW_FILES_TOOL = 'mission_files_renew';

/** The tool name on the card that asks whether an item may be done again although something it did may have happened. Nothing can be dispatched under it. */
export const REPEAT_ITEM_TOOL = 'mission_item_repeat';

/** Whether a person said yes, in the app, to doing this very call again although nobody knows whether it happened. Only a card that names the call counts. */
export function repeatAllowed(db: CoreDatabase, invocationId: string): boolean {
  if (!invocationId) return false;
  return db.all<{ id: string }>(
    "SELECT ap.id FROM approvals ap, json_each(ap.summary, '$.invocationIds') j WHERE ap.status = 'approved' AND json_extract(ap.summary, '$.toolName') = ? AND j.value = ?", [REPEAT_ITEM_TOOL, invocationId])
    .some((a) => approvalDecidedByPerson(db, a.id));
}

/** Puts the new permission on the list: only a card for exactly this list and folder that a person approved in the app. */
export function renewFileGrant(db: CoreDatabase, id: string, approvalId: string): boolean {
  const m = getMission(db, id);
  const a = getApproval(db, approvalId);
  const s = (a.summary ?? {}) as Record<string, unknown>;
  if (m.status !== 'running' || m.cancelRequestedAt || !m.fileGrantFolder) return false;
  if (a.status !== 'approved' || s.toolName !== RENEW_FILES_TOOL || s.missionId !== id || s.workspaceRoot !== m.fileGrantFolder || !approvalDecidedByPerson(db, approvalId)) return false;
  db.run('UPDATE missions SET fileGrantApprovalId = ?, fileGrantExpiresAt = ?, fileGrantRevokedAt = NULL, updatedAt = ? WHERE id = ?', [approvalId, new Date(Date.now() + MISSION_FILE_GRANT_HOURS * 3_600_000).toISOString(), nowIso(), id]);
  return true;
}

/** Retires the cards of the list itself (not of an item) that nobody answered and closes the anchors they sat on. */
export function closeListCards(db: CoreDatabase, missionId: string, reason: string, tools: readonly string[] = [RENEW_FILES_TOOL, REPEAT_ITEM_TOOL]): void {
  const rows = db.all<{ id: string; attemptId: string; status: string }>(
    `SELECT ap.id, ap.attemptId, ap.status FROM approvals ap JOIN attempts a ON a.id = ap.attemptId
      WHERE a.status NOT IN ('completed', 'failed', 'cancelled') AND json_extract(ap.summary, '$.toolName') IN (${tools.map(() => '?').join(',')}) AND json_extract(ap.summary, '$.missionId') = ?`, [...tools, missionId]);
  for (const r of rows) {
    if (r.status === 'pending') expireApproval(db, r.id, { actor: 'core:mission', reason });
    if (!isTerminalAttemptStatus(getAttempt(db, r.attemptId).status)) settleCancelledAttempt(db, r.attemptId, { actor: 'core:mission' });
  }
}

/** Whether the person has been here since: they wrote in this chat, or answered a card. */
export function personSeenSince(db: CoreDatabase, conversationId: string, since: string): boolean {
  return Boolean(db.get("SELECT 1 AS n FROM conversation_messages WHERE conversationId = ? AND role = 'user' AND createdAt > ? LIMIT 1", [conversationId, since])
    ?? db.get("SELECT 1 AS n FROM runtime_events WHERE eventType = 'approval_resolved' AND createdAt > ? AND json_extract(metadata, '$.hostVerified') = 1 LIMIT 1", [since]));
}

/** What a live cloud permission covers: the one provider and model the person saw on the card. */
export interface CloudGrant { missionId: string; approvalId: string; provider: string; model: string }

/**
 * The mission's cloud permission, read from the database each time (never from a flag): present on the row, not revoked or
 * expired, the mission still running, and the card it names approved by a person in the app. Null otherwise.
 */
export function liveCloudGrant(db: CoreDatabase, missionId: string, nowMs = Date.now()): CloudGrant | null {
  const r = db.get<{ status: string; cloudGrantApprovalId: string | null; cloudGrantProvider: string | null; cloudGrantModel: string | null; cloudGrantExpiresAt: string | null; cloudGrantRevokedAt: string | null }>(
    'SELECT status, cloudGrantApprovalId, cloudGrantProvider, cloudGrantModel, cloudGrantExpiresAt, cloudGrantRevokedAt FROM missions WHERE id = ?', [missionId]);
  if (!r || r.status !== 'running' || !r.cloudGrantApprovalId || !r.cloudGrantProvider || !r.cloudGrantModel || r.cloudGrantRevokedAt) return null;
  if (!(Date.parse(r.cloudGrantExpiresAt ?? '') > nowMs)) return null;
  if (db.get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', [r.cloudGrantApprovalId])?.status !== 'approved' || !approvalDecidedByPerson(db, r.cloudGrantApprovalId)) return null;
  return { missionId, approvalId: r.cloudGrantApprovalId, provider: r.cloudGrantProvider, model: r.cloudGrantModel };
}

/** The live cloud permission of the mission that owns this attempt as a step's child, or null (a chat turn, a step without a grant). */
export function liveCloudGrantForAttempt(db: CoreDatabase, attemptId: string): CloudGrant | null {
  const row = db.get<{ missionId: string }>('SELECT missionId FROM mission_steps WHERE childAttemptId = ? LIMIT 1', [attemptId]);
  return row ? liveCloudGrant(db, row.missionId) : null;
}

/** Marks the mission for cancellation; the runner stops the running step and settles the rest. */
export function requestMissionCancel(db: CoreDatabase, id: string): Mission {
  const m = getMission(db, id);
  // Cancelling withdraws the file permission at once, also for an interrupted mission that is never continued.
  db.run('UPDATE missions SET fileGrantRevokedAt = COALESCE(fileGrantRevokedAt, ?), cloudGrantRevokedAt = COALESCE(cloudGrantRevokedAt, ?) WHERE id = ?', [nowIso(), nowIso(), id]);
  if (TERMINAL_MISSION_STATUSES.has(m.status) || m.status === 'interrupted') return getMission(db, id);
  // A paused list has no runner that could settle it.
  if (m.status === 'paused') return updateMission(db, id, { status: 'cancelled', resultSummary: 'Stopped at your request while it was paused. Items that had already finished are kept.', completedAt: nowIso() });
  return updateMission(db, id, { cancelRequestedAt: nowIso() });
}

/** Pause a list after the item that is running. Nothing is stopped; the runner looks at this before each item. */
export function requestMissionPause(db: CoreDatabase, id: string): Mission {
  const m = getMission(db, id);
  if (!m.list) throw new CoreError('invalid_request', 'only a list can be paused; an ordinary mission can be stopped and continued');
  if (m.status !== 'running' || m.cancelRequestedAt) throw new CoreError('invalid_request', `this list is ${m.cancelRequestedAt ? 'stopping' : m.status.replace(/_/g, ' ')}, so there is nothing to pause`);
  return updateList(db, id, { pauseRequested: true });
}

export function updateList(db: CoreDatabase, id: string, patch: Partial<MissionList>): Mission {
  const m = getMission(db, id);
  if (m.list) db.run('UPDATE missions SET listJson = ? WHERE id = ?', [JSON.stringify({ ...m.list, ...patch }), id]);
  return updateMission(db, id, {});
}

/** Puts steps back to "not started". The earlier child (childAttemptId) is kept: the re-run links to it so the replay guard sees what it already did. */
const RESET_STEP = "UPDATE mission_steps SET status = 'pending', error = NULL, handoffId = NULL, childConversationId = NULL, resultText = NULL, evidenceJson = NULL, artifactsJson = NULL, startedAt = NULL, completedAt = NULL, openJson = NULL, causeJson = NULL";
export function reopenItems(db: CoreDatabase, stepIds: readonly string[]): void {
  for (const id of stepIds) db.run(`${RESET_STEP} WHERE id = ?`, [id]);
}

/**
 * Makes a stopped mission runnable again: steps that did not succeed go back to pending, the ones that did are kept
 * (their results still feed the later steps). Finished missions are never reopened.
 *
 * A list goes on where it was:
 *  - continued by Core after a restart: every item that is open with a recorded cause stays open, keeps counting towards the stop rules and
 *    does not get another try. A restart is no reason to begin again.
 *  - continued by the person after a pause or a restart: items open for a reason of their own stay open until the list has come to its end;
 *    those that waited for the person, the model or the disk are tried again.
 *  - continued by the person after its end or a stop: every open item is tried again.
 * Never by any of these: an item of which nobody knows whether something it did happened (a send that timed out). "Continue the list" is no
 * yes to doing that twice; the runner asks on a card that names it (repeatAllowed).
 * Whenever the person continues it, the counts and the time limit start anew: they have seen the report and decided.
 */
export function reopenMission(db: CoreDatabase, id: string, options: { automatic?: boolean } = {}): Mission {
  const m = getMission(db, id);
  if (options.automatic && (m.status !== 'interrupted' || m.autoResumes >= MAX_AUTO_RESUMES)) throw new CoreError('invalid_request', 'this mission is not continued automatically');
  if (!canContinueMission(m)) throw new CoreError('invalid_request', `mission is ${m.status}; only a failed, cancelled, paused or interrupted mission can be continued`);
  const active = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM missions WHERE status = 'running'")?.n ?? 0;
  if (active >= MAX_ACTIVE_MISSIONS) throw new CoreError('invalid_request', `${MAX_ACTIVE_MISSIONS} missions are already running`);
  const restart = options.automatic === true;
  const goesOn = m.list !== null && (restart || m.status === 'paused' || m.status === 'interrupted');
  const again = m.steps.filter((s) => !isItemDone(s) && !(s.status === 'failed' && s.cause?.kind === 'unknown') && !(goesOn && s.status === 'failed' && s.cause && (restart || s.cause.kind === 'item')));
  return db.transaction(() => {
    reopenItems(db, again.map((s) => s.id));
    if (m.list) {
      const { pauseRequested: _p, byItself: _b, triedAgain: _t, oneMore: _o, ...list } = m.list;
      const next: MissionList = restart ? { ...m.list, byItself: true }
        : { ...list, until: list.until && Date.parse(list.until) > Date.now() ? list.until : null, workedBefore: m.steps.reduce((n, s) => n + s.workMs, 0), continuedAt: nowIso() };
      db.run('UPDATE missions SET listJson = ? WHERE id = ?', [JSON.stringify(next), id]);
    }
    // The count is written with the reopening, so a second look at the same mission finds it already used.
    if (options.automatic) db.run('UPDATE missions SET autoResumes = autoResumes + 1 WHERE id = ?', [id]);
    return updateMission(db, id, { status: 'running', cancelRequestedAt: null, completedAt: null, resultSummary: null });
  });
}

/**
 * Boot, after interruptRunningMissionsOnBoot: the missions Core may continue on its own. Only a mission a restart interrupted
 * (never a failed or cancelled one), that the person approved for unattended file work (a live, person-given file permission),
 * and that has not been continued automatically before. Everything else waits for a person, as before. Reads only; the caller
 * reopens each with { automatic: true }, which writes the count in the same transaction.
 */
export function missionsToResumeOnBoot(db: CoreDatabase, nowMs = Date.now()): string[] {
  let rows: Array<{ id: string; fileGrantApprovalId: string; fileGrantExpiresAt: string }>;
  try {
    rows = db.all(
      "SELECT id, fileGrantApprovalId, fileGrantExpiresAt FROM missions WHERE status = 'interrupted' AND cancelRequestedAt IS NULL AND fileGrantApprovalId IS NOT NULL AND fileGrantRevokedAt IS NULL AND autoResumes < ? ORDER BY updatedAt",
      [MAX_AUTO_RESUMES],
    );
  } catch { return []; }
  const granted = rows
    .filter((r) => Date.parse(r.fileGrantExpiresAt) > nowMs && db.get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', [r.fileGrantApprovalId])?.status === 'approved' && approvalDecidedByPerson(db, r.fileGrantApprovalId))
    .map((r) => r.id);
  // A list in a folder the person set to Auto has no card of its own: their Auto, still on, is the permission. Before, a database job of an hour
  // waited after a restart for somebody to press Continue (30 Dec 2026).
  let inAuto: string[] = [];
  try {
    inAuto = db.all<{ id: string; parentAttemptId: string; workspaceRoot: string }>("SELECT id, parentAttemptId, workspaceRoot FROM missions WHERE status = 'interrupted' AND cancelRequestedAt IS NULL AND fileGrantApprovalId IS NULL AND listJson IS NOT NULL AND workspaceRoot IS NOT NULL AND autoResumes < ? ORDER BY updatedAt", [MAX_AUTO_RESUMES])
      .filter((r) => workspaceInFrozenAutoFolder(db, [r.parentAttemptId], r.workspaceRoot, nowMs)).map((r) => r.id);
  } catch { /* a database from before lists */ }
  return [...granted, ...inAuto].slice(0, MAX_ACTIVE_MISSIONS);
}

/** A step finished after an automatic continuation: the mission is moving, so a later restart may continue it again. Without progress it stays at one. */
export function restoreAutoResume(db: CoreDatabase, id: string): void {
  db.run('UPDATE missions SET autoResumes = 0 WHERE id = ? AND autoResumes > 0', [id]);
}

/**
 * Boot, after the missions that may continue on their own were started: every other mission a restart interrupted is told to the
 * person, in its own chat and as a notification, with what is kept and what is needed. Once per interruption: the notification
 * (one per mission and interrupted run) and the chat message are written together. An interruption older than `maxAgeMs` is history.
 */
export function reportInterruptedMissions(db: CoreDatabase, now = new Date(), maxAgeMs = 24 * 3_600_000): string[] {
  const told: string[] = [];
  for (const { id } of db.all<{ id: string }>("SELECT id FROM missions WHERE status = 'interrupted' AND updatedAt >= ? ORDER BY updatedAt", [new Date(now.getTime() - maxAgeMs).toISOString()])) {
    const m = getMission(db, id);
    const done = m.steps.filter((s) => s.status === 'succeeded' || s.status === 'unverified').length;
    const at = m.steps.find((s) => s.status !== 'succeeded' && s.status !== 'unverified');
    const why = (m.list || (m.fileGrantApprovalId && !m.fileGrantRevokedAt)) && m.autoResumes >= MAX_AUTO_RESUMES ? 'It had already been continued once and was cut off again before it finished another step.' : 'Pandesh does not have your permission to continue it alone.';
    const body = `${done} of ${m.steps.length} steps are finished and kept.${at ? ` It stopped in step ${at.idx + 1} (${at.title}).` : ''} ${why} Press Continue on the mission to go on from there.`;
    db.transaction(() => {
      const sent = enqueueNotification(db, { kind: 'task_blocked', sourceId: `mission-interrupted:${m.id}:${at?.childAttemptId ?? 'start'}`, title: 'A mission was interrupted by a restart', body });
      if (!sent.created) return;
      appendMessage(db, m.conversationId, { role: 'assistant', content: `**Mission interrupted**: ${m.objective.slice(0, 200)}\n\n${body}`, actor: 'core:mission' });
      told.push(m.id);
    });
  }
  return told;
}

/**
 * Boot: a mission that was running when Core stopped has no runner any more. It is marked interrupted (never
 * restarted on its own: a step may have been waiting for an approval or holding the GPU) and can be continued.
 */
export function interruptRunningMissionsOnBoot(db: CoreDatabase, why = 'Pandesh restarted'): string[] {
  const rows = db.all<{ id: string }>("SELECT id FROM missions WHERE status = 'running'");
  const now = nowIso();
  for (const r of rows) {
    try { closeListCards(db, r.id, `${why} while the list waited for this answer`); } catch { /* the card expires on its own */ }
    for (const step of db.all<{ childAttemptId: string | null; childConversationId: string | null }>("SELECT childAttemptId, childConversationId FROM mission_steps WHERE missionId = ? AND status = 'running'", [r.id])) {
      try { expireStepApprovals(db, step, `${why} while the mission step that asked was running`); } catch { /* the card expires with its attempt */ }
    }
    try {
      const list = getMission(db, r.id).list;
      const ended = db.all<{ id: string; a: string }>("SELECT s.id AS id, s.childAttemptId AS a FROM mission_steps s JOIN attempts t ON t.id = s.childAttemptId WHERE s.missionId = ? AND s.status = 'running' AND t.status = 'completed'", [r.id]);
      if (list && ended.length) updateList(db, r.id, { endedUnseen: { ...list.endedUnseen, ...Object.fromEntries(ended.map((e) => [e.id, e.a])) } });
    } catch { /* then the item runs again, as before */ }
    // Build 236 review (C): interrupted, not cancelled. Nobody stopped it; continuing the mission runs it again (linked to
    // this child, so the replay guard sees what it already did).
    db.run("UPDATE mission_steps SET status = 'failed', error = ?, completedAt = ? WHERE missionId = ? AND status = 'running'", [`Interrupted: ${why} while this step was running. It was not repeated automatically.`, now, r.id]);
    db.run("UPDATE missions SET status = 'interrupted', resultSummary = ?, updatedAt = ? WHERE id = ?", [`${why} while this mission was running. Nothing after the interrupted step ran; it can be continued.`, now, r.id]);
  }
  return rows.map((r) => r.id);
}

/** Adds the time one try of a list item worked. */
export function addWorkMs(db: CoreDatabase, stepId: string, ms: number): void {
  if (ms > 0) db.run('UPDATE mission_steps SET workMs = workMs + ? WHERE id = ?', [Math.round(ms), stepId]);
}

/** The mission a delegated attempt belongs to (a step's child), if any. */
export function missionForAttempt(db: CoreDatabase, attemptId: string): { missionId: string; stepId: string } | null {
  const row = db.get<{ missionId: string; id: string }>('SELECT missionId, id FROM mission_steps WHERE childAttemptId = ?', [attemptId]);
  return row ? { missionId: row.missionId, stepId: row.id } : null;
}

/** Earlier missions whose objective shares enough subject words with this one, newest first: what worked before. */
export function similarFinishedMissions(db: CoreDatabase, objective: string, limit = 2): Mission[] {
  const words = new Set(objective.toLowerCase().replace(/[^a-z0-9À-ɏ\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 5));
  if (words.size < 2) return [];
  const rows = db.all<Record<string, unknown>>("SELECT * FROM missions WHERE status IN ('completed', 'completed_with_issues') ORDER BY createdAt DESC LIMIT 60");
  const scored = rows.map((r) => {
    const other = new Set(String(r.objective).toLowerCase().replace(/[^a-z0-9À-ɏ\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 5));
    let shared = 0;
    for (const w of words) if (other.has(w)) shared += 1;
    return { r, score: shared / Math.max(1, Math.min(words.size, other.size)), shared };
  }).filter((s) => s.shared >= 2 && s.score >= 0.4).sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => rowToMission(db, s.r));
}
