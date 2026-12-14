/**
 * Learning a procedure from a verified turn (directive 2026-12-14, "autonomous skill learning and reuse").
 *
 * Runs once at the end of a chat turn, after the receipt is stored. Deterministic: no model call. It reads only Core's own
 * records of the attempt (the tool journal and the receipt), never a tool's output or any web text, and keeps parameter
 * NAMES and kinds, never values. A skill it writes is a draft (skill-proposals/), asks for no capability, and changes no
 * permission: a step that changes something still asks the way it always did.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { classifyEffect } from '../domain/toolJournal';
import { getSkillLearningMode, type SkillLearningMode } from '../domain/skillLearningMode';
import { demoteLearned, generalizeRequest, learnedAttemptIds, listLearned, MAX_OFFERS, noteOffer, promoteLearned, saveLearned, type SaveResult, type WorkflowStep } from '../platform/skills/skillWorkflow';
import { allSkillRecords, recordSkillUses, shouldDemote } from '../platform/skills/skillLedger';
import { HELPER_TOOLS } from './missionRunner';
import { isConsequentialTool } from './turnOutcome';
import { getTurnReceipt, type TurnReceipt } from './turnReceipt';

/** Tools that only help Pandesh work: never a step of a procedure. */
export const NOT_A_STEP = new Set([...HELPER_TOOLS, 'update_plan', 'update_task_outcome', 'request_tools', 'capability_explain', 'declare_execution_plan', 'execution_plan_status', 'recall_execution', 'todo_write', 'mission_status']);
export const MIN_DISTINCT_TOOLS = 3;
/** Build 324 (independent review): 12 cut longer procedures short. */
export const MAX_STEPS = 30;
/** Share of a learned skill's steps the turn must have done, in order, for the skill to count as APPLIED (not just selected). */
export const APPLIED_SHARE = 0.6;
export const DAILY_CAP = 10;
const DAILY_KEY = 'skills.learning.daily';
/** The file tools whose result is read back from disk and stays inside the selected folder: the only changing steps auto_low_risk accepts. */
export const LOW_RISK_FILE_TOOLS = new Set(['write_file', 'move_file', 'copy_file', 'create_office_document']);

interface JournalRow { toolName: string; status: string; effect: string; argsJson: string; agentId: string | null }

export interface LearnInput {
  db: CoreDatabase;
  dataDir: string | undefined;
  attemptId: string;
  requestText: string;
  receipt: TurnReceipt | null;
  /** The turn ran on a model on this PC (not a cloud model). */
  local: boolean;
  /** The main assistant, not a delegated specialist. */
  chief: boolean;
  model: string;
  workspaceRoot?: string | null;
  now?: Date;
  /** The owner asked for it ("save this as a skill"): the mode may be off and one tool is enough; VERIFIED is still required and nothing is promoted. */
  explicit?: boolean;
  /** Learned skills this turn applied (skillLifecycle). With exactly one, learning updates that skill's family. */
  appliedSkillIds?: readonly string[];
}

export interface LearnOutcome {
  learned: boolean;
  reason: string;
  mode: SkillLearningMode;
  save?: SaveResult;
  /** What Pi should do next: ask the owner with one card, promote at once, or nothing. */
  promotion: 'none' | 'card' | 'auto';
  steps?: WorkflowStep[];
}

const kindOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function paramsOf(argsJson: string): WorkflowStep['params'] {
  let args: unknown;
  try { args = JSON.parse(argsJson); } catch { return []; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [];
  return Object.entries(args as Record<string, unknown>)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(name))
    .map(([name, value]) => ({ name, kind: kindOf(value) })).slice(0, 12);
}

/**
 * The ordered steps of the turn: successful, not a helper. Only an exact repeat (same tool, same arguments: a retry) is
 * collapsed; two consecutive calls of one tool with different arguments are two steps (Build 324, independent review).
 */
