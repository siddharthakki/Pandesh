/**
 * Build 252: one GPU, several engines. Before Pandesh loads a model on one engine, it unloads its OWN idle models on the
 * other engines, so a cross-engine pick does not load a 19 GB model beside a 16 GB one (production runs with GPU lease
 * mode off, so nothing else would make the room).
 *
 * Narrow on purpose:
 *  - only when no other Core attempt is running (a model another turn is using is never pulled away);
 *  - only Pandesh's own models: the approved Ollama chain, and engine models in the capability table. Anything else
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
  deadlineMs?: number;
}): Promise<{ unloaded: string[]; failed: string[] }> {
  const out = { unloaded: [] as string[], failed: [] as string[] };
  if (input.otherAttemptsRunning) return out;
  const table = input.table ?? MODEL_CAPABILITIES;
  const deadline = input.deadlineMs ?? HANDOVER_DEADLINE_MS;
  // Pandesh's own models per engine.
  const own = new Map<string, (model: string) => boolean>();
  own.set('ollama', (m) => isApprovedLocalModel(m));
  for (const e of table) {
    if (!isNonOllamaLocalRef(e.model)) continue;
    const { engine } = parseLocalModelRef(e.model);
    const refs = new Set(table.filter((t) => isNonOllamaLocalRef(t.model) && parseLocalModelRef(t.model).engine === engine).map((t) => parseLocalModelRef(t.model).model));
    own.set(engine, (m) => refs.has(m));
  }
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
