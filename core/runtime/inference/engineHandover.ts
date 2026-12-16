/**
 * Build 252: one GPU, several engines. Before Pandesh loads a model on one engine, it unloads its OWN idle models on the
 * other engines, so a cross-engine pick does not load a 19 GB model beside a 16 GB one (production runs with GPU lease
 * mode off, so nothing else would make the room).
 *
 * Narrow on purpose:
 *  - only when no other Core attempt is running (a model another turn is using is never pulled away);
 *  - only models Pandesh itself selected or loaded in this process (ownRefs, from model awareness). Build 326 (U-07): a
 *    model is not Pandesh's because it is on the approved list or in the capability table. On 2026-12-14 the handover
 *    unloaded gemma4:12b, which OpenCode had loaded and was using, on every Pandesh turn, because gemma4:12b is an approved
 *    model. Anything Pandesh did not load (the owner's experiments, another app's model, ComfyUI) is never touched, even
 *    when its name is one Pandesh could use;
 *  - bounded: each engine call has a deadline, failures are reported and ignored (the load then proceeds as before).
 *
 * Build 304: the same on Ollama itself. Ollama was trusted to drop an idle model when another needs the memory, and it does
 * not always: on 2026-12-08, with the 27B resident and idle, every load of the 26B chat model waited the full 180 s and
 * failed, on production and on the scratch instance, until the 27B was unloaded by hand (the 26B then loaded in 17 s). So
 * when the model about to load on Ollama is not resident, Pandesh's other resident Ollama models are unloaded first.
 */
import type { EngineAdapter } from './engineAdapters';
import { localModelRef, parseLocalModelRef } from './engineRegistry';
import { isApprovedLocalModel } from '../../shared/approvedModels';
import { forgetResidentModel } from '../ollamaResidency';
import { forgetPandeshModel } from '../modelAwareness';

export const HANDOVER_DEADLINE_MS = 30_000;

export async function freePandeshModelsOnOtherEngines(input: {
  /** The engine about to load ('ollama' or another configured engine id). */
  targetEngine: string;
  engine: (id: string) => EngineAdapter | undefined;
  /** The model about to load. Given with targetEngine 'ollama', Pandesh's other resident Ollama models make room for it. */
  targetModel?: string;
  /** True when another Core attempt is running: then nothing is unloaded. */
  otherAttemptsRunning: boolean;
  /** Model references (`llama-swap#key`, or a bare Ollama id) Pandesh selected or loaded in this process: the only ones it may unload. */
  ownRefs?: readonly string[];
  deadlineMs?: number;
}): Promise<{ unloaded: string[]; failed: string[] }> {
  const out = { unloaded: [] as string[], failed: [] as string[] };
  if (input.otherAttemptsRunning) return out;
  const deadline = input.deadlineMs ?? HANDOVER_DEADLINE_MS;
  // Pandesh's own models per engine.
  const ownModels = new Map<string, Set<string>>();
  const addOwn = (ref: string) => {
    const { engine, model } = parseLocalModelRef(ref);
    if (!ownModels.has(engine)) ownModels.set(engine, new Set());
    ownModels.get(engine)!.add(model);
  };
  for (const ref of input.ownRefs ?? []) addOwn(ref);
  for (const [engineId, models] of ownModels) {
    const isOwn = (m: string) => models.has(m);
    const sameEngine = engineId === input.targetEngine;
    if (sameEngine && !(engineId === 'ollama' && input.targetModel)) continue;
    const adapter = input.engine(engineId);
    if (!adapter) continue;
    const resident = await withDeadline(adapter.resident(), deadline);
    // The model is already loaded: nothing has to make room for it.
    if (sameEngine && (resident ?? []).some((r) => r.model === input.targetModel)) continue;
    for (const r of resident ?? []) {
      if (!isOwn(r.model)) continue;
      const ref = localModelRef(engineId, r.model);
      const done = await withDeadline(adapter.unload(r.model), deadline);
      if (done?.outcome === 'ok') noteUnloadedByPandesh(engineId, r.model);
      (done?.outcome === 'ok' ? out.unloaded : out.failed).push(ref);
    }
  }
  return out;
}

