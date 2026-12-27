/**
 * Escalation: Pandesh does not give up on a task while a stronger model it may use has not tried it.
 *
 * Owner report 2026-11-12 (widget chat): gemma4:12b ran two web searches, wrote nothing, said "I'm starting now", and
 * the turn ended as "completed". Auto reroute never looked at it — it only acts on FAILED attempts whose model Core
 * chose itself — and the desktop's model pick counted as exact. The owner's rule:
 *
 *   1. A turn that ended unfinished (a build request with nothing built, a turn with no reply) or failed with a model
 *      failure is continued by a stronger INSTALLED local model, announced in the chat.
 *   2. This repeats until the strongest local model has tried (at most MAX_ESCALATIONS steps).
 *   3. A cloud model is never used without asking the user first.
 *   4. When nothing stronger is left, Core reports from its records which models tried, what each really did, and why
 *      the task is not done — never "I'm working on it".
 *
 * Only local picks escalate: a cloud model the user picked is exact (it never silently falls back), and a stopped task
 * or one with a side effect already applied is never re-run.
 */
import { shortModelName } from '../shared/plainWords';
import type { CoreDatabase } from '../db/connection';
import type { AttemptRecord } from '../shared/wireTypes';
import { getAttempt, rerouteAttempt } from '../domain/attempts';
import { getAttemptContext } from '../domain/attemptContext';
import { getRequest } from '../domain/requests';
import { appendMessage } from '../domain/conversations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { classifyFailureFingerprint } from '../platform/autoReroute';
import { modelIsFixedByMission } from './missionModels';
import { practiceTurn } from '../platform/skills/practiceTurns';
import { providerDeclaresNoChat } from '../domain/empiricalRouting';
import { cloudProviderLabel } from './attemptModelBackend';
import type { PreferredCloudModel } from './cloudCredentials';
import { detectGpuAsync } from './hardwareCapacity';
import { clearModelInfoCache, estimateModelBytes, gpuBudgetBytes, modelMemoryProfile, showModel, type ModelMemoryProfile } from './ollamaModelInfo';
import { clearOllamaCapabilitiesCache } from './ollamaCatalog';
import { APPROVED_LOCAL_MODELS, approvedRank, isApprovedLocalModel } from '../shared/approvedModels';
import { isConsequentialTool, REFUSED_PATTERN } from './turnOutcome';
import { argumentsWereTheProblem } from './toolCallRepair';
import { causeAllowsStrongerModel, classifyTurnFailure, recoveryFor, type TurnFailureCause } from './routing/failureCause';
import { coreRuleRefusalOf, turnFailureFacts } from './routing/turnFailureFacts';
import { resolveRoutingMode, type RoutingMode } from './routing/measuredRouting';
import { defaultOllamaUrl } from './inference/gatewayConfig';
import type { EngineAdapter } from './inference/engineAdapters';
import { localModelRef, parseLocalModelRef } from './inference/engineRegistry';
import { capabilityOf } from '../shared/modelCapabilities';
import { asksWhatIsInFront } from './screenClaims';
import { enginesThatTimedOutLoading } from './routing/turnFailureFacts';
import { withDeadline } from './routing/engineRoutingInput';

