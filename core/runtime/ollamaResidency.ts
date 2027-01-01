import { defaultOllamaUrl } from './inference/gatewayConfig';
/**
 * Model residency for KKD-managed Ollama requests.
 *
 * Ollama unloads an idle model after its keep-alive (server default 5 minutes) and every cold start costs a full
 * model load. KKD sends an explicit `keep_alive` instead of relying on the machine-wide OLLAMA_KEEP_ALIVE.
 * The OpenAI-compatible /v1 endpoint used by Pi/OpenCode cannot be relied on to carry it, so those engines call
 * `ensureModelResident` (native /api/generate, no prompt = load only) before a run.
 *
 * Never sends `keep_alive: 0`; Image Studio's deliberate unload lives in imageStudioCapability.ts.
 * Eviction is left to Ollama's scheduler: when another model needs the VRAM it unloads an idle resident one.
 */

export const DEFAULT_KKD_KEEP_ALIVE = '30m';
/**
 * The model the person picked stays over a break. After 30 quiet minutes it was gone, and the next question waited 11 to 25 s for it (1 January
 * 2027), while a model on the other engine never leaves. Another model that needs the card still takes its place at once.
 */
export const PICKED_MODEL_KEEP_ALIVE = '4h';
let pickedModel: string | null = null;
/** Told at the start of every turn: the model chosen in the menu, or null for Auto, another engine or a cloud model. */
export function notePickedModel(model: string | null): void { pickedModel = model; }
/** What a request for this model sends. Ollama counts from the last request, so a side request without it would cut the time short. */
export function keepAliveFor(model: string | undefined): string {
  const own = resolveKeepAlive(process.env[KEEP_ALIVE_ENV], '');
  return own || (model && model === pickedModel ? PICKED_MODEL_KEEP_ALIVE : DEFAULT_KKD_KEEP_ALIVE);
}
const KEEP_ALIVE_ENV = 'KARKEDIKHA_OLLAMA_KEEP_ALIVE';

/** Duration strings Ollama accepts ("30m", "2h", "90s") or a positive number of seconds; zero/negative are rejected (0 = unload now). */
export function resolveKeepAlive(raw: string | undefined = process.env[KEEP_ALIVE_ENV], otherwise: string = DEFAULT_KKD_KEEP_ALIVE): string {
  const value = (raw ?? '').trim();
  if (/^\d+(\.\d+)?(ms|s|m|h)$/.test(value) && parseFloat(value) > 0) return value;
  if (/^\d+$/.test(value) && Number(value) > 0) return `${value}s`;
  return otherwise;
}

function ollamaBase(baseUrl?: string): string {
  return (baseUrl ?? defaultOllamaUrl()).replace(/\/v1\/?$/, '').replace(/\/$/, '');
}

/**
 * Build 310: the per-turn residency call (an empty /api/generate, about 0.78 s measured) is skipped while this process has
 * a recent successful sign that the model is loaded: a residency call that answered, or a model call that completed. Ollama
 * keeps the model for the keep-alive (30 min) after every request, so the window is much shorter than that; anything unknown
 * (never seen, expired, another model asked for in between, a failed call) still makes the call.
 */
export const RESIDENCY_SKIP_WINDOW_MS = 4 * 60_000;
const residentUntil = new Map<string, number>();
const residentKey = (model: string, baseUrl?: string, numCtx?: number) => `${ollamaBase(baseUrl)}|${model}|${numCtx ?? ''}`;
export function noteResidentNow(model: string, options: { baseUrl?: string; numCtx?: number; now?: number } = {}): void {
  residentUntil.set(residentKey(model, options.baseUrl, options.numCtx), (options.now ?? Date.now()) + RESIDENCY_SKIP_WINDOW_MS);
}
export function isKnownResident(model: string, options: { baseUrl?: string; numCtx?: number; now?: number } = {}): boolean {
  const until = residentUntil.get(residentKey(model, options.baseUrl, options.numCtx));
  return until !== undefined && until > (options.now ?? Date.now());
}
export function forgetResidentNotes(): void { residentUntil.clear(); }
/** Build 311: a model Pandesh just unloaded is no longer known resident, whatever context it was noted with. */
export function forgetResidentModel(model: string): void { for (const key of [...residentUntil.keys()]) if (key.split('|')[1] === model) residentUntil.delete(key); }

/**
 * Build 326: the Core log line for a load through another engine (llama-swap), in the style of the Ollama residency line.
 * Only the engine id, the model reference, ok, the duration and the outcome word: no message content, URL or server text.
 */