export function stepsOf(rows: readonly JournalRow[], receipt: Pick<TurnReceipt, 'dimensions'>): WorkflowStep[] {
  const passed = new Map<string, Set<string>>();
  for (const c of receipt.dimensions.correctness.checks) if (c.ok) { const s = passed.get(c.tool) ?? new Set<string>(); s.add(c.name); passed.set(c.tool, s); }
  const steps: WorkflowStep[] = [];
  let lastArgs: string | null = null;
  for (const r of rows) {
    if (r.status !== 'succeeded' || NOT_A_STEP.has(r.toolName)) continue;
    if (steps.length && steps[steps.length - 1].tool === r.toolName && lastArgs === r.argsJson) continue;
    lastArgs = r.argsJson;
    const effect = r.effect || classifyEffect(r.toolName);
    steps.push({ tool: r.toolName, params: paramsOf(r.argsJson), effect, consequential: isConsequentialTool(r.toolName), checks: [...(passed.get(r.toolName) ?? [])].slice(0, 6) });
    if (steps.length >= MAX_STEPS) break;
  }
  return steps;
}

const inside = (root: string, file: string): boolean => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * Read-only, or only file tools that read their result back and touched nothing outside the selected folder; nothing external.
 * Build 324 (independent review): POSITIVE evidence is required. An empty created/modified list no longer passes (an empty
 * array satisfies .every()), the receipt must be VERIFIED with scope judged "within" (never "not assessed"), every file step
 * must have left at least one recorded file, and each recorded file must lie inside the selected folder.
 */
export function isLowRisk(steps: readonly WorkflowStep[], receipt: TurnReceipt, workspaceRoot: string | null | undefined): boolean {
  if (receipt.state !== 'VERIFIED' || receipt.dimensions.scope.result !== 'within') return false;
  if (receipt.evidence.externalActions.length) return false;
  let fileSteps = 0;
  for (const s of steps) {
    if (s.effect === 'read' && !isConsequentialTool(s.tool)) continue;
    if (LOW_RISK_FILE_TOOLS.has(s.tool)) { fileSteps += 1; continue; }
    return false;
  }
  if (fileSteps === 0) return true;
  if (!workspaceRoot) return false;
  const touched = [...receipt.evidence.filesCreated, ...receipt.evidence.filesModified];
  if (touched.length === 0) return false;
  return touched.every((f) => inside(workspaceRoot, f));
}

function today(now: Date): string { return now.toISOString().slice(0, 10); }

