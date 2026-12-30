import { defaultOllamaUrl } from './gatewayConfig';
/**
 * Engine control through the engines' own HTTP APIs (no subprocess per operation, no engine process start/stop).
 * Ollama runs from its tray app; llama-swap and its always-on backends belong to InferenceLab. Every operation
 * returns one machine-readable outcome from the enum shared with InferenceLab, so reroute/escalation act on the real
 * cause instead of guessing from free text.
 */

export type EngineOutcome =
  | 'ok' | 'oom' | 'partial_offload' | 'load_timeout' | 'unload_unverified' | 'engine_down' | 'model_not_found'
  | 'unsupported' | 'context_exceeded' | 'truncated' | 'refused_no_lease' | 'lease_wait'
  /** Build 326: the engine is up and answered with an error that is none of the above (e.g. HTTP 500). */
  | 'engine_error';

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
  /** Build 249 (review): the models with what the engine itself says they are, or null when it did not answer. */
  listModelInfoOrNull?(): Promise<EngineModelInfo[] | null>;
  /** Resident models with what the engine reports (VRAM when it can say). */
  resident(): Promise<Array<{ model: string; vramBytes?: number; sizeBytes?: number; contextLength?: number }> | undefined>;
  load(model: string, opts: { numCtx?: number; keepAlive?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<EngineOpResult>;
  /** Asks the engine to drop the model. Verification of the freed memory is the coordinator's job (status read). */
  unload(model: string, opts?: { signal?: AbortSignal }): Promise<EngineOpResult>;
  /** One short generation, for qualification and health. */
  /** `think: false` asks for the answer without reasoning first. Ollama is always asked that way; other engines only when the caller says so. */
  infer(model: string, prompt: string, opts?: { system?: string; numCtx?: number; maxTokens?: number; signal?: AbortSignal; timeoutMs?: number; think?: false }): Promise<EngineOpResult & { text?: string; outputTokens?: number; firstTokenMs?: number; thoughtOnly?: boolean }>;
}

/**
 * Build 249 (review): what a generic engine's model is, from the engine's own listing only.
 *  - chat: the engine says it chats (LocalAI `capabilities: ["chat", ...]`) or takes tools (`function_calling`, `tools`);
 *  - embedding: the engine says embeddings only, or the id is an embedding/reranker model's name;
 *  - unqualified: the engine says nothing (llama-swap keys without metadata). It may well chat; Pandesh has not
 *    confirmed it, and the menu says so instead of guessing either way.
 *  - config_only (Build 250): the engine's own capability route lists the model with `capabilities: null` (LocalAI's
 *    entries for models another backend serves: tqLLM, Flash-Next, Strata). The engine says it cannot run it, so the
 *    menu greys it out instead of offering a pick that fails.
 */
export type EngineModelKind = 'chat' | 'embedding' | 'unqualified' | 'config_only';

export interface EngineModelInfo {
  id: string;
  kind: EngineModelKind;
  /** True only when the engine says the model takes tools. */
  tools?: boolean;
  contextLength?: number;
}

const EMBEDDING_NAME = /(?:^|[-_/.:])(?:embed(?:ding|dings)?|bge|e5|gte|minilm|rerank(?:er)?|nomic-embed|mxbai-embed|granite-embedding)(?:$|[-_/.:\d])/i;

export function classifyOpenAIModel(entry: { id: string; capabilities?: unknown; supported_parameters?: unknown; context_length?: unknown; context_size?: unknown; capabilityRouteSaysNone?: boolean }): EngineModelInfo {
  const ctx = typeof entry.context_length === 'number' ? entry.context_length : typeof entry.context_size === 'number' ? entry.context_size : undefined;
  const params = Array.isArray(entry.supported_parameters) ? entry.supported_parameters.map(String) : [];
  const caps = entry.capabilities;
  const list = Array.isArray(caps) ? caps.map((c) => String(c).toLowerCase()) : [];
  const obj = caps && typeof caps === 'object' && !Array.isArray(caps) ? caps as Record<string, unknown> : {};
  const tools = obj.function_calling === true || params.includes('tools') || list.includes('tools') || list.includes('function_calling');
  const base = { id: entry.id, ...(ctx ? { contextLength: ctx } : {}) };
  if (list.includes('chat') || list.includes('completion') || tools) return { ...base, kind: 'chat', ...(tools ? { tools: true } : {}) };
  if (list.some((c) => c.startsWith('embed')) || obj.embeddings === true || obj.embedding === true || EMBEDDING_NAME.test(entry.id)) return { ...base, kind: 'embedding' };
  if (entry.capabilityRouteSaysNone) return { ...base, kind: 'config_only' };
  return { ...base, kind: 'unqualified' };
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
  // Build 326: the engine answered, with an error we do not recognise (HTTP 500 and the like): it is up, so not "down".
  if (typeof input.status === 'number' && input.status >= 400) return 'engine_error';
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
    // Build 249 (review): a local engine is never followed off its address; a redirect is a failed request.
    const res = await fetch(url, { ...init, signal, redirect: 'error' });
    const text = await res.text();
    return { res, text, timedOut: false, ms: Date.now() - started };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), timedOut: timeout.aborted && !init.signal?.aborted, errorCode: errorCodeOf(err), ms: Date.now() - started };
  }
}

