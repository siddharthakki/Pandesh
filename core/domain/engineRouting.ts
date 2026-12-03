/**
 * Build 252: Auto may pick a model on another local engine (`<engine>#<model>`, e.g. llama-swap#ninfer-qwen38-27b), not only
 * an approved Ollama model. Pure and deterministic, on top of the existing router (modelRouting.routeModel):
 *
 *  - Admission is measured, never assumed: an engine model is a candidate for a task class only with qualification evidence
 *    in the capability table (MODEL_CAPABILITIES, written from scripts/qualify-model-routing.mjs runs): at least
 *    ENGINE_MIN_SAMPLES samples and ENGINE_MIN_PASS_RATE verified passes. No evidence, no Auto: it stays a manual pick.
 *  - The resident model is preferred: a qualified engine model that is already loaded is used for any class it qualified
 *    for (a follow-up never forces a switch back).
 *  - A switch (load) is made only for long tasks (build, multi-step), where the measured speed gain pays for the load, and
 *    only to a candidate measured faster than the model Auto would otherwise use. Chat and quick questions stay put.
 */
import type { TaskClass } from '../shared/modelCapabilities';
import { capabilityOf, MODEL_CAPABILITIES, type ModelCapabilityEntry } from '../shared/modelCapabilities';

export const ENGINE_MIN_SAMPLES = 5;
export const ENGINE_MIN_PASS_RATE = 0.8;
/** Task classes long enough that loading a faster model pays for itself. */
export const ENGINE_SWITCH_CLASSES: readonly TaskClass[] = ['build', 'multi_step'];

export interface EngineRoutingInput {
  /** `<engine>#<model>` refs the engines list right now (reachable engines only). */
  available: readonly string[];
  /** Refs loaded right now. */
  resident: readonly string[];
}

export interface EngineRouteChoice {
  model: string;
  why: string;
  /** True when the choice needs a model load (it was not resident). */
  switches: boolean;
}

export function isEngineRef(model: string): boolean {
  const i = model.indexOf('#');
  return i > 0 && i < model.length - 1;
}

/** Measured evidence for this class meets the admission bar. */
export function engineQualifiedFor(entry: ModelCapabilityEntry | undefined, taskClass: TaskClass): boolean {
  const ev = entry?.classes[taskClass];
  return Boolean(ev && ev.sampleCount >= ENGINE_MIN_SAMPLES && ev.passCount / ev.sampleCount >= ENGINE_MIN_PASS_RATE);
}

const speedOf = (entry: ModelCapabilityEntry | undefined): number => entry?.latency?.tokPerS ?? 0;

export function chooseEngineRoute(input: {
  taskClass: TaskClass;
  needsVision: boolean;
  /** The model Auto picked without engines (static or measured). */
  baseline: string;
  engines: EngineRoutingInput;
  table?: readonly ModelCapabilityEntry[];
}): EngineRouteChoice | null {
  const table = input.table ?? MODEL_CAPABILITIES;
  const available = new Set(input.engines.available);
  const candidates = table
    .filter((e) => isEngineRef(e.model) && available.has(e.model))
    .filter((e) => !input.needsVision || e.vision)
    .filter((e) => engineQualifiedFor(e, input.taskClass));
  if (!candidates.length) return null;
  const resident = new Set(input.engines.resident);
  const loaded = candidates.find((e) => resident.has(e.model));
  if (loaded) {
    return { model: loaded.model, switches: false, why: `${loaded.model} is already loaded and qualified for ${input.taskClass} (${passText(loaded, input.taskClass)})` };
  }
  if (!ENGINE_SWITCH_CLASSES.includes(input.taskClass)) return null;
  const best = [...candidates].sort((a, b) => speedOf(b) - speedOf(a))[0];
  const baselineSpeed = speedOf(capabilityOf(input.baseline, table));
  if (!(speedOf(best) > baselineSpeed)) return null;
  return {
    model: best.model,
    switches: true,
    why: `${best.model} is qualified for ${input.taskClass} (${passText(best, input.taskClass)}) and measured faster (${speedOf(best)} vs ${baselineSpeed || 'unmeasured'} tok/s), worth loading for a long task`,
  };
}

function passText(entry: ModelCapabilityEntry, taskClass: TaskClass): string {
  const ev = entry.classes[taskClass]!;
  return `${ev.passCount}/${ev.sampleCount} verified`;
}