export function learnFromAttempt(input: LearnInput): LearnOutcome {
  const mode = getSkillLearningMode(input.db);
  const no = (reason: string): LearnOutcome => ({ learned: false, reason, mode, promotion: 'none' });
  if (mode === 'off' && !input.explicit) return no('learning is off');
  if (!input.dataDir) return no('no data folder');
  if (!input.local) return no('cloud turn');
  if (!input.chief) return no('not the main assistant');
  const receipt = input.receipt;
  if (!receipt || receipt.state !== 'VERIFIED') return no(`receipt is ${receipt?.state ?? 'missing'}, not VERIFIED`);
  if (receipt.dimensions.scope.result === 'exceeded') return no('the turn went beyond the request');
  if (receipt.evidence.approvals.some((a) => a.status !== 'approved')) return no('an approval was declined or expired');
  let rows: JournalRow[] = [];
  try { rows = input.db.all<JournalRow>('SELECT toolName, status, effect, argsJson, agentId FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [input.attemptId]); } catch { return no('no journal'); }
  if (rows.some((r) => r.agentId && r.agentId !== 'chief')) return no('delegated work is not learned as one procedure');
  if (rows.some((r) => r.status !== 'succeeded' && (r.effect !== 'read' || isConsequentialTool(r.toolName)) && !NOT_A_STEP.has(r.toolName))) return no('a changing step failed or was declined');
  const steps = stepsOf(rows, receipt);
  if (input.explicit && steps.length === 0) return no('that turn used no tool, so there is no procedure to keep');
  if (!input.explicit && new Set(steps.map((s) => s.tool)).size < MIN_DISTINCT_TOOLS) return no(`fewer than ${MIN_DISTINCT_TOOLS} distinct tools`);
  if (learnedAttemptIds(input.dataDir).has(input.attemptId)) return no('this attempt was already learned');
  const now = input.now ?? new Date();
  const day = getMetadata<{ day: string; count: number }>(input.db, DAILY_KEY);
  const count = day?.day === today(now) ? day.count : 0;
  if (count >= DAILY_CAP) return no(`daily limit of ${DAILY_CAP} reached`);

  const appliedLearned = (input.appliedSkillIds ?? []).filter((id) => listLearned(input.dataDir).some((l) => l.id === id && l.location === 'skill'));
  const save = saveLearned(input.dataDir, { steps, generalizedRequest: generalizeRequest(input.requestText), attemptId: input.attemptId, model: input.model, nowIso: now.toISOString(), ...(appliedLearned.length === 1 ? { familyHint: appliedLearned[0] } : {}) });
  if (!save.ok || save.action === 'counted') return { learned: false, reason: save.detail, mode, save, promotion: 'none' };
  setMetadata(input.db, DAILY_KEY, { day: today(now), count: count + 1 });

  let promotion: LearnOutcome['promotion'] = 'none';
  if (!input.explicit && save.location === 'draft' && (mode === 'suggest' || mode === 'auto_low_risk')) {
    const draft = listLearned(input.dataDir).find((l) => l.id === save.id && l.location === 'draft');
    if (mode === 'auto_low_risk' && isLowRisk(steps, receipt, input.workspaceRoot)) promotion = 'auto';
    else if (draft && draft.workflow.promotion.offers < MAX_OFFERS) promotion = 'card';
  }
  return { learned: true, reason: save.detail, mode, save, promotion, steps };
}

/** The text of the one promotion card: name, steps, tools, and what a skill can never do. */
export function promotionCardText(outcome: LearnOutcome): string {
  const steps = (outcome.steps ?? []).map((s, i) => `${i + 1}. ${s.tool}${s.consequential ? ' (asks first)' : ''}`).join('\n');
  const tools = [...new Set((outcome.steps ?? []).map((s) => s.tool))].join(', ');
  return `Pandesh learned a procedure from the task it just finished and checked ("${outcome.save?.id}", version ${outcome.save?.version}).\nSteps:\n${steps}\nTools: ${tools}.\nIf you accept, Pandesh may suggest these steps for similar requests. It never skips approvals: every step that changes something still asks you, and a skill can grant no permission. You can turn it off again at any time.`;
}

/** Approve → the draft becomes an active skill. */
export async function acceptPromotion(input: { db: CoreDatabase; dataDir: string; id: string }): Promise<{ ok: boolean; detail: string }> {
  return promoteLearned(input.dataDir, input.id);
}

export function recordOffer(dataDir: string, id: string): void { noteOffer(dataDir, id); }

export interface SkillLifecycle {
  /** Offered to the model as guidance for this request. */
  selected: string[];
  /** Read in full by the model (read_skill). */
  read: string[];
  /** Actually followed: the turn did the skill's steps (a learned skill) or read it (a skill the owner wrote). */
  applied: string[];
  /** Per learned skill: how many of its steps the turn did, in order. */
  followed: Record<string, { matched: number; of: number }>;
}

/** How many of the wanted tools appear in the done list in the same order (greedy subsequence). */
export function orderedMatch(wanted: readonly string[], done: readonly string[]): number {
  let i = 0;
  for (const tool of done) if (i < wanted.length && tool === wanted[i]) i += 1;
  return i;
}

/**
 * Selection is not use (Build 324, independent review). A learned skill counts as APPLIED only when the turn's own successful
 * steps (Core's tool journal, main assistant) contain at least APPLIED_SHARE of the skill's steps in the skill's order. A skill
 * the owner wrote has no step list: it counts as applied when the model read it in full. Only applied skills reach the ledger,
 * so ranking and demotion never learn from a skill that was merely shown.
 */
export function skillLifecycle(input: { db: CoreDatabase; dataDir: string | undefined; attemptId: string; selected: Iterable<string>; read: Iterable<string> }): SkillLifecycle {
  const selected = [...new Set(input.selected)];
  const read = [...new Set(input.read)];
  let rows: Array<{ toolName: string; status: string; agentId: string | null }> = [];
  try { rows = input.db.all('SELECT toolName, status, agentId FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [input.attemptId]); } catch { rows = []; }
  const done = rows.filter((r) => r.status === 'succeeded' && (!r.agentId || r.agentId === 'chief') && !NOT_A_STEP.has(r.toolName)).map((r) => r.toolName);
  const learned = new Map(listLearned(input.dataDir).filter((l) => l.location === 'skill').map((l) => [l.id, l.workflow] as const));
  const applied: string[] = [];
  const followed: SkillLifecycle['followed'] = {};
  for (const id of new Set([...selected, ...read])) {
    const workflow = learned.get(id);
    if (workflow) {
      const wanted = workflow.steps.map((st) => st.tool);
      const matched = orderedMatch(wanted, done);
      followed[id] = { matched, of: wanted.length };
      if (wanted.length && matched >= Math.max(1, Math.ceil(wanted.length * APPLIED_SHARE))) applied.push(id);
    } else if (read.includes(id)) {
      applied.push(id);
    }
  }
  return { selected, read, applied, followed };
}

/**
 * End of turn: write one ledger row per skill APPLIED (see skillLifecycle) with the turn's final state, then demote a learned
 * skill whose record is bad. Idempotent: a second call for the same attempt writes nothing.
 */
export function settleSkillUses(input: { db: CoreDatabase; dataDir: string | undefined; skillIds: Iterable<string>; attemptId: string; state: string; now?: Date }): { written: number; demoted: string[] } {
  const ids = [...new Set(input.skillIds)];
  const written = recordSkillUses(input.db, ids, input.attemptId, input.state, (input.now ?? new Date()).toISOString());
  const demoted: string[] = [];
  if (written > 0 && input.dataDir) {
    const records = allSkillRecords(input.db);
    for (const l of listLearned(input.dataDir)) {
      if (l.location !== 'skill' || !ids.includes(l.id)) continue;
      const rec = records.get(l.id);
      if (rec && shouldDemote(rec) && demoteLearned(input.dataDir, l.id, 'ledger').ok) demoted.push(l.id);
    }
  }
  return { written, demoted };
}

export interface LearnLastResult { ok: boolean; id?: string; name?: string; steps?: number; version?: number; message: string }

/**
 * "Save this as a skill": the newest finished turn of this conversation becomes a draft, if Core verified it. Same builder as
 * the automatic path (no argument values, no capabilities), one tool is enough, the mode does not matter, and nothing is
 * activated here: the owner (or a spoken yes in the host) turns the draft on.
 */
export function learnLastVerified(input: { db: CoreDatabase; dataDir: string | undefined; conversationId: string | null; now?: Date }): LearnLastResult {
  if (!input.dataDir) return { ok: false, message: 'I have no place to keep skills yet.' };
  if (!input.conversationId) return { ok: false, message: 'There is no finished task in this chat yet.' };
  let row: { attemptId: string; state: string; requestId: string | null } | undefined;
  try { row = input.db.get<{ attemptId: string; state: string; requestId: string | null }>('SELECT attemptId, state, requestId FROM attempt_receipts WHERE conversationId = ? ORDER BY judgedAt DESC LIMIT 1', [input.conversationId]); } catch { row = undefined; }
  if (!row) return { ok: false, message: 'There is no finished task in this chat yet, so there is nothing to save.' };
  const receipt = getTurnReceipt(input.db, row.attemptId);
  if (!receipt || receipt.state !== 'VERIFIED') return { ok: false, message: `I can only save a task I checked and confirmed. The last one ended as ${(receipt?.state ?? row.state).toLowerCase().replace('_', ' ')}${receipt?.reason ? `: ${receipt.reason}` : ''}.` };
  let requestText = '';
  try { requestText = input.db.get<{ currentMessage: string }>('SELECT currentMessage FROM requests WHERE id = ?', [row.requestId])?.currentMessage ?? ''; } catch { requestText = ''; }
  const known = listLearned(input.dataDir).find((l) => l.workflow.provenance.attemptIds.includes(row!.attemptId));
  if (known) return { ok: true, id: known.id, version: known.workflow.version, message: `That task is already saved as "${known.id}".` };
  const out = learnFromAttempt({
    db: input.db, dataDir: input.dataDir, attemptId: row.attemptId, requestText, receipt, model: receipt.evidence.model ?? '',
    local: (receipt.evidence.provider ?? 'local') === 'local' || receipt.evidence.provider === 'ollama', chief: true, explicit: true, ...(input.now ? { now: input.now } : {}),
  });
  if (!out.learned || !out.save) {
    const already = out.save && out.save.action === 'counted' ? out.save : null;
    return already ? { ok: true, id: already.id, version: already.version, message: `That task is already saved as "${already.id}".` } : { ok: false, message: `I did not save it: ${out.reason}.` };
  }
  return { ok: true, id: out.save.id, version: out.save.version, steps: out.steps?.length ?? 0, message: `Saved as a draft "${out.save.id}" with ${out.steps?.length ?? 0} step${out.steps?.length === 1 ? '' : 's'}.` };
}
