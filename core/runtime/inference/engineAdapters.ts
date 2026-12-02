/**
 * Engine control through the engines' own HTTP APIs (no subprocess per operation, no engine process start/stop).
 * Ollama runs from its tray app; llama-swap and its always-on backends belong to InferenceLab. Every operation
 * returns one machine-readable outcome from the enum shared with InferenceLab, so reroute/escalation act on the real
 * cause instead of guessing from free text.
 */

export type EngineOutcome =
  | 'ok' | 'oom' | 'partial_offload' | 'load_timeout' | 'unload_unverified' | 'engine_down' | 'model_not_found'
  | 'unsupported' | 'context_exceeded' | 'truncated' | 'refused_no_lease' | 'lease_wait';

export interface EngineOpResult {
  outcome: EngineOutcome;
  engine: string;
  model: string;
  latencyMs: number;
  detail?: string;
  /** Ollama: measured bytes in VRAM vs total after a load (`/api/ps`). */
  vramBytes?: number;
  sizeBytes?: number;
}

export interface EngineAdapter {
  readonly id: string;
  readonly baseUrl: string;
  listModels(): Promise<string[]>;
  /** Build 249: the models, or null when the engine did not answer (listModels says [] for both). */
  listModelsOrNull?(): Promise<string[] | null>;
  /** Resident models with what the engine reports (VRAM when it can say). */
  resident(): Promise<Array<{ model: string; vramBytes?: number; sizeBytes?: number; contextLength?: number }> | undefined>;
  load(model: string, opts: { numCtx?: number; keepAlive?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<EngineOpResult>;
  /** Asks the engine to drop the model. Verification of the freed memory is the coordinator's job (status read). */
  unload(model: string, opts?: { signal?: AbortSignal }): Promise<EngineOpResult>;
  /** One short generation, for qualification and health. */
  infer(model: string, prompt: string, opts?: { numCtx?: number; maxTokens?: number; signal?: AbortSignal; timeoutMs?: number }): Promise<EngineOpResult & { text?: string; outputTokens?: number; firstTokenMs?: number }>;
}

/** Engines are local by construction: a URL that is not loopback would be a path off this PC (no cloud inference). */
export function assertLoopbackUrl(url: string): void {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { throw new Error(`engine URL is not a valid loopback URL: ${url}`); }
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) throw new Error(`engine URL must be loopback (127.0.0.1, localhost or ::1), got ${host}`);
}

const OOM =/out of memory|cudaMalloc|CUDA error: out of memory|insufficient (?:v?ram|memory)|failed to allocate|unable to allocate/i;
const NOT_FOUND = /not found|no such model|unknown model|does not exist|pull it first/i;
const CTX = /context (?:length|window) exceeded|exceeds the context|too many tokens/i;
const UNSUPPORTED = /does not support|not supported|unsupported/i;

/** Maps an engine failure to the shared outcome enum. */
export function classifyEngineFailure(input: { status?: number; text?: string; errorCode?: string; timedOut?: boolean }): EngineOutcome {
  if (input.timedOut) return 'load_timeout';
  if (input.errorCode && /ECONNREFUSED|ECONNRESET|ENOTFOUND|UND_ERR_SOCKET|EHOSTUNREACH/.test(input.errorCode)) return 'engine_down';
  const text = input.text ?? '';
  if (OOM.test(text)) return 'oom';
  if (input.status === 404 || NOT_FOUND.test(text)) return 'model_not_found';
  if (CTX.test(text)) return 'context_exceeded';
  if (input.status === 400 && UNSUPPORTED.test(text)) return 'unsupported';
  if (input.status === 502 || input.status === 503) return 'engine_down';
  return 'engine_down';
}

function errorCodeOf(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}

async function bounded(url: string, init: RequestInit & { timeoutMs?: number }): Promise<{ res?: Response; text: string; timedOut: boolean; errorCode?: string; ms: number }> {
  const started = Date.now();
  const timeout = AbortSignal.timeout(init.timeoutMs ?? 10_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    const res = await fetch(url, { ...init, signal });
    const text = await res.text();
    return { res, text, timedOut: false, ms: Date.now() - started };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), timedOut: timeout.aborted && !init.signal?.aborted, errorCode: errorCodeOf(err), ms: Date.now() - started };
  }
}

