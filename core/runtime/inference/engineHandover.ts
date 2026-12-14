/**
 * Build 252: one GPU, several engines. Before Pandesh loads a model on one engine, it unloads its OWN idle models on the
 * other engines, so a cross-engine pick does not load a 19 GB model beside a 16 GB one (production runs with GPU lease
 * mode off, so nothing else would make the room).
 *
 * Narrow on purpose:
 *  - only when no other Core attempt is running (a model another turn is using is never pulled away);
 *  - only Pandesh's own models: the approved Ollama chain, models Pandesh itself selected or loaded (ownRefs, from model
 *    awareness; DR-2: Qwen4 on llama-swap is in no table), and engine models in the capability table. Anything else
 *    resident (the owner's experiments, ComfyUI, another app) is never touched;
 *  - bounded: each engine call has a deadline, failures are reported and ignored (the load then proceeds as before).
 *
 * Build 304: the same on Ollama itself. Ollama was trusted to drop an idle model when another needs the memory, and it does
 * not always: on 2026-12-08, with the 27B resident and idle, every load of the 26B chat model waited the full 180 s and
 * failed, on production and on the scratch instance, until the 27B was unloaded by hand (the 26B then loaded in 17 s). So
 * when the model about to load on Ollama is not resident, Pandesh's other resident Ollama models are unloaded first.
 */
import type { EngineAdapter } from './engineAdapters';
import { isNonOllamaLocalRef, localModelRef, parseLocalModelRef } from './engineRegistry';
import { isApprovedLocalModel } from '../../shared/approvedModels';
import { MODEL_CAPABILITIES, type ModelCapabilityEntry } from '../../shared/modelCapabilities';

export const HANDOVER_DEADLINE_MS = 30_000;

export async function freePandeshModelsOnOtherEngines(input: {
  /** The engine about to load ('ollama' or another configured engine id). */
  targetEngine: string;
  engine: (id: string) => EngineAdapter | undefined;
  /** The model about to load. Given with targetEngine 'ollama', Pandesh's other resident Ollama models make room for it. */
  targetModel?: string;
  /** True when another Core attempt is running: then nothing is unloaded. */
  otherAttemptsRunning: boolean;
  table?: readonly ModelCapabilityEntry[];
  /** Model references (`llama-swap#key`, or a bare Ollama id) Pandesh selected or loaded in this process: also its own. */
  ownRefs?: readonly string[];
  deadlineMs?: number;
}): Promise<{ unloaded: string[]; failed: string[] }> {
  const out = { unloaded: [] as string[], failed: [] as string[] };
  if (input.otherAttemptsRunning) return out;
  const table = input.table ?? MODEL_CAPABILITIES;
  const deadline = input.deadlineMs ?? HANDOVER_DEADLINE_MS;
  // Pandesh's own models per engine.
  const ownModels = new Map<string, Set<string>>();
  const addOwn = (ref: string) => {
    const { engine, model } = parseLocalModelRef(ref);
    if (!ownModels.has(engine)) ownModels.set(engine, new Set());
    ownModels.get(engine)!.add(model);
  };
  for (const e of table) if (isNonOllamaLocalRef(e.model)) addOwn(e.model);
  for (const ref of input.ownRefs ?? []) addOwn(ref);
  const own = new Map<string, (model: string) => boolean>();
  for (const [engine, models] of ownModels) own.set(engine, (m) => models.has(m));
  const ownOllama = ownModels.get('ollama');
  own.set('ollama', (m) => isApprovedLocalModel(m) || Boolean(ownOllama?.has(m)));
  for (const [engineId, isOwn] of own) {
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
export async function releaseEscalationModel(input: { model: string; primary: string; adapter: EngineAdapter | undefined; otherAttemptsRunning: boolean; deadlineMs?: number }): Promise<'unloaded' | 'skipped' | 'failed'> {
  if (input.otherAttemptsRunning || !input.adapter || input.model === input.primary || !isApprovedLocalModel(input.model)) return 'skipped';
  const done = await withDeadline(input.adapter.unload(input.model), input.deadlineMs ?? HANDOVER_DEADLINE_MS);
  return done?.outcome === 'ok' ? 'unloaded' : 'failed';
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