export class OllamaAdapter implements EngineAdapter {
  readonly id = 'ollama';
  constructor(readonly baseUrl: string = (defaultOllamaUrl()).replace(/\/v1\/?$/, '').replace(/\/$/, '')) {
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

  async infer(model: string, prompt: string, opts: { system?: string; numCtx?: number; maxTokens?: number; signal?: AbortSignal; timeoutMs?: number } = {}) {
    const r = await bounded(`${this.baseUrl}/api/generate`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, ...(opts.system ? { system: opts.system } : {}), stream: false, think: false, keep_alive: '30m', options: { num_predict: opts.maxTokens ?? 32, ...(opts.numCtx ? { num_ctx: opts.numCtx } : {}) } }),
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
    return (await this.listModelInfoOrNull())?.map((m) => m.id) ?? null;
  }

  async listModelInfoOrNull(): Promise<EngineModelInfo[] | null> {
    const r = await bounded(`${this.baseUrl}/v1/models`, { timeoutMs: 3_000 });
    if (!r.res?.ok) return null;
    let entries: Array<Record<string, unknown> & { id: string }>;
    try { entries = ((JSON.parse(r.text) as { data?: Array<Record<string, unknown> & { id: string }> }).data ?? []).filter((m) => typeof m?.id === 'string'); } catch { return null; }
    // LocalAI says what each model can do on a separate read-only route; other engines answer 404 there.
    const caps = await bounded(`${this.baseUrl}/v1/models/capabilities`, { timeoutMs: 2_000 });
    if (caps.res?.ok) {
      try {
        const byId = new Map(((JSON.parse(caps.text) as { data?: Array<Record<string, unknown> & { id: string }> }).data ?? []).map((m) => [m.id, m]));
        // An explicit `capabilities: null` on the capability route is the engine saying it cannot run this entry.
        entries = entries.map((e) => {
          const c = byId.get(e.id);
          if (!c) return e;
          return { ...e, ...c, ...(c.capabilities === null ? { capabilityRouteSaysNone: true } : {}) };
        });
      } catch { /* the plain listing stands */ }
    }
    return entries.map((e) => classifyOpenAIModel(e));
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

  async infer(model: string, prompt: string, opts: { system?: string; maxTokens?: number; signal?: AbortSignal; timeoutMs?: number; think?: false } = {}) {
    const r = await bounded(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [...(opts.system ? [{ role: 'system', content: opts.system }] : []), { role: 'user', content: prompt }], max_tokens: opts.maxTokens ?? 32, stream: false, ...(opts.think === false ? { chat_template_kwargs: { enable_thinking: false } } : {}) }), // the llama.cpp / vLLM field; Strata knows it too
      signal: opts.signal, timeoutMs: opts.timeoutMs ?? 120_000,
    });
    if (!r.res?.ok) return { outcome: classifyEngineFailure({ status: r.res?.status, text: r.text, errorCode: r.errorCode, timedOut: r.timedOut }), engine: this.id, model, latencyMs: r.ms, detail: r.text.slice(0, 300) };
    type Msg = { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; reasoning_text?: string | null };
    let body: { choices?: Array<{ message?: Msg; finish_reason?: string }>; usage?: { completion_tokens?: number } } = {};
    try { body = JSON.parse(r.text); } catch { return { outcome: 'engine_down' as const, engine: this.id, model, latencyMs: r.ms, detail: 'the engine did not answer with JSON' }; }
    const choice = body.choices?.[0];
    const text = choice?.message?.content ?? undefined;
    const reasoningChars = String(choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? choice?.message?.reasoning_text ?? '').length;
    const truncated = choice?.finish_reason === 'length' && opts.maxTokens !== 1;
    // Build 250 (LocalAI, live 2026-12-02): a reasoning model can spend every token thinking even with thinking off and
    // return empty content. That is not an answer and not a speed number; say why.
    const thoughtOnly = truncated && !String(text ?? '').trim() && reasoningChars > 0;
    return {
      outcome: truncated ? 'truncated' as const : 'ok' as const, engine: this.id, model, latencyMs: r.ms, text, outputTokens: body.usage?.completion_tokens,
      ...(thoughtOnly ? { detail: `thinking used the whole budget (${reasoningChars} reasoning characters, no answer)`, thoughtOnly: true } : {}),
    };
  }
}

