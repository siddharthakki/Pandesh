/**
 * Learning a procedure from a verified turn (directive 2026-12-14, "autonomous skill learning and reuse").
 *
 * Runs once at the end of a chat turn, after the receipt is stored. Deterministic: no model call. It reads only Core's own
 * records of the attempt (the tool journal and the receipt), never a tool's output or any web text, and keeps parameter
 * NAMES and kinds, never values. A skill it writes is a draft (skill-proposals/), asks for no capability, and changes no
 * permission: a step that changes something still asks the way it always did.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { classifyEffect } from '../domain/toolJournal';
import { getSkillLearningMode, type SkillLearningMode } from '../domain/skillLearningMode';
import { generalizeRequest, listLearned, MAX_OFFERS, noteOffer, promoteLearned, rollbackLearned, saveLearned, type SaveResult, type WorkflowStep } from '../platform/skills/skillWorkflow';
import { allSkillRecords, recordSkillUses, shouldDemote } from '../platform/skills/skillLedger';
import { practiceTurn } from '../platform/skills/practiceTurns';
import { PLAN_RECORD_TOOL_NAMES } from './bookkeepingTools';
import { HELPER_TOOLS, missionProcedure } from './missionRunner';
import { draftsDir, proposeSkill } from '../platform/skills/skillCatalog';
import { skillsDir } from '../platform/skills/skillService';
import { saveRecoveryLesson } from '../platform/skills/practiceSkill';
import { jobEvents, recoveryOf, type Job, type Recovery } from './recoveryLessons';
import type { Mission } from '../domain/missions';
import { isConsequentialTool } from './turnOutcome';
import { getTurnReceipt, type TurnReceipt } from './turnReceipt';

/** Tools that only help Pandesh work: never a step of a procedure. */
export const NOT_A_STEP: ReadonlySet<string> = new Set([...HELPER_TOOLS, ...PLAN_RECORD_TOOL_NAMES]); // Build 326: shared lists (bookkeepingTools.ts)
/**
 * Qualifying a procedure (review 2026-12-14, Q3: "remove three distinct tools as a mandatory condition"). A candidate must be
 * meaningfully complex (QUALIFY_SCORE: a look-up counts 1, a change 2, a rich tool such as an Office, ComfyUI, Blender or n8n
 * step 4 on its own) and parameterizable (at least one step takes inputs). Verified output, no unintended effects and a stable
 * procedure are required separately (VERIFIED receipt, scope not exceeded, no failed changing step).
 */
export const QUALIFY_SCORE = 4;
const RICH_TOOL = /^(?:create_office_document|office_|excel_|word_|powerpoint_|comfyui_|blender_|n8n_|image_generate|video_generate|media_create)/;
export function procedureScore(steps: readonly WorkflowStep[]): number {
  return steps.reduce((n, s) => n + (RICH_TOOL.test(s.tool) ? 4 : s.consequential || s.effect !== 'read' ? 2 : 1), 0);
}
export function qualifies(steps: readonly WorkflowStep[]): { ok: boolean; reason: string } {
  const score = procedureScore(steps);
  if (score < QUALIFY_SCORE) return { ok: false, reason: `not complex enough to keep (score ${score} of ${QUALIFY_SCORE})` };
  if (!steps.some((s) => s.params.length > 0)) return { ok: false, reason: 'no step takes inputs, so nothing could be reused with new ones' };
  return { ok: true, reason: `score ${score}` };
}

export type PolicyAnswer = 'yes' | 'review' | 'no';
/**
 * The learning policy table (review 2026-12-14, Q3). Per activity: may it be suggested with a card ("yes"), only kept as a draft
 * for the owner to look at ("review"), or not learned ("no"); and may auto_low_risk promote it without asking.
 *   read and summarize / new file in the folder / new copy at a new destination: suggest yes, auto yes (fresh destination only)
 *   move files, modify or overwrite existing documents: suggest yes, auto review (asks)
 *   delete, send, submit, change settings, run scripts or anything else that acts outside files: suggest review, auto no
 *   missing evidence: not learned
 * Learning never widens a permission: a learned skill asks for no capability (requires: []).
 */