/** An attempt row left in a live status with no claim and no update for this long is a leftover, not work in progress. */
export const STALE_ATTEMPT_MS = 30 * 60_000;
export interface LiveAttemptDb { get<T>(sql: string, params?: unknown[]): T | undefined }

/**
 * Build 311: is another Core attempt really running? The handover must not be blocked for ever by a row that was left in
 * 'created' or 'running' (an app stop, an eval run): scratch had one 'created' attempt from the day before, so no model
 * was ever handed over and an idle 27B stayed beside the 26B. A row counts only while its claim has not expired or it
 * was updated within STALE_ATTEMPT_MS.
 */
export function otherLiveAttemptExists(db: LiveAttemptDb, attemptId: string, now: number = Date.now()): boolean {
  const n = db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM attempts WHERE status IN ('created', 'running', 'waiting_for_approval') AND id <> ? AND ((claimExpiresAt IS NOT NULL AND claimExpiresAt > ?) OR updatedAt > ?)",
    [attemptId, new Date(now).toISOString(), new Date(now - STALE_ATTEMPT_MS).toISOString()],
  )?.n ?? 0;
  return n > 0;
}

/**
 * Build 311: after an escalated chain ends, the escalation model (the 27B) is unloaded so the primary can load for the next
 * turn and a simple chat does not stay on the slow warm model. Only Pandesh's approved models other than the primary, only
 * when no other live attempt exists. Bounded; a failure is reported to the caller and never thrown.
 */
export async function releaseEscalationModel(input: { model: string; primary: string; adapter: EngineAdapter | undefined; otherAttemptsRunning: boolean; ownRefs?: readonly string[]; deadlineMs?: number }): Promise<'unloaded' | 'skipped' | 'failed'> {
  // Build 326: the same ownership rule as the handover: only a model Pandesh loaded itself (ownRefs), never one it merely approves.
  if (input.otherAttemptsRunning || !input.adapter || input.model === input.primary || !isApprovedLocalModel(input.model) || !isPandeshOwn(input.model, input.ownRefs)) return 'skipped';
  const done = await withDeadline(input.adapter.unload(input.model), input.deadlineMs ?? HANDOVER_DEADLINE_MS);
  if (done?.outcome === 'ok') noteUnloadedByPandesh('ollama', input.model);
  return done?.outcome === 'ok' ? 'unloaded' : 'failed';
}

/** Build 326: is `ref` (a `llama-swap#key` reference, or a bare Ollama id) a model Pandesh itself loaded in this process? */
export function isPandeshOwn(ref: string, ownRefs: readonly string[] | undefined): boolean {
  return (ownRefs ?? []).includes(ref);
}

/**
 * Build 326: whether a turn parked on a permission card may unload its model. Only a model Pandesh loaded itself, and only
 * when no other live attempt exists (the same rule as the handover); anything else stays loaded.
 */
export function parkedReleaseDecision(input: { ref: string; ownRefs: readonly string[]; otherAttemptsRunning: boolean; hasCoordinator: boolean }): { release: true } | { release: false; reason: string } {
  if (!input.hasCoordinator) return { release: false, reason: 'no inference coordinator' };
  if (input.otherAttemptsRunning) return { release: false, reason: 'another turn is running' };
  if (!isPandeshOwn(input.ref, input.ownRefs)) return { release: false, reason: 'the model was not loaded by Pandesh' };
  return { release: true };
}

/**
 * Build 326: after Pandesh itself unloads a model, the Ollama residency note ("loaded for the next 4 minutes") and the
 * ownership record are dropped, so the next turn runs a real load (with its loading phase and timeout) and the model is
 * owned again only if Pandesh loads it again.
 */
export function noteUnloadedByPandesh(engineId: string, model: string): void {
  if (engineId === 'ollama') forgetResidentModel(model);
  forgetPandeshModel(localModelRef(engineId, model));
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work.catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