/** The longest a model may take to start while the gateway says that it is starting: 20 GB from a slow disk need five minutes and more. */
const LONGEST_START_MS = 15 * 60_000;

/**
 * llama-swap (InferenceLab, :18090): an OpenAI-compatible proxy that starts the backend for a model key on first use,
 * plus its own residency (`/running`) and unload endpoints.
 * Unload path is configurable until InferenceLab confirms the v270 endpoint (`/api/models/unload/<key>`, else `/unload`).
 */
export class LlamaSwapAdapter extends OpenAICompatibleAdapter {
  constructor(baseUrl: string = 'http://127.0.0.1:18090', private readonly unloadPath: (key: string) => string = (key) => `/api/models/unload/${encodeURIComponent(key)}`, id = 'llama-swap', private readonly startTimes = { longestMs: LONGEST_START_MS, pollMs: 3_000 }) {
    super(id, baseUrl);
  }

  private async states(): Promise<Array<{ model: string; state: string }> | undefined> {
    const r = await bounded(`${this.baseUrl}/running`, { timeoutMs: 1_500 });
    if (!r.res?.ok) return undefined;
    try { return (JSON.parse(r.text) as { running?: Array<{ model: string; state: string }> }).running ?? []; } catch { return undefined; }
  }

  override async resident(): Promise<Array<{ model: string }> | undefined> {
    return (await this.states())?.filter((m) => m.state === 'ready').map((m) => ({ model: m.model }));
  }

  /**
   * The request ran out of time, and the gateway is still starting the model: that is no failure. Pandesh gave up on a second model after exactly
   * five minutes, three times in a row, while its file was still being read (30 December 2026). Waited for as long as the gateway says so.
   */
  private async waitWhileStarting(model: string, since: number, signal?: AbortSignal): Promise<'ready' | 'gone' | 'still starting' | 'stopped'> {
    let unread = 0;
    for (;;) {
      if (signal?.aborted) return 'stopped';
      const list = await this.states(); const state = list?.find((m) => m.model === model)?.state;
      if (state === 'ready') return 'ready';
      if (list ? state !== 'starting' : ++unread >= 5) return 'gone';
      if (list) unread = 0;
      if (Date.now() - since >= this.startTimes.longestMs) return 'still starting';
      await new Promise((r) => { setTimeout(r, this.startTimes.pollMs); });
    }
  }

  override async load(model: string, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<EngineOpResult> {
    const since = Date.now();
    const r = await super.load(model, opts);
    if (r.outcome === 'load_timeout' && !opts.signal?.aborted) {
      const end = await this.waitWhileStarting(model, since, opts.signal); const latencyMs = Date.now() - since;
      if (end === 'ready') return { outcome: 'ok', engine: this.id, model, latencyMs };
      return { ...r, latencyMs, detail: end === 'still starting' ? `it was still starting after ${Math.round(latencyMs / 60_000)} minutes` : end === 'gone' ? 'its program did not start; another program may hold its port, or it does not fit in memory' : r.detail };
    }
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