export class OllamaAdapter implements EngineAdapter {
  readonly id = 'ollama';
  constructor(readonly baseUrl: string = (process.env.KARKEDIKHA_OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/v1\/?$/, '').replace(/\/$/, '')) {
    assertLoopbackUrl(baseUrl);
  }

  async listModels(): Promise<string[]> {
    const r = await bounded(`${this.baseUrl}/api/tags`, { timeoutMs: 3_000 });
    if (!r.res?.ok) return [];
    return ((JSON.parse(r.text) as { models?: Array<{ name: string }> }).models ?? []).map((m) => m.name);
  }

  async resident(): Promise<Array<{ model: string; vramBytes?: number; sizeBytes?: number; contextLength?: number }> | undefined> {
    const r = await bounded(`${this.baseUrl}/api/ps`, { timeoutMs: 1_500 });
    if (!r.res?.ok) return undefined;
    const body = JSON.parse(r.text) as { models?: Array<{ name?: string; model?: string; size?: number; size_vram?: number; context_length?: number }> };
    return (body.models ?? []).map((m) => ({ model: String(m.name ?? m.model), vramBytes: m.size_vram, sizeBytes: m.size, contextLength: m.context_length }));
  }

  async load(model: string, opts: { numCtx?: number; keepAlive?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<EngineOpResult> {
    const r = await bounded(`${this.baseUrl}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: opts.keepAlive ?? '30m', ...(opts.numCtx ? { options: { num_ctx: opts.numCtx } } : {}) }),
      signal: opts.signal, timeoutMs: opts.timeoutMs ?? 180_000,
    });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    // Measured, not assumed: a model that spilled to system RAM is a partial offload, not a clean load.
    const loaded = (await this.resident())?.find((m) => m.model === model);
    if (!loaded) return { outcome: 'engine_down', engine: this.id, model, latencyMs: r.ms, detail: 'load returned but the model is not resident' };
    const partial = typeof loaded.sizeBytes === 'number' && typeof loaded.vramBytes === 'number' && loaded.vramBytes < loaded.sizeBytes * 0.98;
    return { outcome: partial ? 'partial_offload' : 'ok', engine: this.id, model, latencyMs: r.ms, vramBytes: loaded.vramBytes, sizeBytes: loaded.sizeBytes };
  }

  async unload(model: string, opts: { signal?: AbortSignal } = {}): Promise<EngineOpResult> {
    const r = await bounded(`${this.baseUrl}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }), signal: opts.signal, timeoutMs: 30_000,
    });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    return { outcome: 'ok', engine: this.id, model, latencyMs: r.ms };
  }

  async infer(model: string, prompt: string, opts: { numCtx?: number; maxTokens?: number; signal?: AbortSignal; timeoutMs?: number } = {}) {
    const r = await bounded(`${this.baseUrl}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, think: false, keep_alive: '30m', options: { num_predict: opts.maxTokens ?? 32, ...(opts.numCtx ? { num_ctx: opts.numCtx } : {}) } }),
      signal: opts.signal, timeoutMs: opts.timeoutMs ?? 120_000,
    });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    const body = JSON.parse(r.text) as { response?: string; eval_count?: number; done_reason?: string; load_duration?: number; prompt_eval_duration?: number };
    return {
      outcome: body.done_reason === 'length' ? 'truncated' as const : 'ok' as const, engine: this.id, model, latencyMs: r.ms,
      text: body.response, outputTokens: body.eval_count,
      firstTokenMs: body.load_duration != null && body.prompt_eval_duration != null ? Math.round((body.load_duration + body.prompt_eval_duration) / 1e6) : undefined,
    };
  }
}

/**
 * Any OpenAI-compatible local server (Build 249): LocalAI, llama.cpp `llama-server`, vLLM-style servers. Models come
 * from `/v1/models`; the server loads a model on its first request. It reports no residency and has no unload API, so
 * those are honest "unknown" / "unsupported" outcomes instead of guesses.
 */
export class OpenAICompatibleAdapter implements EngineAdapter {
  constructor(readonly id: string, readonly baseUrl: string) {
    assertLoopbackUrl(baseUrl);
  }

  async listModels(): Promise<string[]> {
    return (await this.listModelsOrNull()) ?? [];
  }

  async listModelsOrNull(): Promise<string[] | null> {
    const r = await bounded(`${this.baseUrl}/v1/models`, { timeoutMs: 3_000 });
    if (!r.res?.ok) return null;
    try { return ((JSON.parse(r.text) as { data?: Array<{ id: string }> }).data ?? []).map((m) => m.id); } catch { return null; }
  }

  async resident(): Promise<Array<{ model: string }> | undefined> {
    return undefined;
  }

  async load(model: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<EngineOpResult> {
    // The server loads on the first request; a 1-token completion is the load.
    const r = await this.infer(model, 'ok', { maxTokens: 1, signal: opts.signal, timeoutMs: opts.timeoutMs ?? 600_000 });
    if (r.outcome !== 'ok' && r.outcome !== 'truncated') return r;
    return { outcome: 'ok', engine: this.id, model, latencyMs: r.latencyMs };
  }

  async unload(model: string): Promise<EngineOpResult> {
    return { outcome: 'unsupported', engine: this.id, model, latencyMs: 0, detail: 'this engine has no unload API' };
  }

  async infer(model: string, prompt: string, opts: { maxTokens?: number; signal?: AbortSignal; timeoutMs?: number } = {}) {
    const r = await bounded(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: opts.maxTokens ?? 32, stream: false }),
      signal: opts.signal, timeoutMs: opts.timeoutMs ?? 120_000,
    });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    let body: { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; usage?: { completion_tokens?: number } } = {};
    try { body = JSON.parse(r.text); } catch { return { outcome: 'engine_down' as const, engine: this.id, model, latencyMs: r.ms, detail: 'the engine did not answer with JSON' }; }
    const choice = body.choices?.[0];
    return { outcome: choice?.finish_reason === 'length' && opts.maxTokens !== 1 ? 'truncated' as const : 'ok' as const, engine: this.id, model, latencyMs: r.ms, text: choice?.message?.content, outputTokens: body.usage?.completion_tokens };
  }
}

/**
 * llama-swap (InferenceLab, :18090): an OpenAI-compatible proxy that starts the backend for a model key on first use,
 * plus its own residency (`/running`) and unload endpoints.
 * Unload path is configurable until InferenceLab confirms the v270 endpoint (`/api/models/unload/<key>`, else `/unload`).
 */
export class LlamaSwapAdapter extends OpenAICompatibleAdapter {
  constructor(baseUrl: string = 'http://127.0.0.1:18090', private readonly unloadPath: (key: string) => string = (key) => `/api/models/unload/${encodeURIComponent(key)}`, id = 'llama-swap') {
    super(id, baseUrl);
  }

  override async resident(): Promise<Array<{ model: string }> | undefined> {
    const r = await bounded(`${this.baseUrl}/running`, { timeoutMs: 1_500 });
    if (!r.res?.ok) return undefined;
    try { return ((JSON.parse(r.text) as { running?: Array<{ model: string; state: string }> }).running ?? []).filter((m) => m.state === 'ready').map((m) => ({ model: m.model })); } catch { return undefined; }
  }

  override async load(model: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<EngineOpResult> {
    const r = await super.load(model, opts);
    if (r.outcome !== 'ok') return r;
    const ready = (await this.resident())?.some((m) => m.model === model);
    return { outcome: ready ? 'ok' : 'engine_down', engine: this.id, model, latencyMs: r.latencyMs, detail: ready ? undefined : 'not in /running after load' };
  }

  override async unload(model: string, opts: { signal?: AbortSignal } = {}): Promise<EngineOpResult> {
    const r = await bounded(`${this.baseUrl}${this.unloadPath(model)}`, { method: 'POST', signal: opts.signal, timeoutMs: 30_000 });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    const still = (await this.resident())?.some((m) => m.model === model);
    return { outcome: still ? 'unload_unverified' : 'ok', engine: this.id, model, latencyMs: r.ms };
  }
}
