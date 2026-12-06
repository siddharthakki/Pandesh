/**
 * Measured capability table for the owner-approved local models (Build 242, measured routing).
 *
 * Every number here carries its provenance: where it was measured, when, under which conditions. Nothing is a guess
 * without being marked as one (`prior`). The table is data, not policy: `measuredRouting.ts` decides from it, and the
 * M50 evidence policy (`empiricalRouting.ts`) decides when a pass count is enough to move a ranking (≥5 samples over ≥2
 * scenarios). Below that a record is an anecdote and ranks as "neutral".
 *
 * Like `approvedModels.ts`, the table ships with a release: the owner approves it by approving the release. The
 * qualification harness (`scripts/qualify-model-routing.mjs`, scratch only) produces `capability-table.json`; a reviewed
 * copy of its numbers replaces the seed entries below, with the run id as provenance.
 *
 * A model missing from this table but on the approved list still routes (neutral evidence, unknown footprint);
 * a model on this table but not on the approved list is never routed to.
 */
import { AUTO_FALLBACK_MODEL, AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL } from './approvedModels';

export const TASK_CLASSES = ['chat', 'everyday_action', 'lookup', 'multi_step', 'build', 'reasoning'] as const;
export type TaskClass = (typeof TASK_CLASSES)[number];
export type TaskComplexity = 'simple' | 'standard' | 'complex';

export interface Provenance {
  /** e.g. 'inferencelab:pandesh_footprints', 'inferencelab:RUNBOOK P0(2)', 'production:core.db model_call', 'qualification:<runId>'. */
  source: string;
  /** ISO date of the measurement. */
  date: string;
  /** The conditions that make it transferable (or not) to Pandesh: engine version, KV type, think, num_ctx, tool count. */
  conditions: string;
}

/** Evidence for one task class: verified successes and tool-selection accuracy. Shape matches empiricalRouting's QualificationEvidence. */
export interface ClassEvidence {
  passCount: number;
  sampleCount: number;
  scenarioCount: number;
  /** First acting tool call matched the expected tool (or correctly none). */
  toolSelectionCorrect?: number;
  toolSelectionTotal?: number;
  medianDurationMs?: number;
  provenance: Provenance;
}

export interface FootprintMeasure { ctx: number; mib: number; provenance: Provenance }

/**
 * A declared prior for complex tasks, used only while no class evidence meets the M50 policy. It is replaced by
 * measurement, never the other way round. 'below' = measured weaker on complex work than the other approved models:
 * still usable (when it is the only one that fits), ranked last for complex tasks.
 */
export interface ComplexPrior { fit: 'comfortable' | 'adequate' | 'below'; provenance: Provenance }

export interface ModelCapabilityEntry {
  model: string;
  /** 'ollama', or (Build 252) another configured local engine; then `model` is the `<engine>#<model>` ref. */
  engine: string;
  paramsB: number;
  vision: boolean;
  tools: boolean;
  /** Largest context that fits this PC's GPU beside the measured external baseline (InferenceLab fits_64k). */
  maxContextTokens: number;
  footprints: FootprintMeasure[];
  latency?: { ttftMs: number; tokPerS: number; loadMs: number; provenance: Provenance };
  complexPrior: ComplexPrior;
  classes: Partial<Record<TaskClass, ClassEvidence>>;
  /** Evidence not split by task class (a mixed set). Used only when the class has none. */
  general?: ClassEvidence;
  /** Known problems, for the plan and the explorer; never read by the router. */
  notes: string[];
}

const FOOTPRINTS_1130: Provenance = {
  source: 'inferencelab:inventory/engine_model_inventory.json pandesh_footprints',
  date: '2026-11-30',
  conditions: 'Ollama 0.40.18, OLLAMA_KV_CACHE_TYPE=q8_0, think:false, num_predict=32, RTX 3090 24 GB, external baseline ~7.0 GB',
};
const RUNBOOK_TOOLS_1130: Provenance = {
  source: 'inferencelab:docs/RUNBOOK.md P0(2) tool calling',
  date: '2026-11-30',
  conditions: 'think:false, num_ctx 32768, 35-tool schema, single-shot (not the Pi loop)',
};
const ROUTING_VALIDATION_1130: Provenance = {
  source: 'PandeshPrivate/acceptance/routing-validation-2026-11-30.md (harder seeded set)',
  date: '2026-11-30',
  conditions: '24 synthetic tasks, mixed classes; its own conclusion: too easy to separate the models',
};
const EVAL_1128: Provenance = {
  source: 'approvedModels.ts comment (2026-11-28 evaluation; source file no longer on disk)',
  date: '2026-11-28',
  conditions: 'citation only, not re-checkable (11-30 audit section 4.4)',
};
const BENCH_1123: Provenance = {
  source: 'AISignalCheck quality bench',
  date: '2026-11-25',
  conditions: 'num_ctx 8192, code+reason tasks, rerun with higher output cap; not production conditions',
};