export function engineLoadLogLine(input: { attemptId: string; engine: string; model: string; ok: boolean; durationMs: number; outcome: string; resident?: 'running'; at?: Date }): string {
  const name = (s: string) => s.replace(/[^\w.:#/-]/g, '_').slice(0, 80);
  const word = (s: string) => s.replace(/[^\w-]/g, '_').slice(0, 40); // the outcome is one enum word, never free text
  return `[karkedikha-core ${(input.at ?? new Date()).toISOString()}] attemptId=${input.attemptId} stage=model_residency engine=${word(input.engine)} model=${name(input.model)} ok=${input.ok} durationMs=${Math.round(input.durationMs)} outcome=${word(input.outcome)}${input.resident ? ` resident=${word(input.resident)}` : ''}`;
}

export interface ResidencyResult {
  ok: boolean;
  model: string;
  durationMs: number;
  error?: string;
  /** The load did not finish inside the time limit (Ollama busy or out of GPU memory) and the user did not stop it. */
  timedOut?: boolean;
}

/**
 * Loads `model` (if not already loaded) and pins it for the KKD keep-alive. Best-effort and bounded: a failure
 * never blocks the run, the engine's own request would simply pay the cold start.
 */
export async function ensureModelResident(model: string, options: { baseUrl?: string; signal?: AbortSignal; timeoutMs?: number; numCtx?: number } = {}): Promise<ResidencyResult> {
  const startedAt = Date.now();
  if (!model) return { ok: false, model, durationMs: 0, error: 'no model' };
  if (options.signal?.aborted) return { ok: false, model, durationMs: 0, error: 'aborted' };
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 180_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const res = await fetch(`${ollamaBase(options.baseUrl)}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Load at the window the engine will request; a different num_ctx would make Ollama reload on the first call.
      body: JSON.stringify({ model, keep_alive: keepAliveFor(model), ...(options.numCtx ? { options: { num_ctx: options.numCtx } } : {}) }),
      signal,
    });
    if (!res.ok) return { ok: false, model, durationMs: Date.now() - startedAt, error: `HTTP ${res.status}` };
    await res.arrayBuffer();
    noteResidentNow(model, { baseUrl: options.baseUrl, numCtx: options.numCtx });
    return { ok: true, model, durationMs: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, model, durationMs: Date.now() - startedAt, error: err instanceof Error ? err.message : String(err), timedOut: timeout.aborted && !options.signal?.aborted };
  }
}

/**
 * Context window (num_ctx) the model is currently loaded with, or undefined when it is not loaded / Ollama cannot say.
 * Ollama reloads the runner (~15-18 s for a 27B model, measured) whenever a request's num_ctx differs from the loaded
 * one, so a request that already fits should reuse the loaded value instead of picking its own bucket.
 */
export async function loadedContextLength(model: string, options: { baseUrl?: string; signal?: AbortSignal } = {}): Promise<number | undefined> {
  try {
    const timeout = AbortSignal.timeout(1_500);
    const res = await fetch(`${ollamaBase(options.baseUrl)}/api/ps`, { signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    if (!res.ok) return undefined;
    const body = await res.json() as { models?: Array<{ name?: string; model?: string; context_length?: number }> };
    const loaded = body.models?.find((m) => m.name === model || m.model === model);
    return typeof loaded?.context_length === 'number' && loaded.context_length > 0 ? loaded.context_length : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every model Ollama has loaded right now (`/api/ps`), by name, with its measured footprint: total size, the part in
 * graphics memory, and the context it was loaded with. Undefined when Ollama cannot say (then nothing counts as loaded).
 */
export async function residentModels(options: { baseUrl?: string; signal?: AbortSignal } = {}): Promise<Map<string, { sizeBytes: number; vramBytes: number; contextLength: number }> | undefined> {
  try {
    const timeout = AbortSignal.timeout(1_500);
    const res = await fetch(`${ollamaBase(options.baseUrl)}/api/ps`, { signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    if (!res.ok) return undefined;
    const body = await res.json() as { models?: Array<{ name?: string; model?: string; size?: number; size_vram?: number; context_length?: number }> };
    const out = new Map<string, { sizeBytes: number; vramBytes: number; contextLength: number }>();
    for (const m of body.models ?? []) {
      const name = m.name ?? m.model;
      if (!name || typeof m.size !== 'number' || m.size <= 0) continue;
      out.set(name, { sizeBytes: m.size, vramBytes: typeof m.size_vram === 'number' ? m.size_vram : 0, contextLength: typeof m.context_length === 'number' ? m.context_length : 0 });
    }
    return out;
  } catch {
    return undefined;
  }
}

/** Reuse the loaded window when it already covers the request; otherwise keep the request's own sizing (a genuine grow). */
export function adoptLoadedContext(requested: number | undefined, assumedDefault: number, loaded: number | undefined, maxContextTokens?: number): number | undefined {
  if (loaded == null) return requested;
  if (maxContextTokens != null && loaded > maxContextTokens) return requested;
  return loaded >= (requested ?? assumedDefault) ? loaded : requested;
}
