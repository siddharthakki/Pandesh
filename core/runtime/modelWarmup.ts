/**
 * Build 262: warm the chat model once when Core starts.
 *
 * Seen 2026-12-04: a "Hi" from the phone right after a restart took 19.1 s, of which 18.1 s was loading Gemma back onto the
 * GPU; the answer itself took 0.7 s. Core now loads the model that answered the owner's last plain chat turn, once, at
 * startup, so the first message after a restart or deploy is answered at warm speed.
 *
 * Bounded and polite by design: one attempt per Core start, never while any turn is running, never when Ollama already
 * holds a model or the GPU state is unknown, never when the GPU lacks room for a full workload (another engine, the owner's
 * own apps or an experiment may be using it). Failure is logged and ignored; a turn would simply pay the load itself.
 */
import type { CoreDatabase } from '../db/connection';
import { ensureModelResident, residentModels, type ResidencyResult } from './ollamaResidency';
import { detectGpuAsync, VRAM_PER_GPU_WORKLOAD_MB, type GpuInfo } from './hardwareCapacity';
import { defaultOllamaUrl } from './inference/gatewayConfig';

export const WARMUP_LOOKBACK_DAYS = 7;
export const WARMUP_NUM_CTX = 32_768; // the chat engine's window (piAgentEngine PI_CONTEXT_WINDOW); another value would reload

/** The local (Ollama) model that answered the most recent plain chat turn (requestKind "answer") in the lookback, or null. */
export function lastChatModel(db: CoreDatabase, now = Date.now()): string | null {
  const since = new Date(now - WARMUP_LOOKBACK_DAYS * 86_400_000).toISOString();
  const row = db.get<{ model: string | null }>(
    `SELECT json_extract(mc.metadata, '$.model') AS model
       FROM runtime_events fv
       JOIN runtime_events mc ON mc.entityId = fv.entityId AND mc.eventType = 'model_call'
      WHERE fv.eventType = 'final_verification_recorded'
        AND json_extract(fv.metadata, '$.requestKind') = 'answer'
        AND COALESCE(json_extract(mc.metadata, '$.provider'), 'ollama') = 'ollama'
        AND fv.createdAt >= ?
      ORDER BY fv.createdAt DESC, mc.createdAt DESC
      LIMIT 1`, [since]);
  const model = typeof row?.model === 'string' ? row.model.trim() : '';
  return model || null;
}

export type WarmupDecision = { warm: true; model: string } | { warm: false; reason: string };

/**
 * Room for the 32K window's KV cache next to the weights. Live 2026-12-04 after the Build 262 deploy: the flat 20 GB rule
 * skipped the warm-up with 19.3 GB free, while Gemma (14.6 GB of weights) loads and answers in that room every day.
 */
export const WARMUP_KV_HEADROOM_MB = 3 * 1024;

/** VRAM the warm-up needs for this model: its weights plus the KV headroom, or the flat workload budget when the size is unknown. */
export function warmupNeedMb(modelSizeMb: number | null | undefined): number {
  return typeof modelSizeMb === 'number' && modelSizeMb > 0 ? Math.ceil(modelSizeMb + WARMUP_KV_HEADROOM_MB) : VRAM_PER_GPU_WORKLOAD_MB;
}

/** Pure decision: whether to warm, and which model. */
export function decideWarmup(input: { model: string | null; runningAttempts: number; resident: Map<string, unknown> | undefined; gpu: GpuInfo | null; modelSizeMb?: number | null }): WarmupDecision {
  if (!input.model) return { warm: false, reason: 'no recent chat model' };
  if (input.runningAttempts > 0) return { warm: false, reason: 'a turn is running' };
  if (!input.resident) return { warm: false, reason: 'Ollama did not answer' };
  if (input.resident.size > 0) return { warm: false, reason: `Ollama already holds ${[...input.resident.keys()].join(', ')}` };
  if (!input.gpu) return { warm: false, reason: 'GPU state unknown' };
  const need = warmupNeedMb(input.modelSizeMb);
  if (input.gpu.freeVramMb < need) return { warm: false, reason: `GPU has ${input.gpu.freeVramMb} MB free; ${input.model} needs about ${need} MB` };
  return { warm: true, model: input.model };
}

export interface WarmupDeps {
  resident?: () => Promise<Map<string, unknown> | undefined>;
  gpu?: () => Promise<GpuInfo | null>;
  load?: (model: string) => Promise<ResidencyResult>;
  /** The model's size in MB as Ollama lists it (/api/tags); null when unknown. */
  modelSizeMb?: (model: string) => Promise<number | null>;
}

/** The installed size of `model` from Ollama's list, in MB; null when Ollama does not answer or does not list it. */
export async function ollamaModelSizeMb(model: string, baseUrl = defaultOllamaUrl()): Promise<number | null> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '')}/api/tags`, { signal: AbortSignal.timeout(2_000) });
    if (!res.ok) return null;
    const body = await res.json() as { models?: Array<{ name?: string; model?: string; size?: number }> };
    const hit = (body.models ?? []).find((m) => (m.name ?? m.model) === model);
    return typeof hit?.size === 'number' && hit.size > 0 ? hit.size / (1024 * 1024) : null;
  } catch {
    return null;
  }
}

/** One warm-up attempt. Returns what happened, for the log. */
export async function warmChatModelOnce(db: CoreDatabase, deps: WarmupDeps = {}): Promise<{ decision: WarmupDecision; result?: ResidencyResult }> {
  const runningAttempts = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM attempts WHERE status IN ('created', 'running', 'waiting_for_approval')")?.n ?? 0;
  const model = lastChatModel(db);
  const decision = decideWarmup({
    model,
    modelSizeMb: model ? await (deps.modelSizeMb ?? ((m: string) => ollamaModelSizeMb(m)))(model).catch(() => null) : null,
    runningAttempts,
    resident: await (deps.resident ?? (() => residentModels()))().catch(() => undefined),
    gpu: await (deps.gpu ?? (() => detectGpuAsync()))().catch(() => null),
  });
  if (!decision.warm) return { decision };
  const result = await (deps.load ?? ((m: string) => ensureModelResident(m, { numCtx: WARMUP_NUM_CTX, timeoutMs: 120_000 })))(decision.model);
  return { decision, result };
}
