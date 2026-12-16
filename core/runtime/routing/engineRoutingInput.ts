/**
 * Build 252: what the other local engines offer right now, for Auto's cross-engine choice (domain/engineRouting.ts).
 *
 * Only engines that have a model in the capability table are asked, so with no engine evidence (the table as shipped
 * until a qualification run lands) an Auto turn makes no extra call at all. Each engine is asked in parallel under one
 * short deadline; an engine that is down, slow or errors simply offers nothing.
 */
import type { EngineAdapter } from '../inference/engineAdapters';
import { isNonOllamaLocalRef, localModelRef, parseLocalModelRef } from '../inference/engineRegistry';
import { isEngineRef, type EngineRoutingInput } from '../../domain/engineRouting';
import { MODEL_CAPABILITIES, type ModelCapabilityEntry } from '../../shared/modelCapabilities';

export const ENGINE_ROUTING_DEADLINE_MS = 800;

export async function engineRoutingInputFor(input: {
  engine: (id: string) => EngineAdapter | undefined;
  table?: readonly ModelCapabilityEntry[];
  deadlineMs?: number;
}): Promise<EngineRoutingInput | undefined> {
  const table = input.table ?? MODEL_CAPABILITIES;
  const wanted = new Set<string>();
  for (const entry of table) {
    // A malformed ref parses as Ollama and is skipped: it is never routed to.
    if (isEngineRef(entry.model) && isNonOllamaLocalRef(entry.model)) wanted.add(parseLocalModelRef(entry.model).engine);
  }
  if (!wanted.size) return undefined;
  const deadline = input.deadlineMs ?? ENGINE_ROUTING_DEADLINE_MS;
  const perEngine = await Promise.all([...wanted].map(async (id) => {
    const adapter = input.engine(id);
    if (!adapter) return { available: [] as string[], resident: [] as string[] };
    const [listed, loaded] = await Promise.all([
      withDeadline(adapter.listModelsOrNull ? adapter.listModelsOrNull() : adapter.listModels(), deadline),
      withDeadline(adapter.resident(), deadline),
    ]);
    return {
      available: (listed ?? []).map((m) => localModelRef(id, m)),
      resident: (loaded ?? []).map((r) => localModelRef(id, r.model)),
    };
  }));
  return {
    available: perEngine.flatMap((e) => e.available),
    resident: perEngine.flatMap((e) => e.resident),
  };
}

export async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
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