/** The context size Pandesh runs local models at (piAgentEngine PI_CONTEXT_WINDOW). */
const ESCALATION_NUM_CTX = 32_768;
/** A request about what is on the screen or in a picture needs a model that can see. */
const NEEDS_SIGHT = /\b(?:on|of)\s+(?:my|the)\s+screen\b|\bscreenshot\b|\bwhat(?:'s| is| do you see)\b[^.?!]{0,40}\b(?:screen|image|picture|photo)\b|\b(?:this|attached|the)\s+(?:image|picture|photo|screenshot)\b/i;
export function needsSight(requestText: string): boolean { return NEEDS_SIGHT.test(String(requestText ?? '')) || asksWhatIsInFront(requestText); }

export const MAX_ESCALATIONS = 2;
const OLLAMA = 'ollama';

/** One installed local model, as Ollama reports it. */
export interface InstalledModel {
  name: string;
  /** Parameter count in billions (Ollama `details.parameter_size`); undefined when Ollama does not say. */
  paramsB?: number;
  capabilities: string[];
  /** GPU memory it needs at Pandesh's context size (weights + KV cache + buffers); undefined when unknown. */
  estimatedBytes?: number;
  /** The same estimate in its parts (weights, context cache at several sizes), for the capability explorer. */
  memory?: ModelMemoryProfile;
}

/** "llama-swap#strata-qwen4-35b-a3b-iq3xxs" -> 35; undefined when the name does not say. */
export function sizeInName(ref: string): number | undefined {
  const m = /(?<![\w.])(\d{1,3}(?:\.\d+)?)b(?![a-z0-9])/i.exec(ref.split('#').pop()!);
  return m ? Number(m[1]) : undefined;
}

export type EscalationPlan =
  | { kind: 'escalate'; model: string; reason: string }
  | { kind: 'exhausted'; reason: string };

/** A model Ollama has loaded right now (`/api/ps`): its measured footprint, not an estimate. */
export interface ResidentModel { sizeBytes: number; vramBytes: number; contextLength: number }

export function parseParamsB(text: string | undefined): number | undefined {
  const m = String(text ?? '').trim().match(/^([\d.]+)\s*([BMK])?/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = (m[2] ?? 'B').toUpperCase();
  return unit === 'B' ? n : unit === 'M' ? n / 1000 : n / 1_000_000;
}

/** How far past the GPU budget a model may be and still be used with part of it on the CPU. */
const PARTIAL_OFFLOAD_FACTOR = 1.5;

/**
 * What a model needs in graphics memory to run this task at Pandesh's context size. For a model Ollama has loaded, its
 * measured footprint counts (G, Build 236): the existing allocation is already there, so only the context cache it still
 * has to grow is added. Otherwise the estimate. `onCpu`: it is loaded right now with part of it on the CPU.
 */
function memoryNeed(m: InstalledModel, resident: ResidentModel | undefined): { bytes?: number; measured: boolean; onCpu: boolean } {
  if (!resident || resident.sizeBytes <= 0) return { bytes: m.estimatedBytes, measured: false, onCpu: false };
  const onCpu = resident.vramBytes < resident.sizeBytes;
  if (resident.contextLength >= ESCALATION_NUM_CTX) return { bytes: resident.sizeBytes, measured: true, onCpu };
  const kv32 = m.memory?.kvByCtx.find((k) => k.ctx === ESCALATION_NUM_CTX)?.bytes;
  const growth = kv32 === undefined ? 0 : Math.max(0, kv32 * (1 - resident.contextLength / ESCALATION_NUM_CTX));
  return { bytes: resident.sizeBytes + growth, measured: true, onCpu };
}

/**
 * The next model to try (C1, Build 236): the first owner-approved model, in the approved order, that is installed, can
 * chat (and use tools / see, when the task needs it), has not tried this task yet, and is not weaker than the strongest one
 * that already tried. A model outside the approved list is never chosen; when none is left the limitation is reported.
 */
export function planEscalation(input: {
  usedModels: readonly string[];
  installed: readonly InstalledModel[];
  needsTools: boolean;
  needsVision: boolean;
  requestText: string;
  escalationsSoFar: number;
  /** Usable GPU memory. A model that would not fit runs partly on the CPU: far slower, and it blocks the next turns. */
  gpuBudgetBytes?: number;
  /** The owner-approved local models; defaults to the production list. */
  approved?: readonly string[];
  /** Models Ollama has loaded right now (`/api/ps`), by name: their measured footprint replaces the estimate. */
  resident?: ReadonlyMap<string, ResidentModel>;
  /**
   * Build 242: 'smaller' after a resource failure (out of memory, lease refused): a smaller approved model that fits
   * entirely, never a bigger one and never partial CPU offload. Default 'stronger' (today's ladder).
   */
  direction?: 'stronger' | 'smaller';
  /** Build 242: the measured recovery order frozen with an applied measured selection; replaces the approved order among candidates. */
  order?: readonly string[];
  /** Build 242: models in this chain that could not run for a memory reason. No candidate may be bigger than the smallest of them. */
  resourceFailedModels?: readonly string[];
  /**
   * Take the size of a model that Ollama does not list from its name ("strata-qwen4-35b-a3b" -> 35). Set when the model worked and did not get the
   * task done: without it a model on another engine counts as size 0, and every older one looks stronger. December 2026: from the main model
   * (35B) work went to a 26B and a 27B three times, 130, 974 and 1,310 s more, and none of them got it done. Not for a model that gave
   * no answer or cannot see: there another model is a way out.
   */
  sizeFromName?: boolean;
}): EscalationPlan {
  if (input.escalationsSoFar >= MAX_ESCALATIONS) {
    return { kind: 'exhausted', reason: `${input.escalationsSoFar} stronger model${input.escalationsSoFar === 1 ? '' : 's'} already tried (the limit is ${MAX_ESCALATIONS})` };
  }
  const approved = input.approved ?? APPROVED_LOCAL_MODELS;
  const smaller = input.direction === 'smaller';
  const used = new Set(input.usedModels);
  const sizeOf = (name: string) => input.installed.find((m) => m.name === name)?.paramsB ?? (input.sizeFromName ? sizeInName(name) : undefined);
  const floor = Math.max(0, ...input.usedModels.map((m) => sizeOf(m) ?? 0));
  const ceiling = Math.min(Number.POSITIVE_INFINITY, ...input.usedModels.map((m) => sizeOf(m) ?? Number.POSITIVE_INFINITY));
  // A model that could not run here for a memory reason caps every later pick at its size.
  const memoryCap = Math.min(Number.POSITIVE_INFINITY, ...(input.resourceFailedModels ?? []).map((m) => sizeOf(m) ?? Number.POSITIVE_INFINITY));
  const candidates = input.installed.filter((m) =>
    !used.has(m.name)
    && isApprovedLocalModel(m.name, approved)
    && !providerDeclaresNoChat(m.capabilities)
    && m.capabilities.includes('completion')
    && (!input.needsTools || m.capabilities.includes('tools'))
    && (!input.needsVision || m.capabilities.includes('vision'))
    && m.paramsB !== undefined && (smaller ? m.paramsB < ceiling : m.paramsB >= floor)
    && m.paramsB <= memoryCap);
  const rank = (name: string) => {
    const i = input.order?.indexOf(name) ?? -1;
    return i >= 0 ? i : (input.order?.length ?? 0) + approvedRank(name, approved);
  };
  const need = (m: InstalledModel) => memoryNeed(m, input.resident?.get(m.name));
  const fitsGpu = (m: InstalledModel) => {
    const n = need(m);
    if (n.onCpu) return false;
    return input.gpuBudgetBytes === undefined || n.bytes === undefined || n.bytes <= input.gpuBudgetBytes;
  };
  // A model that does not fully fit still runs: Ollama keeps part of it on the CPU. Measured 2026-11-29 on this PC: Qwen3.8 27B
  // (about 24 GiB at 32K) ran at 6-32 s per answer with roughly a quarter of it on the CPU. It is the last resort, used only
  // when no approved model fits entirely, and only up to PARTIAL_OFFLOAD_FACTOR times the GPU budget (the rest must fit in RAM).
  // A model already loaded partly on the CPU is a measured partial offload (it is running as it is), never "does not fit".
  const fitting = candidates.filter(fitsGpu);
  const offloadable = candidates.filter((m) => {
    if (fitsGpu(m)) return false;
    const n = need(m);
    if (n.measured && n.onCpu) return true;
    return input.gpuBudgetBytes !== undefined && n.bytes !== undefined && n.bytes <= input.gpuBudgetBytes * PARTIAL_OFFLOAD_FACTOR;
  });
  // After a resource failure only a model that fits entirely helps; partial offload is what just failed.
  const usingOffload = !smaller && fitting.length === 0 && offloadable.length > 0;
  const ordered = (usingOffload ? offloadable : fitting).sort((a, b) => rank(a.name) - rank(b.name));
  const next = ordered[0];
  if (!next && smaller) {
    return { kind: 'exhausted', reason: 'no smaller approved model that fits this PC\'s graphics memory right now is installed' };
  }
  if (!next && Number.isFinite(memoryCap)) {
    return { kind: 'exhausted', reason: 'a stronger model would be bigger than one that already could not run in this PC\'s graphics memory' };
  }
  if (!next) {
    // State the real cause (P1, 2026-12-01). Graphics memory is blamed only when a model that could do this task exists
    // and is too big; a larger model that cannot use tools or see does not count. When the model that failed was already
    // the strongest approved one that can do this task, say exactly that: nothing on this PC would do better.
    const tooBig = input.gpuBudgetBytes !== undefined && candidates.some((m) => !need(m).measured && m.estimatedBytes !== undefined && m.estimatedBytes > input.gpuBudgetBytes!);
    if (tooBig) return { kind: 'exhausted', reason: 'the other approved models on this PC that can do this task do not fit in its graphics memory' };
    const strongestTried = input.usedModels.filter((m) => (isApprovedLocalModel(m, approved) || input.sizeFromName) && sizeOf(m) === floor)[0];
    if (floor > 0 && strongestTried) return { kind: 'exhausted', reason: `${strongestTried} was already the strongest approved model on this PC that can do this task` };
    return { kind: 'exhausted', reason: 'no other approved model that can take this over is installed on this PC' };
  }
  return { kind: 'escalate', model: next.name, reason: smaller
    ? `${next.name} (${next.paramsB}B) is a smaller approved model that fits this PC's graphics memory; the model that tried could not run here`
    : usingOffload
      ? `${next.name} (${next.paramsB}B) is the next approved model that has not tried this yet; it does not fit entirely in graphics memory, so part of it runs on the CPU (slower)`
      : `${next.name} (${next.paramsB}B) is the next approved model that fits this PC's graphics memory and has not tried this yet` };
}

/**
 * How long the last list Ollama gave stays usable when it does not answer (C4, Build 236). Checked when read; no timer.
 * The list is the raw inventory only: approval, used-model and capability filters run on every escalation, so a cached
 * list can never bring back a model that is excluded.
 */
export const INVENTORY_MAX_STALE_MS = 10 * 60_000;
let lastGoodInventory: { baseUrl: string; at: number; models: InstalledModel[] } | null = null;

/** Forget every cached model fact: after a pull or a delete (model availability changed), and for tests. */
export function invalidateLocalModelInventory(): void {
  lastGoodInventory = null;
  clearModelInfoCache();
  clearOllamaCapabilitiesCache();
}

/**
 * What Ollama has installed right now, with parameter counts and capabilities. When Ollama does not answer, the last
 * list it gave within INVENTORY_MAX_STALE_MS; undefined when there is none.
 */
export async function localInstalledModels(baseUrl = defaultOllamaUrl(), now = Date.now()): Promise<InstalledModel[] | undefined> {
  const stale = (): InstalledModel[] | undefined =>
    lastGoodInventory && lastGoodInventory.baseUrl === baseUrl && now - lastGoodInventory.at <= INVENTORY_MAX_STALE_MS ? lastGoodInventory.models : undefined;
  try {
    const tags = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
    if (!tags.ok) return stale();
    const body = await tags.json() as { models?: Array<{ name: string; size?: number; details?: { parameter_size?: string } }> };
    const models = body.models ?? [];
    const list = await Promise.all(models.map(async (m) => {
      const shown = await showModel(baseUrl, m.name);
      return {
        name: m.name,
        paramsB: parseParamsB(m.details?.parameter_size),
        // Unknown capabilities: the model is simply not a candidate.
        capabilities: shown?.capabilities ?? [],
        estimatedBytes: estimateModelBytes(m.size, shown?.modelInfo, ESCALATION_NUM_CTX),
        memory: modelMemoryProfile(m.size, shown?.modelInfo),
      };
    }));
    lastGoodInventory = { baseUrl, at: now, models: list };
    return list;
  } catch {
    return stale();
  }
}

/** A model on a local engine other than Ollama, as that engine lists it right now. `ready`: loaded, nothing to wait for. */
export interface OtherEngineModel { ref: string; ready: boolean; tools?: boolean }

/**
 * Models on the configured local engines other than Ollama: the loaded ones (any), and the listed ones the engine itself
 * says chat with tools. An engine that is down or slow offers nothing. Reads only; loads and unloads nothing.
 */
export async function localOtherEngineModels(
  coordinator: { engineIds(): string[]; engine(id: string): EngineAdapter | undefined } | undefined,
  deadlineMs = 800,
): Promise<OtherEngineModel[]> {
  if (!coordinator) return [];
  const perEngine = await Promise.all(coordinator.engineIds().filter((id) => id !== OLLAMA).map(async (id): Promise<OtherEngineModel[]> => {
    const adapter = coordinator.engine(id);
    if (!adapter) return [];
    const [info, loaded] = await Promise.all([
      withDeadline(adapter.listModelInfoOrNull ? adapter.listModelInfoOrNull() : Promise.resolve(null), deadlineMs),
      withDeadline(adapter.resident(), deadlineMs),
    ]);
    const kindOf = new Map((info ?? []).map((m) => [m.id, m]));
    const ready = (loaded ?? []).filter((r) => { const k = kindOf.get(r.model)?.kind; return k !== 'embedding' && k !== 'config_only'; })
      .map((r) => ({ ref: localModelRef(id, r.model), ready: true, tools: kindOf.get(r.model)?.tools }));
    const readyIds = new Set((loaded ?? []).map((r) => r.model));
    const listed = (info ?? []).filter((m) => m.kind === 'chat' && m.tools === true && !readyIds.has(m.id))
      .map((m) => ({ ref: localModelRef(id, m.id), ready: false, tools: true }));
    return [...ready, ...listed];
  }));
  return perEngine.flat();
}

/** The model on another local engine that takes over after the engine(s) in `stuck` timed out loading; loaded ones first. */
function pickOtherEngineModel(models: readonly OtherEngineModel[], input: { used: readonly string[]; stuck: ReadonlySet<string>; needsTools: boolean; needsVision: boolean }): OtherEngineModel | undefined {
  return models
    .filter((m) => !input.used.includes(m.ref) && !input.stuck.has(parseLocalModelRef(m.ref).engine))
    .filter((m) => !(input.needsTools && m.tools === false))
    .filter((m) => !input.needsVision || capabilityOf(m.ref)?.vision === true)
    .sort((a, b) => Number(b.ready) - Number(a.ready))[0];
}

/** What the engine records when the model itself failed, after its one repair. */
const MODEL_FAILED: Readonly<Record<string, Pick<UnfinishedTurn, 'reason' | 'detail'>>> = {
  no_reply: { reason: 'no_reply', detail: 'the model produced no reply' },
  reply_cut_off: { reason: 'no_reply', detail: 'the model stopped before finishing its reply; the step it announced was not carried out' },
  // Build 331: the model wrote its tool call as text; the step never ran (same wording as taskOutcomes).
  tool_call_as_text: { reason: 'nothing_built', detail: 'the model wrote its tool call as text instead of issuing it; the step was not run' },
  step_failed_twice: { reason: 'nothing_built', detail: 'the same step failed twice, and the reason was not its form, a permission or this PC' },
};

export interface UnfinishedTurn { reason: 'nothing_built' | 'no_reply' | 'model_failure'; detail: string; toolsRun: string[] }

function chainOf(db: CoreDatabase, attempt: AttemptRecord): AttemptRecord[] {
  const chain: AttemptRecord[] = [attempt];
  let cursor = attempt;
  while (cursor.predecessorAttemptId && chain.length < 16) {
    cursor = getAttempt(db, cursor.predecessorAttemptId);
    chain.push(cursor);
  }
  return chain;
}

function toolsRunBy(db: CoreDatabase, attemptId: string): string[] {
  return db.all<{ toolName: string }>("SELECT toolName FROM tool_invocations WHERE attemptId = ? AND status IN ('succeeded','completed')", [attemptId])
    .map((r) => r.toolName).filter((t) => !/^(?:update_task_outcome|update_plan|request_tools)$/.test(t));
}

/** Outcome words Build 241 puts into a failed load's reason ("… (oom)"), same vocabulary as turnFailureFacts. */
const RESOURCE_FAILURE_WORD = /\((?:oom|partial_offload|refused_no_lease|lease_wait)\)/;

/** Why this attempt did not finish its task, from Core's records; null when it did (or was stopped by the user). */
export function unfinishedTurnOf(db: CoreDatabase, attemptId: string, isMutatingTool: (tool: string) => boolean, routingMode: RoutingMode = resolveRoutingMode()): UnfinishedTurn | null {
  const attempt = getAttempt(db, attemptId);
  if (attempt.cancelRequestedAt || attempt.status === 'cancelled') return null;
  if (attempt.status === 'completed') {
    const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'turn_unfinished' ORDER BY sequence DESC LIMIT 1", [attemptId]);
    if (!row) return null;
    let meta: { reason?: string; toolsRun?: string[] } = {};
    try { meta = JSON.parse(row.metadata) as typeof meta; } catch { /* reason stays generic */ }
    const toolsRun = toolsRunBy(db, attemptId);
    // Only a failure of the model itself. What a rule about words or a status line says ("nothing was built", "the reply says it was not
    // done", a file still missing) is told to the person and costs no second model: a perfect answer to "Name three board games" went
    // through two models for minutes because "game" was read as an order (live 2026-12-23).
    const failed = MODEL_FAILED[meta.reason ?? ''];
    return failed ? { ...failed, toolsRun } : null;
  }
  // Build 242: a load the GPU could not take (Build 241's outcome words in the reason) is also a failure escalation decides
  // on; the cause gate in maybeEscalate then steps down (Auto) or reports, never up. Only with measured routing 'on':
  // in shadow and off, which failures reach escalation stays exactly as before.
  if (attempt.status === 'failed' && attempt.failureReason && (classifyFailureFingerprint(attempt.failureReason) || (routingMode === 'on' && RESOURCE_FAILURE_WORD.test(attempt.failureReason)))) {
    // A side effect already applied is never repeated by another model.
    const applied = db.all<{ toolName: string; status: string }>('SELECT toolName, status FROM tool_invocations WHERE attemptId = ?', [attemptId])
      .some((r) => isMutatingTool(r.toolName) && r.status !== 'failed' && r.status !== 'cancelled');
    if (applied) return null;
    return { reason: 'model_failure', detail: attempt.failureReason.slice(0, 240), toolsRun: toolsRunBy(db, attemptId) };
  }
  return null;
}

/**
 * When a turn ended with nothing done because a PERMISSION stopped it, the reason in plain words; otherwise null.
 *
 * Everyday tasks, 2026-11-24: "create a file" in a read-only folder was refused by Core, counted as "nothing built",
 * handed to two stronger models that were refused the same way, and the final report said the stronger models "do not
 * fit in its graphics memory". The model was never the problem. A permission block is the person's decision (or the
 * mode they chose): no other model may be tried against it, and nothing about models or memory is its cause.
 */
export const READ_ONLY_FOLDER_BLOCK = 'this folder is read-only for Pandesh: you allowed it to read here, not to change anything';
export const PLAN_ONLY_BLOCK = 'this chat is in Plan Only mode, where nothing is created, changed or run';

export function permissionBlockOf(db: CoreDatabase, attemptId: string): string | null {
  const events = db.all<{ eventType: string; metadata: string }>(
    "SELECT eventType, metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType IN ('agent_scope_refused','file_write_refused','file_move_refused','app_open_refused','permission_mode_blocked','permission_block_reported','capability_card_not_approved') ORDER BY sequence DESC LIMIT 40", [attemptId]);
  for (const e of events) {
    let reason = '';
    try {
      const meta = JSON.parse(e.metadata) as { reason?: unknown; block?: unknown };
      // What the turn itself already told the person (piAgentEngine), word for word.
      if (e.eventType === 'permission_block_reported' && typeof meta.block === 'string' && meta.block) return meta.block;
      reason = String(meta.reason ?? '');
    } catch { /* unreadable: not a known permission reason */ }
    if (/read-only folder/i.test(reason)) return READ_ONLY_FOLDER_BLOCK;
    if (/plan only/i.test(reason)) return PLAN_ONLY_BLOCK;
    if (/declined/i.test(reason)) return 'you declined the approval';
    if (/timed_out|no answer/i.test(reason)) return 'the approval request was not answered';
    if (/outside every authorized folder|outside the authorized/i.test(reason)) return 'the place is outside the folders Pandesh may use';
    if (e.eventType === 'permission_mode_blocked') return 'the permission mode of this chat does not allow it';
    // The agent's own scope refused the tool (a specialist with no file access and no chosen folder): another model would be refused the same way.
    // "No folder was chosen" is true only when the agent has no folder at all; an agent without internet or without the tool
    // was told to pick a folder, which changes nothing. Any other refusal is shown as Core recorded it.
    if (e.eventType === 'agent_scope_refused') {
      return !reason.trim() || /has no filesystem access/i.test(reason)
        ? 'the specialist agent has no access to files or folders in this chat (no folder was chosen)'
        : `the specialist agent was not allowed to do this: ${reason.replace(/\s+/g, ' ').trim().slice(0, 240)}`;
    }
  }
  const approval = db.get<{ status: string }>("SELECT status FROM approvals WHERE attemptId = ? AND status IN ('rejected','expired') ORDER BY requestedAt DESC LIMIT 1", [attemptId]);
  if (approval) return approval.status === 'rejected' ? 'you declined the approval' : 'the approval request was not answered';
  return null;
}

/**
 * A deterministic environment failure ends the turn's tool work: the last failed tool says a program, service, engine or
 * dependency is missing or not running, and no tool succeeded after it. A stronger model meets the same PC (owner
 * directive 2026-12-19: "do not escalate when the problem is a missing dependency or unavailable application").
 */
export const ENVIRONMENT_FAILURE = /\b(?:is not installed|not installed on this PC|could not be found on this PC|is not available on this PC|is not running|not configured|no such program|ENOENT|ECONNREFUSED|refused (?:the )?connection|missing dependency|was not found in PATH|is open in (?:excel|word|powerpoint|another program)|is open on the screen|is write-protected|save and close it)\b/i;
export function environmentBlockOf(db: CoreDatabase, attemptId: string): string | null {
  const rows = db.all<{ status: string; evidence: string }>(
    "SELECT status, evidence FROM tool_invocations WHERE attemptId = ? AND status IN ('succeeded','completed','failed') ORDER BY startedAt DESC, rowid DESC LIMIT 20",
    [attemptId]);
  for (const r of rows) {
    if (r.status !== 'failed') return null; // something worked after the last failure: not an environment dead end
    let out = '';
    try { out = String((JSON.parse(r.evidence) as { output?: unknown }).output ?? ''); } catch { out = ''; }
    return ENVIRONMENT_FAILURE.test(out) ? `a program or service it needs is not available on this PC (${out.replace(/\s+/g, ' ').slice(0, 140)})` : null;
  }
  return null;
}

/** What the person can do about a permission block, in the product's own terms (the model once advised "switch to Auto" for a read-only folder). */
function permissionBlockFix(block: string): string {
  if (/no folder was chosen/.test(block)) return 'To allow it: choose a folder from the folder menu next to the message box and ask again; the agent then works inside it.';
  if (/read-only/.test(block)) return 'To allow it: open the folder menu next to the message box (it shows the folder as "read only"), choose "Allow writing", and ask again. Switching the permission mode does not change this.';
  if (/Plan Only/.test(block)) return 'To allow it: switch the permission menu next to the message box from "Plan only" to "Ask permission", and ask again.';
  if (/declined/.test(block)) return 'Ask again and approve the card if you want it done.';
  if (/not answered/.test(block)) return 'Ask again and answer the approval card.';
  if (/no internet access|may only reach/.test(block)) return 'That agent works without internet. Ask for the online part on its own; Pandesh or the Research agent can go online with your OK.';
  if (/is not in the scope of|is denied by/.test(block)) return 'That agent does not have this tool. Ask Pandesh to do it itself or to give it to an agent that has the tool.';
  if (/outside the folders/.test(block)) return 'To allow it: choose that folder from the folder menu next to the message box, and ask again.';
  return 'Change the permission from the menus next to the message box and ask again.';
}

/**
 * Takes a remedy that cannot work out of the model's own text. Live, 2026-11-24: in a read-only folder the model wrote
 * "you must change the permission mode to **Auto**" twice, in the same reply as Core's correct line; a reply must not
 * give two contradicting instructions. Only for a read-only folder block, and only sentences that tell the person to
 * change the permission MODE (Auto, Ask, Plan only): the mode has no effect on a read-only folder. Returns the cleaned
 * text and how many sentences were removed.
 */
export function withoutWrongRemedy(reply: string, block: string): { text: string; removed: number } {
  if (block !== READ_ONLY_FOLDER_BLOCK) return { text: reply, removed: 0 };
  const names = /\bauto(?:\s+mode|\s*\(governed\))?\b|\bpermission\s+(?:mode|menu|setting)s?\b|\bask\s+permission\b|\bplan\s+only\b/i;
  const tells = /\b(?:change|switch|set|select|choose|enable|turn|use|pick|move|toggle|adjust|update)\b/i;
  let removed = 0;
  const lines = reply.split('\n').map((line) => {
    const lead = /^\s*(?:[-*•]\s+|\d+[.)]\s+|>\s*)?/.exec(line)?.[0] ?? '';
    let afterWrong = false;
    const kept = line.slice(lead.length).split(/(?<=[.!?])\s+/).filter((sentence) => {
      const plain = sentence.replace(/[*_`]/g, '');
      // The wrong instruction itself, and the promise hanging on it ("Once that is done, I will be able to…").
      const wrong = (names.test(plain) && tells.test(plain)) || (afterWrong && /^\s*(?:once|after\s+that|then|when\s+(?:that|you))\b/i.test(plain));
      if (wrong) removed += 1;
      afterWrong = wrong;
      return !wrong;
    });
    return kept.length ? lead + kept.join(' ') : (line.trim() ? null : line);
  });
  if (!removed) return { text: reply, removed: 0 };
  // A heading left with nothing under it ("**To complete this request:**") goes too.
  const out: string[] = [];
  const kept = lines.filter((l): l is string => l !== null);
  for (let i = 0; i < kept.length; i++) {
    const isHeading = /:\**\s*$/.test(kept[i].trim()) && kept[i].trim().length < 80;
    const next = kept.slice(i + 1).find((l) => l.trim());
    if (isHeading && (next === undefined || /:\**\s*$/.test(next.trim()))) continue;
    out.push(kept[i]);
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed };
}

/**
 * The line Core adds to the reply of a turn a permission stopped: what stopped it, that no model or hardware limit did,
 * and the one thing that changes it. Written by Core, so the reason and the remedy never depend on the model's wording.
 */
export function permissionBlockNotice(block: string): string {
  return `**Stopped by a permission, not by the model or this PC:** ${block}. No stronger model was tried, because it would be stopped the same way. ${permissionBlockFix(block)}`;
}

/**
 * The line Core adds when one of its own fixed rules (CORE_RULE_REFUSALS) left the work undone: the real reason, and
 * that a stronger model was not tried because it would meet the same rule.
 */
export function coreRuleNotice(reason: string): string {
  return `**Stopped by a Pandesh rule, not by the model or this PC:** ${reason}. No stronger model was tried, because it would be stopped the same way. If you do want it done, ask again and say so plainly.`;
}

function counted(tools: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(', ');
}

/** The same reason for a person: no tool names, and nothing about how a model works. */
function forAPerson(detail: string): string {
  if (/^the same step failed twice/.test(detail)) return 'the same step failed twice';
  if (/wrote its tool call as text/.test(detail)) return 'it described a step instead of carrying it out';
  if (/produced no reply/.test(detail)) return 'no answer came';
  return detail;
}

/** The chat line that announces the switch. */
export function escalationNotice(failedModel: string, why: UnfinishedTurn, nextModel: string): string {
  return `**${shortModelName(failedModel)} did not finish this:** ${forAPerson(why.detail)}. Continuing with **${shortModelName(nextModel)}**, a stronger model on this PC. Nothing to do on your side.`;
}

/** Build 242: the chat line when a resource failure hands the request to a smaller model that fits (Auto only). */
export function stepDownNotice(failedModel: string, why: UnfinishedTurn, nextModel: string): string {
  return `**${shortModelName(failedModel)} could not run here:** ${why.detail}. Continuing with **${shortModelName(nextModel)}**, a smaller model that fits this PC's graphics memory. Nothing to do on your side.`;
}

/** The chat line when an engine that timed out loading hands the request to a model on another local engine. */
export function engineSwitchNotice(failedModel: string, why: UnfinishedTurn, nextModel: string, ready: boolean): string {
  return `**${shortModelName(failedModel)} could not load here:** ${why.detail}. Continuing with **${shortModelName(nextModel)}**${ready ? ', which is ready' : ''}. Nothing to do on your side.`;
}

/** Causes where the model never got to work: the person is told why no other model was tried. */
const RESOURCE_CAUSES: ReadonlySet<TurnFailureCause> = new Set<TurnFailureCause>(['oom', 'partial_offload', 'load_timeout', 'lease_refused', 'engine_down', 'model_not_found']);
/** Causes that say the model was too big for the GPU right now: they cap the size of any later model in the chain. */
const MEMORY_CAUSES: ReadonlySet<TurnFailureCause> = new Set<TurnFailureCause>(['oom', 'partial_offload', 'load_timeout', 'lease_refused']);

/** What the stronger model is told before it starts (from Core's records, never from the weaker model's reply). */
export function escalationGuidance(failedModel: string, why: UnfinishedTurn): string {
  const ran = why.toolsRun.length ? `It ran: ${counted(why.toolsRun)}.` : 'It ran no tool.';
  return `Pandesh escalated this request to you because ${failedModel} did not finish it: ${why.detail}. ${ran} Ignore any earlier reply in this chat that says the work is starting or under way — it is not. Do the work now with your tools in this turn (create the files, run them, check them), then say exactly what exists. If something truly cannot be done here, say what and why.`;
}

/** What a cloud model would receive if the user says yes — stated before anything is sent. */
export function cloudOfferText(offer: PreferredCloudModel): string {
  const label = cloudProviderLabel(offer.provider);
  return [
    `**Want me to hand this to the cloud model ${offer.model} (${label})?** It is free and runs on ${label}'s servers, not on this PC. If you say yes, it receives:`,
    '- this request, and which local models tried it;',
    '- public web search results, if it searches.',
    'It does not receive your files, folders, attachments, email, calendar, memory or the earlier messages of this chat, so it cannot do work that needs them.',
    'Nothing has been sent yet. Reply **yes** to hand it over, or **no** to keep everything on this PC.',
  ].join('\n');
}

/** The final report once no stronger model is left; with `offer`, it ends by asking before any cloud use. */
export function exhaustedReport(steps: ReadonlyArray<{ model: string; why: UnfinishedTurn }>, reason: string, offer?: PreferredCloudModel): string {
  const lines = steps.length === 1
    ? [`**This is not done.** I tried, but ${forAPerson(steps[0]!.why.detail)}. Nothing is running in the background.`]
    : ['**This is not done.** These models tried it:', '', ...steps.map((s) => `- **${shortModelName(s.model)}**: ${forAPerson(s.why.detail)}.`), '', 'Nothing is running in the background.'];
  // Why no other model took over is of use only when the person can do something about it.
  if (!/could not list its models|^no stronger|was already the strongest/i.test(reason)) lines.push('', `It stopped because ${reason}.`);
  if (offer) {
    lines.push('', cloudOfferText(offer));
  } else {
    lines.push('', 'You can say it in other words, ask for one part of it first, or pick another model. A cloud model is never used without your OK; to allow one, choose a free cloud model in Settings → Cloud.');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------
// The answer to the cloud offer: a short "yes" / "no" in the same chat, right after the offer.
// ---------------------------------------------------------------------------------------------------------------

const YES = /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go\s+ahead|do\s+it|please\s+do|hand\s+it\s+over|use\s+(?:the\s+)?cloud(?:\s+model)?|try\s+(?:the\s+)?cloud(?:\s+model)?)\b[\s\w,.!']*$/i;
const NO = /^\s*(?:no|nope|nah|don'?t|do\s+not|keep\s+it\s+local|stay\s+local|not\s+now|cancel)\b/i;

/** 'yes' / 'no' when a short message answers the offer; null for anything else (a new request stays a request). */
export function classifyOfferReply(text: string): 'yes' | 'no' | null {
  const t = String(text || '').trim();
  if (!t || t.length > 80) return null;
  if (NO.test(t)) return 'no';
  if (/\b(?:don'?t|do not|not)\b/i.test(t)) return null; // "yes but not now" is not a clear yes
  return YES.test(t) ? 'yes' : null;
}

export interface PendingCloudOffer { offerAttemptId: string; provider: string; model: string }

/**
 * The offer this chat is waiting on: the newest `cloud_offer` in the conversation, with no request after the offered
 * attempt's own request except the current one, and not yet answered.
 */
export function pendingCloudOffer(db: CoreDatabase, conversationId: string, currentRequestId: string): PendingCloudOffer | null {
  if (!conversationId) return null;
  const offer = db.get<{ entityId: string; metadata: string; requestId: string; createdAt: string }>(
    `SELECT e.entityId AS entityId, e.metadata AS metadata, a.requestId AS requestId, q.createdAt AS createdAt
       FROM runtime_events e JOIN attempts a ON a.id = e.entityId JOIN requests q ON q.id = a.requestId
      WHERE e.eventType = 'cloud_offer' AND q.conversationId = ? ORDER BY e.sequence DESC LIMIT 1`,
    [conversationId],
  );
  if (!offer) return null;
  const later = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM requests WHERE conversationId = ? AND createdAt > ? AND id NOT IN (?, ?)',
    [conversationId, offer.createdAt, offer.requestId, currentRequestId]);
  if (Number(later?.n ?? 0) > 0) return null;
  const answered = db.get("SELECT 1 FROM runtime_events WHERE eventType IN ('cloud_offer_accepted','cloud_offer_declined') AND metadata LIKE ? LIMIT 1", [`%"offerAttemptId":"${offer.entityId}"%`]);
  if (answered) return null;
  try {
    const meta = JSON.parse(offer.metadata) as { provider?: string; model?: string };
    return meta.provider && meta.model ? { offerAttemptId: offer.entityId, provider: meta.provider, model: meta.model } : null;
  } catch { return null; }
}

export function cloudOfferAcceptedReply(offer: PendingCloudOffer): string {
  return `Handing this to **${offer.model}** (${cloudProviderLabel(offer.provider)}) now. It works on the same request without your files, attachments, email, calendar, memory or the earlier messages of this chat, which stay on this PC; its answer will appear here.`;
}

export const CLOUD_OFFER_DECLINED_REPLY = 'OK — nothing was sent to a cloud model, and the request stays as it is. You can rephrase it, split it into smaller steps, or pick another model and ask again.';

/**
 * After the user said yes: the successor that runs the offered task on the cloud model (the user's approval is frozen in
 * its context as `cloudChatApproved`, source `approved_offer`). Undefined when it cannot start; then the reason is in
 * the chat. Never throws.
 */
export function startAcceptedCloudOffer(deps: Pick<EscalationDeps, 'db' | 'actor' | 'mutate' | 'isMutatingTool'>, acceptingAttemptId: string): AttemptRecord | undefined {
  const { db } = deps;
  try {
    const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'cloud_offer_accepted' LIMIT 1", [acceptingAttemptId]);
    if (!row) return undefined;
    const offer = JSON.parse(row.metadata) as PendingCloudOffer;
    const offered = getAttempt(db, offer.offerAttemptId);
    const why = unfinishedTurnOf(db, offered.id, deps.isMutatingTool) ?? { reason: 'nothing_built' as const, detail: 'it was not finished', toolsRun: [] };
    const chain = chainOf(db, offered);
    const tried = chain.map((a) => getAttemptContext(db, a.id).selectedModel).reverse();
    return deps.mutate(() => {
      const successor = rerouteAttempt(db, {
        predecessorAttemptId: offered.id,
        actor: deps.actor,
        provider: offer.provider,
        model: offer.model,
        cloudSpend: { mode: 'FREE_ONLY', modelFreeness: 'free' },
        cloudChatApproved: true,
        fingerprint: why.reason,
        reason: `Cloud model approved by the user after ${tried.join(', ')} did not finish`,
        rerouteIndex: chain.length,
        continuesUnfinishedTurn: true,
        // No failure text from the local attempt: it can carry local paths or error output (verification of #78, L6).
        guidance: `Pandesh handed this request to you after the local models ${tried.join(', ')} did not finish it. The user approved using you for it. Ignore any earlier reply in this chat that says the work is starting or under way — it is not. Do the work now with your tools in this turn, then say exactly what exists.`,
      });
      recordRuntimeEvent(db, { domain: 'attempt', entityId: successor.id, eventType: 'attempt_escalated', actor: deps.actor, metadata: { predecessorAttemptId: offered.id, failedModel: tried.at(-1), selectedModel: offer.model, provider: offer.provider, why: why.reason, reason: 'approved cloud offer' } });
      return successor;
    });
  } catch (err) {
    try {
      const conversationId = getRequest(db, getAttempt(db, acceptingAttemptId).requestId).conversationId;
      deps.mutate(() => {
        if (conversationId) appendMessage(db, conversationId, { role: 'assistant', content: `The cloud model could not be started: ${err instanceof Error ? err.message : String(err)}. Nothing was sent.`, actor: deps.actor });
      });
    } catch { /* nothing more to do */ }
    return undefined;
  }
}

export interface EscalationDeps {
  db: CoreDatabase;
  actor: string;
  installedModels: () => Promise<InstalledModel[] | undefined>;
  /** What Ollama has loaded right now (`/api/ps`), read fresh each time: a loaded model's measured footprint counts. */
  residentModels?: () => Promise<ReadonlyMap<string, ResidentModel> | undefined>;
  /** Models on the local engines other than Ollama, read when an engine timed out loading. Absent: none are offered. */
  otherEngineModels?: () => Promise<readonly OtherEngineModel[]>;
  isMutatingTool: (toolName: string) => boolean;
  /** Runs a mutation and broadcasts what it changed. */
  mutate: <T>(fn: () => T) => T;
  /** The free cloud model the user chose, when its key is delivered — offered (never used) once the local ladder ends. */
  cloudOffer?: () => PreferredCloudModel | undefined;
  /** Build 242: PANDESH_MEASURED_ROUTING; the cause gate acts only in 'on'. Defaults to the environment. */
  routingMode?: RoutingMode;
}

/**
 * After an attempt ended: the successor to run on a stronger model, or undefined (task finished, not escalatable, or
 * the ladder is exhausted — then the final report has been written to the chat). Never throws.
 */
function contextWasExhausted(db: CoreDatabase, attemptId: string): boolean {
  const calls = db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'model_call' ORDER BY sequence DESC LIMIT 3", [attemptId]);
  return calls.some((c) => { try { return (JSON.parse(c.metadata) as { contextExhausted?: unknown }).contextExhausted === true; } catch { return false; } });
}

export async function maybeEscalate(deps: EscalationDeps, attemptId: string): Promise<AttemptRecord | undefined> {
  if (practiceTurn(attemptId)?.onlyModel) return undefined; // the practice run measures this one model: what it could not do is the result
  const { db } = deps;
  try {
    const attempt = getAttempt(db, attemptId);
    if (attempt.kind !== 'baat_kar' && attempt.kind !== 'saath_kar') return undefined;
    // An Auto reroute already took over this attempt.
    if (db.get('SELECT 1 FROM attempts WHERE predecessorAttemptId = ? LIMIT 1', [attemptId])) return undefined;
    const routingMode = deps.routingMode ?? resolveRoutingMode();
    const why = unfinishedTurnOf(db, attemptId, deps.isMutatingTool, routingMode);
    if (!why) return undefined;
    const context = getAttemptContext(db, attemptId);
    const request = getRequest(db, attempt.requestId);
    // A permission stopped it: no other model is tried against the person's decision, and the report never blames
    // models or graphics memory for it.
    // Any unfinished reason, not only nothing_built (owner's chat 2026-12-18, Room #488/#490): a deterministic permission or
    // scope refusal is the blocker whatever the turn looked like, and another model would be refused the same way.
    const block = permissionBlockOf(db, attemptId);
    if (block) {
      // The turn's own reply already carries Core's line about it (piAgentEngine adds permissionBlockNotice).
      deps.mutate(() => {
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_permission', actor: deps.actor, metadata: { block, model: context.selectedModel } });
      });
      return undefined;
    }
    const envBlock = environmentBlockOf(db, attemptId);
    if (envBlock) {
      deps.mutate(() => {
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_environment', actor: deps.actor, metadata: { block: envBlock, model: context.selectedModel } });
      });
      return undefined;
    }
    // Core refused by a fixed rule on the request's words and nothing went on after it: a stronger model gets the same
    // request and the same refusal. Said once in the chat, unless the turn's own reply already carries the line.
    const ruleBlock = coreRuleRefusalOf(db, attemptId);
    if (ruleBlock) {
      if (db.get("SELECT 1 FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'escalation_skipped_core_rule' LIMIT 1", [attemptId])) return undefined;
      deps.mutate(() => {
        const said = db.get("SELECT 1 FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'permission_block_reported' AND json_extract(metadata, '$.coreRule') = 1 LIMIT 1", [attemptId]);
        if (request.conversationId && !said) appendMessage(db, request.conversationId, { role: 'assistant', content: coreRuleNotice(ruleBlock), actor: deps.actor });
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_core_rule', actor: deps.actor, metadata: { block: ruleBlock, model: context.selectedModel } });
      });
      return undefined;
    }
    // The prompt filled the window (Build 195 marks it on the model call): a stronger model is given the same window and
    // the same prompt, so it fails the same way. The turn's own reply already says the context was full.
    if (contextWasExhausted(db, attemptId)) {
      deps.mutate(() => {
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_context', actor: deps.actor, metadata: { model: context.selectedModel } });
      });
      return undefined;
    }
    // A mission step whose model the person picked: it ends with its own reason. No other model, local or on another engine, and no cloud offer.
    if (modelIsFixedByMission(db, attemptId)) {
      deps.mutate(() => recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_picked_model', actor: deps.actor, metadata: { model: context.selectedModel, why: why.reason } }));
      return undefined;
    }
    const chain = chainOf(db, attempt);
    const stepsOf = () => chain.slice().reverse().map((a) => ({ model: getAttemptContext(db, a.id).selectedModel, why: unfinishedTurnOf(db, a.id, deps.isMutatingTool, routingMode) }))
      .filter((s): s is { model: string; why: UnfinishedTurn } => Boolean(s.why));
    if (context.selectedProvider !== OLLAMA) {
      // The cloud model the user approved after the local ladder did not finish either: the top of the ladder. A cloud
      // model picked before the chat is exact and never falls back; its own reply already says what happened.
      if (context.modelSelection?.cloudChatSource === 'approved_offer') {
        deps.mutate(() => {
          if (request.conversationId) appendMessage(db, request.conversationId, { role: 'assistant', content: exhaustedReport(stepsOf(), 'the cloud model you approved did not finish it either — there is no stronger model to try'), actor: deps.actor });
          recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_exhausted', actor: deps.actor, metadata: { reason: 'approved cloud model did not finish', models: stepsOf().map((s) => s.model) } });
        });
      }
      return undefined;
    }
    // Build 242: escalate by the actual cause. Only a model-capability failure (wrong or no tool, empty or cut-off reply,
    // missing capability) goes to a stronger model. A resource failure steps down (Auto) or is reported (an explicit
    // pick is never swapped for a resource reason); a tool, policy or consent failure never tries another model.
    // This acts only when measured routing is 'on'. In shadow and off the ladder runs exactly as before, and the
    // decision the gate would have taken is only recorded (escalation_cause_observed).
    const cause = classifyTurnFailure(turnFailureFacts(db, attemptId, { isMutatingTool: deps.isMutatingTool }));
    const explicitSelection = Boolean(context.modelSelection?.userOverrode);
    // Nothing frees Pandesh's idle models before a retry on this build (that arrives with the inference coordinator),
    // and no retry ran, so neither is claimed.
    const recovery = { explicitSelection, canFreeMemory: false, retriedAfterFree: false };
    let direction: 'stronger' | 'smaller' = 'stronger';
    // An engine that timed out loading is not asked to load a second and third model; another local engine's model takes over
    // when there is one (loaded ones first), whatever the routing mode. Never a cloud model.
    const stuckEngines = enginesThatTimedOutLoading(db, chain.map((a) => a.id));
    const needsTools = attempt.kind === 'saath_kar';
    const needsVision = Boolean(context.modelSelection?.requiredCapabilities?.vision) || needsSight(request.currentMessage);
    const otherEngine = stuckEngines.size && deps.otherEngineModels
      ? pickOtherEngineModel(await deps.otherEngineModels().catch(() => []), { used: chain.map((a) => getAttemptContext(db, a.id).selectedModel), stuck: stuckEngines, needsTools, needsVision })
      : undefined;
    if (!otherEngine && !causeAllowsStrongerModel(cause)) {
      const action = recoveryFor(cause, recovery);
      if (routingMode !== 'on') {
        deps.mutate(() => recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_cause_observed', actor: deps.actor, metadata: { cause, wouldDo: action.kind, mode: routingMode, model: context.selectedModel } }));
      } else {
        deps.mutate(() => {
          recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_skipped_cause', actor: deps.actor, metadata: { cause, action: action.kind, model: context.selectedModel } });
          if (action.kind === 'report' && RESOURCE_CAUSES.has(cause) && request.conversationId) {
            appendMessage(db, request.conversationId, { role: 'assistant', content: `**Not handed to another model:** ${action.reason}.`, actor: deps.actor });
          }
        });
        if (action.kind === 'step_down') direction = 'smaller';
        else if (action.kind !== 'switch_model') return undefined;
      }
    }
    // Once a model in this chain could not run for a resource reason, never go above the smallest such model: a bigger
    // one would not fit either (lead review of #168: 26B oom -> 12B, then a capability failure must not pick the 27B).
    const resourceFailedModels = routingMode === 'on'
      ? chain.filter((a) => MEMORY_CAUSES.has(classifyTurnFailure(turnFailureFacts(db, a.id, { isMutatingTool: deps.isMutatingTool }))))
        .map((a) => getAttemptContext(db, a.id).selectedModel)
      : [];
    const usedModels = chain.map((a) => getAttemptContext(db, a.id).selectedModel);
    const escalationsSoFar = chain.filter((a) => db.get("SELECT 1 FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'attempt_escalated' LIMIT 1", [a.id])).length;
    // Ollama timed out loading in this chain: none of its models is tried again.
    const ollamaStuck = stuckEngines.has(OLLAMA);
    const installed = ollamaStuck ? undefined : await deps.installedModels();
    const resident = installed ? await deps.residentModels?.().catch(() => undefined) : undefined;
    const plan: EscalationPlan = otherEngine
      ? { kind: 'escalate', model: otherEngine.ref, reason: `${otherEngine.ref} is ${otherEngine.ready ? 'already loaded' : 'listed'} on another local engine; ${[...stuckEngines].join(', ')} did not finish loading a model` }
      : ollamaStuck
        ? { kind: 'exhausted', reason: 'the local model server (Ollama) did not finish loading a model in time, and no model on another local engine is ready to take over' }
        : installed
      ? planEscalation({
        usedModels, installed, escalationsSoFar, requestText: request.currentMessage,
        ...(resident ? { resident } : {}),
        needsTools,
        // The routing estimate misses "what's on my screen" (owner test, 2026-11-12): a text-only model cannot answer it.
        needsVision,
        sizeFromName: why.reason === 'nothing_built' && !needsVision,
        gpuBudgetBytes: gpuBudgetBytes((await detectGpuAsync())?.totalVramMb),
        direction,
        ...(resourceFailedModels.length ? { resourceFailedModels } : {}),
        // An applied measured selection froze its recovery order (best record for this task class first).
        ...(context.modelSelection?.measuredRouting?.applied ? { order: context.modelSelection.escalationCandidates.map((c) => c.model) } : {}),
      })
      : { kind: 'exhausted', reason: 'the local model server (Ollama) could not list its models' };

    if (plan.kind === 'exhausted') {
      const steps = stepsOf();
      // Asked, never used: the chosen free cloud model is offered only in a chat (an attempt with a conversation).
      const offer = request.conversationId ? deps.cloudOffer?.() : undefined;
      deps.mutate(() => {
        if (request.conversationId) appendMessage(db, request.conversationId, { role: 'assistant', content: exhaustedReport(steps, plan.reason, offer), actor: deps.actor });
        recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_exhausted', actor: deps.actor, metadata: { reason: plan.reason, models: steps.map((s) => s.model) } });
        if (offer) recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'cloud_offer', actor: deps.actor, metadata: { provider: offer.provider, model: offer.model } });
      });
      return undefined;
    }

    return deps.mutate(() => {
      if (request.conversationId) appendMessage(db, request.conversationId, { role: 'assistant', content: otherEngine ? engineSwitchNotice(context.selectedModel, why, plan.model, otherEngine.ready) : direction === 'smaller' ? stepDownNotice(context.selectedModel, why, plan.model) : escalationNotice(context.selectedModel, why, plan.model), actor: deps.actor });
      const successor = rerouteAttempt(db, {
        predecessorAttemptId: attemptId,
        actor: deps.actor,
        provider: OLLAMA,
        model: plan.model,
        fingerprint: why.reason,
        reason: `Escalation ${escalationsSoFar + 1}: ${context.selectedModel} — ${why.detail}; ${plan.reason}`,
        rerouteIndex: escalationsSoFar + 1,
        continuesUnfinishedTurn: true,
        guidance: escalationGuidance(context.selectedModel, why),
      });
      recordRuntimeEvent(db, {
        domain: 'attempt', entityId: successor.id, eventType: 'attempt_escalated', actor: deps.actor,
        metadata: { predecessorAttemptId: attemptId, failedModel: context.selectedModel, selectedModel: plan.model, why: why.reason, reason: plan.reason },
      });
      return successor;
    });
  } catch (err) {
    try {
      recordRuntimeEvent(db, { domain: 'attempt', entityId: attemptId, eventType: 'escalation_failed', actor: deps.actor, metadata: { error: err instanceof Error ? err.message : String(err) } });
    } catch { /* the original outcome is already durable */ }
    return undefined;
  }
}

/**
 * The next stronger approved LOCAL model for a mission step that failed (failure ladder, missionRecovery.ts), or null when
 * none is left or the model server cannot list its models. Same selection rules as a turn's escalation (approved list,
 * installed, fits the GPU, not weaker than one that already tried); never a cloud model.
 */
export async function nextStrongerLocalModel(
  deps: Pick<EscalationDeps, 'installedModels' | 'residentModels'>,
  input: { usedModels: readonly string[]; requestText: string; escalationsSoFar: number },
): Promise<string | null> {
  const installed = await deps.installedModels();
  if (!installed) return null;
  const resident = await deps.residentModels?.().catch(() => undefined);
  const plan = planEscalation({
    usedModels: input.usedModels, installed, escalationsSoFar: input.escalationsSoFar, requestText: input.requestText,
    ...(resident ? { resident } : {}),
    needsTools: true, needsVision: needsSight(input.requestText),
    gpuBudgetBytes: gpuBudgetBytes((await detectGpuAsync())?.totalVramMb),
  });
  return plan.kind === 'escalate' ? plan.model : null;
}

/**
 * The same step failed twice and never worked, for a reason the model could have avoided: not the form of the call (that has its own
 * repair), not a permission, not something this PC lacks. Only when nothing was done yet, so another model repeats nothing.
 */
/**
 * The calls that count for stepFailedTwice. A look-up that failed while others brought the answer is a missing extra, not a failed request, and another
 * model gets the same error from it. 26 December 2026: the right answer about a booking stood there after 35 s; only the file would not open. Two more
 * models were loaded, said the same again, and it ended with "This request is not done".
 * "When should I leave?" in the packaged app: map and calendar failed, so nothing was found at all, and the answer the model gave from what it
 * knows was thrown away for the same words. An answer that does not itself say "not done" stays, whichever look-ups failed on the way.
 */
export function callsThatDecide<T extends { tool: string; status: string }>(calls: readonly T[], isLookup: (tool: string) => boolean, answered: boolean): T[] {
  return answered ? calls.filter((c) => c.status === 'completed' || !isLookup(c.tool)) : [...calls];
}
export function stepFailedTwice(calls: ReadonlyArray<{ tool: string; status: string; text: string }>): boolean {
  if (calls.some((c) => c.status === 'completed' && isConsequentialTool(c.tool) && !/^(?:update_task_outcome|update_plan|request_tools)$/.test(c.tool))) return false;
  const count = new Map<string, number>();
  for (const c of calls) {
    if (c.status === 'completed') { count.delete(c.tool); continue; }
    if (c.tool === 'progress_guard' || REFUSED_PATTERN.test(c.text) || argumentsWereTheProblem(c.text) || /^Tool \S+ not found|\bnot found\b|\bno such\b|does not exist/i.test(c.text) || ENVIRONMENT_FAILURE.test(c.text)) continue;
    count.set(c.tool, (count.get(c.tool) ?? 0) + 1);
  }
  return [...count.values()].some((n) => n >= 2);
}