export function learningPolicy(steps: readonly WorkflowStep[], receipt: TurnReceipt): { suggest: PolicyAnswer; auto: PolicyAnswer; reason: string } {
  const ev = receipt.evidence;
  if (!ev || !Array.isArray(ev.filesCreated) || !Array.isArray(ev.filesModified) || !Array.isArray(ev.externalActions)) return { suggest: 'no', auto: 'no', reason: 'the receipt has no evidence' };
  const fileSteps = steps.filter((s) => LOW_RISK_FILE_TOOLS.has(s.tool)).length;
  if (fileSteps > 0 && ev.filesCreated.length + ev.filesModified.length === 0) return { suggest: 'no', auto: 'no', reason: 'file steps left no recorded file (missing evidence)' };
  const actsOutside = steps.some((s) => s.consequential && !LOW_RISK_FILE_TOOLS.has(s.tool)) || ev.externalActions.length > 0;
  if (actsOutside) return { suggest: 'review', auto: 'no', reason: 'it deletes, sends, submits, changes settings or runs something' };
  if (steps.some((s) => s.tool === 'move_file') || ev.filesModified.length > 0) return { suggest: 'yes', auto: 'review', reason: 'it moves or changes existing files' };
  return { suggest: 'yes', auto: 'yes', reason: 'it reads and makes new files only' };
}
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
  /** Something went wrong and was put right: kept in the lesson for this kind of task. Always a draft, never promoted or offered by a card here. */
  lesson?: { id: string; action: 'created' | 'updated' | 'counted' };
  /** Why there is no lesson. */
  noLesson?: string;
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
  // Review R.66: a check belongs to ONE call. Checks that say which call of the tool they came from attach to that call's
  // step only; checks from older receipts (no call number) fall back to the tool name.
  const passed = new Map<string, Set<string>>();
  const add = (key: string, name: string) => { const s = passed.get(key) ?? new Set<string>(); s.add(name); passed.set(key, s); };
  const numbered = receipt.dimensions.correctness.checks.some((c) => c.call !== undefined);
  for (const c of receipt.dimensions.correctness.checks) if (c.ok) add(numbered ? `${c.tool}#${c.call ?? -1}` : c.tool, c.name);
  const callNo = new Map<string, number>();
  const steps: WorkflowStep[] = [];
  let lastArgs: string | null = null;
  for (const r of rows) {
    const n = callNo.get(r.toolName) ?? 0;
    if (isConsequentialTool(r.toolName)) callNo.set(r.toolName, n + 1);
    if (r.status !== 'succeeded' || NOT_A_STEP.has(r.toolName)) continue;
    if (steps.length && steps[steps.length - 1].tool === r.toolName && lastArgs === r.argsJson) continue;
    lastArgs = r.argsJson;
    const effect = r.effect || classifyEffect(r.toolName);
    steps.push({ tool: r.toolName, params: paramsOf(r.argsJson), effect, consequential: isConsequentialTool(r.toolName), checks: [...(passed.get(numbered ? `${r.toolName}#${n}` : r.toolName) ?? [])].slice(0, 6) });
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

const ONLY_OPENS = /^(?:open_app|operate_open_app|open_local_file|operate_read|find_installed_app)$/;

/** What a finished turn teaches: its procedure when Core verified it, and what went wrong and was put right on the way. */
export function learnFromAttempt(input: LearnInput): LearnOutcome {
  const lesson = input.explicit ? {} : learnRecovery(input); // first: both count against the same daily limit
  return { ...learnProcedure(input), ...lesson };
}

function learnRecovery(input: LearnInput): Pick<LearnOutcome, 'lesson' | 'noLesson'> {
  const no = (noLesson: string) => ({ noLesson });
  const { db, dataDir, receipt } = input;
  if (getSkillLearningMode(db) === 'off' || !dataDir || !input.local || !input.chief || practiceTurn(input.attemptId) || receipt?.state !== 'VERIFIED') return {};
  try {
    const found = recoveryOf({ db, attemptId: input.attemptId, requestText: input.requestText, receipt, helper: NOT_A_STEP, safe: LOW_RISK_FILE_TOOLS });
    return 'none' in found ? no(found.none) : keepLesson(db, dataDir, found, input.attemptId, stepsOf(journalOf(db, input.attemptId), receipt), input.model, input.now);
  } catch (err) { return no(`not compared: ${err instanceof Error ? err.message : String(err)}`); }
}

const journalOf = (db: CoreDatabase, attemptId: string): JournalRow[] => db.all<JournalRow>('SELECT toolName, status, effect, argsJson, agentId FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]);

/** `doneId`: the attempt or job this is about. A second call for it writes nothing. */
function keepLesson(db: CoreDatabase, dataDir: string, found: Recovery, doneId: string, steps: WorkflowStep[], model: string, at?: Date): Pick<LearnOutcome, 'lesson' | 'noLesson'> {
  const now = at ?? new Date(); const day = getMetadata<{ day: string; count: number }>(db, DAILY_KEY); const count = day?.day === today(now) ? day.count : 0;
  if (count >= DAILY_CAP) return { noLesson: `daily limit of ${DAILY_CAP} reached` };
  const saved = saveRecoveryLesson(dataDir, { events: found.events, tags: found.tags, steps, attemptIds: [...found.attemptIds.filter((x) => x !== doneId).slice(-5), doneId], tools: new Set([...steps.map((s) => s.tool), ...found.attemptIds.flatMap((id) => journalOf(db, id).map((r) => r.toolName))]), model, nowIso: now.toISOString() });
  if (saved.action === 'refused') return { noLesson: saved.detail };
  if (saved.action !== 'counted') setMetadata(db, DAILY_KEY, { day: today(now), count: count + 1 });
  return { lesson: { id: saved.id, action: saved.action } };
}

/**
 * The same for long work: one mission, or one item of it, once Core has verified its end. Call it once when the job is done; a
 * second call for the same `id` writes nothing. Never throws.
 */
export function learnFromJob(input: { db: CoreDatabase; dataDir: string | undefined; id: string; job: Job; model: string; /** Every attempt ran on a model on this PC. */ local: boolean; now?: Date }): Pick<LearnOutcome, 'lesson' | 'noLesson'> {
  try {
    if (getSkillLearningMode(input.db) === 'off') return { noLesson: 'learning is off' };
    if (!input.dataDir || !input.local) return { noLesson: input.local ? 'no data folder' : 'cloud work' };
    const found = jobEvents({ db: input.db, job: input.job, helper: NOT_A_STEP, safe: LOW_RISK_FILE_TOOLS });
    if ('none' in found) return { noLesson: found.none };
    const seen = new Set<string>(); // each tool that worked, once: a long job has no step list worth following
    const steps = input.job.attemptIds.flatMap((id) => stepsOf(journalOf(input.db, id), { dimensions: { correctness: { result: 'not_checked', checks: [] } } as unknown as TurnReceipt['dimensions'] })).filter((s) => !seen.has(s.tool) && Boolean(seen.add(s.tool)));
    return keepLesson(input.db, input.dataDir, found, `job:${input.id}`, steps, input.model, input.now);
  } catch (err) { return { noLesson: `not compared: ${err instanceof Error ? err.message : String(err)}` }; }
}

function learnProcedure(input: LearnInput): LearnOutcome {
  const mode = getSkillLearningMode(input.db);
  const no = (reason: string): LearnOutcome => ({ learned: false, reason, mode, promotion: 'none' });
  if (mode === 'off' && !input.explicit) return no('learning is off');
  if (practiceTurn(input.attemptId)) return no('a practice turn (the Academy judges it from the files)');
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
  // Review 2: a procedure cut at MAX_STEPS would be learned incomplete; it is not learned at all.
  if (steps.length >= MAX_STEPS) return no(`the procedure has more than ${MAX_STEPS - 1} steps; an incomplete copy is not kept`);
  if (input.explicit && steps.length === 0) return no('that turn used no tool, so there is no procedure to keep');
  // Opening an app or a file and reading its window scores 4, yet there is nothing to reuse. The person may still ask to keep it.
  if (!input.explicit && steps.length > 0 && steps.every((s) => ONLY_OPENS.test(s.tool))) return no('opening something is not a procedure');
  const qualified = qualifies(steps);
  if (!input.explicit && !qualified.ok) return no(qualified.reason);
  const policy = learningPolicy(steps, receipt);
  if (policy.suggest === 'no') return no(policy.reason);
  if (listLearned(input.dataDir).some((l) => l.workflow.provenance.origin !== 'recovery' && l.workflow.provenance.attemptIds.includes(input.attemptId))) return no('this attempt was already learned');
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
    // A single step holds little beyond a tool's name: it needs the person's yes (the card below) or an Academy exam.
    if (mode === 'auto_low_risk' && steps.length > 1 && policy.auto === 'yes' && isLowRisk(steps, receipt, input.workspaceRoot)) promotion = 'auto';
    // "review" activities are kept as a draft for the Skills page; only "yes" activities get a card.
    else if (policy.suggest === 'yes' && draft && draft.workflow.promotion.offers < MAX_OFFERS) promotion = 'card';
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
  /**
   * Build 326 (audit B2): a learned skill that was both offered AND read in full but whose steps the turn did not follow
   * (under APPLIED_SHARE). It is not "applied", yet it steered the model: if the turn ended FAILED it is a failure for it.
   */
  misled: string[];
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
  const misled: string[] = [];
  for (const id of new Set([...selected, ...read])) {
    const workflow = learned.get(id);
    if (workflow?.steps.length) { // a skill brought in as text has none: like the owner's own, it counts when it was read
      // The steps that change something are the procedure; look-ups and read-backs around them vary from run to run
      // (Build 324 acceptance: a 7-step skill with 4 incidental reads was never "applied" although its changes were made).
      const changing = workflow.steps.filter((st) => st.consequential || st.effect !== 'read');
      const wanted = (changing.length ? changing : workflow.steps).map((st) => st.tool);
      const matched = orderedMatch(wanted, done);
      followed[id] = { matched, of: wanted.length };
      if (wanted.length && matched >= Math.max(1, Math.ceil(wanted.length * APPLIED_SHARE))) applied.push(id);
      else if (selected.includes(id) && read.includes(id)) misled.push(id);
    } else if (read.includes(id)) {
      applied.push(id);
    }
  }
  return { selected, read, applied, followed, misled };
}

/**
 * End of turn: write one ledger row per skill APPLIED (see skillLifecycle) with the turn's final state, then demote a learned
 * skill whose record is bad. Idempotent: a second call for the same attempt writes nothing.
 */
export function settleSkillUses(input: { db: CoreDatabase; dataDir: string | undefined; skillIds: Iterable<string>; attemptId: string; state: string; now?: Date; /** Build 326 (audit B2): see SkillLifecycle.misled; recorded only when the turn ended FAILED. */ misled?: Iterable<string> }): { written: number; demoted: string[] } {
  if (practiceTurn(input.attemptId)) return { written: 0, demoted: [] };
  const applied = [...new Set(input.skillIds)];
  // One row per skill per attempt (the ledger's primary key): a skill that was applied is never also counted as misled.
  const misled = input.state === 'FAILED' ? [...new Set(input.misled ?? [])].filter((id) => !applied.includes(id)) : [];
  const ids = [...applied, ...misled];
  const written = recordSkillUses(input.db, ids, input.attemptId, input.state, (input.now ?? new Date()).toISOString());
  const demoted: string[] = [];
  if (written > 0 && input.dataDir) {
    const records = allSkillRecords(input.db);
    for (const l of listLearned(input.dataDir)) {
      if (l.location !== 'skill' || !ids.includes(l.id)) continue;
      const rec = records.get(l.id);
      if (rec && shouldDemote(rec) && rollbackLearned(input.dataDir, l.id, 'ledger').ok) demoted.push(l.id);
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
  const known = listLearned(input.dataDir).find((l) => l.workflow.provenance.origin !== 'recovery' && l.workflow.provenance.attemptIds.includes(row!.attemptId));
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

export interface MissionLearnOutcome { proposed: boolean; reason: string; id?: string }

/** The skill id of a mission's one proposal: derived from the mission id alone, so it is the same on every call and after every restart. */
export function missionSkillId(missionId: string): string { return `mission-${String(missionId).toLowerCase().replace(/^msn_/, '').replace(/[^a-z0-9]+/g, '-')}`.slice(0, 49).replace(/-+$/, ''); }

/**
 * A mission that finished 'completed' is proposed ONCE as a draft skill (the same proposal store as every learned skill, the same
 * learning-mode setting and the same daily limit). No model call. Idempotent: the id comes from the mission id and an existing draft
 * or skill with that id means nothing is written and nothing is counted. Never throws: it runs at the end of a mission.
 * The draft is never promoted here: it waits in the Skills list for the owner (a promotion card needs a live chat turn to ask in).
 */
export function learnFromMission(input: { db: CoreDatabase; dataDir: string | undefined; mission: Mission; agentName: (id: string) => string; now?: Date }): MissionLearnOutcome {
  try {
    const no = (reason: string): MissionLearnOutcome => ({ proposed: false, reason });
    if (input.mission.status !== 'completed') return no(`the mission ended as ${input.mission.status}, not completed`);
    if (getSkillLearningMode(input.db) === 'off') return no('learning is off');
    if (!input.dataDir) return no('no data folder');
    const id = missionSkillId(input.mission.id);
    if (fs.existsSync(path.join(draftsDir(input.dataDir), id)) || fs.existsSync(path.join(skillsDir(input.dataDir), id))) return no('this mission was already proposed');
    const draft = missionProcedure(input.mission, input.agentName);
    if (!draft) return no('not every step is backed by recorded tool calls, or the objective is too short to name a skill');
    const now = input.now ?? new Date();
    const day = getMetadata<{ day: string; count: number }>(input.db, DAILY_KEY);
    const count = day?.day === today(now) ? day.count : 0;
    if (count >= DAILY_CAP) return no(`daily limit of ${DAILY_CAP} reached`);
    const saved = proposeSkill(input.dataDir, { ...draft, id, source: `mission:${input.mission.id}` });
    if (!saved.ok) return no(saved.text.slice(0, 200));
    setMetadata(input.db, DAILY_KEY, { day: today(now), count: count + 1 });
    return { proposed: true, reason: 'saved as a draft', id };
  } catch (err) {
    return { proposed: false, reason: `not proposed: ${err instanceof Error ? err.message : String(err)}` };
  }
}