const BENCH_1206: Provenance = {
  source: 'acceptance/live-eval gemma-bench-m2 (isolated Core, scratch port 3992)',
  date: '2026-12-06',
  conditions: 'Ollama /api/ps size_vram at num_ctx 32768; 11 live-eval scenarios pinned to this model, Pandesh tool schema, think:false',
};

export const MODEL_CAPABILITY_TABLE_VERSION = 'caps-2026-12-06-b293';

export const MODEL_CAPABILITIES: readonly ModelCapabilityEntry[] = Object.freeze([
  {
    model: AUTO_PRIMARY_MODEL,
    engine: 'ollama',
    paramsB: 25.2,
    vision: true,
    tools: true,
    maxContextTokens: 32_768,
    footprints: [{ ctx: 32_768, mib: 14_298, provenance: BENCH_1206 }],
    latency: { ttftMs: 433, tokPerS: 76.49, loadMs: 15_720, provenance: FOOTPRINTS_1130 },
    complexPrior: { fit: 'comfortable', provenance: EVAL_1128 },
    classes: {
      // memory_store, reminder_set, calendar_list, memory_store+recall: 4/4 correct. Below the M50 sample bound (5).
      everyday_action: { passCount: 4, sampleCount: 4, scenarioCount: 4, toolSelectionCorrect: 4, toolSelectionTotal: 4, provenance: RUNBOOK_TOOLS_1130 },
    },
    general: { passCount: 11, sampleCount: 11, scenarioCount: 11, provenance: BENCH_1206 },
    notes: [
      '64K context does not fit beside the ~7 GB external baseline (InferenceLab, fits_64k=false).',
      'Build 293: footprint and general measured on this unsloth UD-Q4_K_XL build; latency, complexPrior and everyday_action are from the official gemma4:26b-a4b-it-qat (same base model) and not yet re-measured.',
    ],
  },
  {
    model: AUTO_RETAINED_MODEL,
    engine: 'ollama',
    paramsB: 27.3,
    vision: true,
    tools: true,
    maxContextTokens: 32_768,
    footprints: [{ ctx: 32_768, mib: 16_184, provenance: FOOTPRINTS_1130 }],
    latency: { ttftMs: 778, tokPerS: 19.92, loadMs: 23_000, provenance: FOOTPRINTS_1130 },
    complexPrior: { fit: 'adequate', provenance: RUNBOOK_TOOLS_1130 },
    classes: {
      // memory_store correct; "remind me" -> calendar_list (wrong); "what's on my calendar" -> no tool. 1/3.
      everyday_action: { passCount: 1, sampleCount: 3, scenarioCount: 3, toolSelectionCorrect: 1, toolSelectionTotal: 3, provenance: RUNBOOK_TOOLS_1130 },
    },
    general: { passCount: 24, sampleCount: 24, scenarioCount: 24, provenance: ROUTING_VALIDATION_1130 },
    notes: [
      'Tool selection wrong on reminder/calendar probes (RUNBOOK 2026-11-30); "needs prompt/tool-description tuning".',
      'Production 7 days before b236: cold load p50 84 s (5 cold loads), call p90 80 s (baseline-2026-12-01.md).',
    ],
  },
  {
    model: AUTO_FALLBACK_MODEL,
    engine: 'ollama',
    paramsB: 11.9,
    vision: true,
    tools: true,
    maxContextTokens: 65_536,
    footprints: [
      { ctx: 32_768, mib: 8_581, provenance: FOOTPRINTS_1130 },
      { ctx: 65_536, mib: 9_474, provenance: FOOTPRINTS_1130 },
    ],
    latency: { ttftMs: 152, tokPerS: 70.21, loadMs: 10_220, provenance: FOOTPRINTS_1130 },
    // 35/60 vs the 26B's 50/60 on code+reason (AISignalCheck, 11-25): weaker on complex work, so it ranks last there.
    complexPrior: { fit: 'below', provenance: BENCH_1123 },
    classes: {},
    general: { passCount: 24, sampleCount: 24, scenarioCount: 24, provenance: ROUTING_VALIDATION_1130 },
    notes: ['AISignalCheck 35/60 vs Gemma 26B 50/60 (code+reason, num_ctx 8192): weaker on complex work, not measured under Pi.'],
  },
]);

export function capabilityOf(model: string, table: readonly ModelCapabilityEntry[] = MODEL_CAPABILITIES): ModelCapabilityEntry | undefined {
  return table.find((e) => e.model === model);
}

/** Measured footprint for (model, ctx): the smallest measured context that covers `ctx`; undefined when none does. */
export function footprintMiB(entry: ModelCapabilityEntry | undefined, ctx: number): number | undefined {
  return entry?.footprints.filter((f) => f.ctx >= ctx).sort((a, b) => a.ctx - b.ctx)[0]?.mib;
}

/** Typical model-call duration for a ~300-token answer when resident: ttft + generation. Undefined without a measurement. */
export function typicalCallMs(entry: ModelCapabilityEntry | undefined, outputTokens = 300): number | undefined {
  if (!entry?.latency || !(entry.latency.tokPerS > 0)) return undefined;
  return Math.round(entry.latency.ttftMs + (outputTokens / entry.latency.tokPerS) * 1000);
}
