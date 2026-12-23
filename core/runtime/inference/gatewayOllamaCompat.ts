/**
 * Gateway mode: the native Ollama calls Pandesh already makes (`/api/chat|tags|ps|show|version|generate`) are answered
 * by the one gateway (llama-swap), translated here to its OpenAI-style API and the answers translated back. One place,
 * so no caller can reach an engine directly and no caller needs its own gateway code.
 *
 *   /api/chat      -> POST /v1/chat/completions   (SSE -> NDJSON frames; tools, images, thinking kept)
 *   /api/tags      -> GET  /v1/models
 *   /api/ps        -> GET  /running               (ready models only; no sizes are invented)
 *   /api/show      -> GET  /v1/models             (capabilities only if the gateway lists them; otherwise none: unknown stays unknown)
 *   /api/version   -> GET  /health
 *   /api/generate  -> keep_alive 0 = POST /api/models/unload/<id>; no prompt = 1-token load; prompt = non-streaming completion
 *
 * Context window, keep-alive and thinking budget are NOT sent: they are gateway/engine configuration (managed Ollama
 * members pin keep_alive -1 and their own num_ctx in the gateway config), so a request cannot override the lifecycle.
 *
 * A gateway refusal is never answered by another engine or the cloud: a 404 while a runtime profile is active is a
 * temporary hold (bounded wait), a 404 without one is a missing model, 503/429 back off a few times. After that the
 * caller gets a clear error.
 */
import { readArguments } from '../unreadableCall';
import { fetch as undiciFetch } from 'undici';
import { getCoreOllamaStreamAgent } from '../ollamaStreamTransport';
import {
  classifyGatewayRefusal,
  GATEWAY_HOLD_RETRIES,
  GATEWAY_HOLD_WAIT_MS,
  gatewayAuthHeaders,
  gatewayModeEnabled,
  gatewayUrl,
} from './gatewayConfig';

type Env = Record<string, string | undefined>;
type FetchLike = typeof fetch;

const NATIVE_PATHS = new Set(['/api/chat', '/api/tags', '/api/ps', '/api/show', '/api/version', '/api/generate']);

export interface GatewayCompatOptions {
  env?: Env;
  /** Real network fetch (tests inject a stub gateway). */
  fetchFn?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  holdRetries?: number;
  holdWaitMs?: number;
  /** Used for the chat call itself; production passes `undiciStreamFetch` (no body/headers timer). Defaults to the plain fetch. */
  streamFetch?: FetchLike;
}

/** Chat can be silent for minutes while a model thinks: it goes over undici with no body/headers timer, as the native transport did. */
export const undiciStreamFetch: FetchLike = ((u: any, i: any) => undiciFetch(u, { ...i, dispatcher: getCoreOllamaStreamAgent() })) as unknown as FetchLike;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function sleepMs(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(abortError()); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function sniffMime(b64: string): string {
  if (b64.startsWith('/9j/')) return 'image/jpeg';
  if (b64.startsWith('iVBOR')) return 'image/png';
  if (b64.startsWith('UklGR')) return 'image/webp';
  if (b64.startsWith('R0lGOD')) return 'image/gif';
  return 'image/png';
}

interface OllamaChatBody {
  model?: string;
  messages?: Array<{ role: string; content?: string; images?: string[] }>;
  tools?: unknown[];
  stream?: boolean;
  think?: boolean;
  options?: Record<string, unknown>;
}

/** Ollama chat body -> OpenAI chat body. Lifecycle fields (keep_alive, num_ctx) are dropped on purpose. */
export function toGatewayChatBody(body: OllamaChatBody): Record<string, unknown> {
  const messages = (body.messages ?? []).map((m) => {
    if (m.role === 'tool') return { role: 'user', content: `Tool observation:\n${m.content ?? ''}` };
    if (m.role === 'user' && m.images?.length) {
      return {
        role: 'user',
        content: [{ type: 'text', text: m.content ?? '' }, ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${sniffMime(img)};base64,${img}` } }))],
      };
    }
    return { role: m.role, content: m.content ?? '' };
  });
  const out: Record<string, unknown> = { model: body.model, messages, stream: body.stream !== false };
  if (out.stream) out.stream_options = { include_usage: true };
  if (body.tools?.length) { out.tools = body.tools; out.tool_choice = 'auto'; }
  if (body.think === false) out.reasoning_effort = 'none';
  const o = body.options ?? {};
  if (typeof o.temperature === 'number') out.temperature = o.temperature;
  if (typeof o.top_p === 'number') out.top_p = o.top_p;
  if (typeof o.seed === 'number') out.seed = o.seed;
  if (typeof o.num_predict === 'number' && o.num_predict > 0) out.max_tokens = o.num_predict;
  return out;
}

/** Broken argument text is told to the model as that; it used to become a call with no arguments, without a word. */
const toolArgs = readArguments;

/** OpenAI SSE bytes -> Ollama NDJSON frames (content / thinking deltas, one tool-call frame, one done frame). */
export function sseToOllamaNdjson(body: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const started = Date.now();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = body.getReader();
      let buffer = '';
      let actualModel = model;
      let finish: string | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      let promptMs: number | undefined;
      let predictedMs: number | undefined;
      const calls = new Map<number, { name: string; args: string }>();
      const emit = (frame: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(frame)}\n`));
      const handle = (line: string) => {
        const t = line.trim();
        if (!t.startsWith('data:')) return;
        const data = t.slice(5).trim();
        if (!data || data === '[DONE]') return;
        let chunk: any;
        try { chunk = JSON.parse(data); } catch { return; }
        // llama.cpp ends a stream it cannot go on with by an error in it (a tool call it could not read).
        if (chunk.error) { emit({ error: typeof chunk.error === 'string' ? chunk.error : String(chunk.error.message ?? JSON.stringify(chunk.error)) }); return; }
        if (typeof chunk.model === 'string' && chunk.model) actualModel = chunk.model;
        if (chunk.usage) {
          if (typeof chunk.usage.prompt_tokens === 'number') promptTokens = chunk.usage.prompt_tokens;
          if (typeof chunk.usage.completion_tokens === 'number') completionTokens = chunk.usage.completion_tokens;
        }
        if (chunk.timings) {
          if (typeof chunk.timings.prompt_ms === 'number') promptMs = chunk.timings.prompt_ms;
          if (typeof chunk.timings.predicted_ms === 'number') predictedMs = chunk.timings.predicted_ms;
        }
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (typeof choice.finish_reason === 'string' && choice.finish_reason) finish = choice.finish_reason;
        const delta = choice.delta ?? {};
        const thinking = delta.reasoning_content ?? delta.reasoning ?? delta.reasoning_text;
        if (typeof thinking === 'string' && thinking) emit({ model: actualModel, message: { role: 'assistant', content: '', thinking }, done: false });
        if (typeof delta.content === 'string' && delta.content) emit({ model: actualModel, message: { role: 'assistant', content: delta.content }, done: false });
        for (const tc of delta.tool_calls ?? []) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          const acc = calls.get(idx) ?? { name: '', args: '' };
          if (tc.function?.name) acc.name += tc.function.name;
          if (tc.function?.arguments) acc.args += tc.function.arguments;
          calls.set(idx, acc);
        }
      };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += dec.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const l of lines) handle(l);
        }
        if (buffer) handle(buffer);
        const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => c).filter((c) => c.name).map((c) => ({ function: { name: c.name, arguments: toolArgs(c.args) } }));
        if (toolCalls.length) emit({ model: actualModel, message: { role: 'assistant', content: '', tool_calls: toolCalls }, done: false });
        emit({
          model: actualModel, message: { role: 'assistant', content: '' }, done: true,
          done_reason: finish === 'tool_calls' ? 'stop' : (finish ?? 'stop'),
          ...(promptTokens !== undefined ? { prompt_eval_count: promptTokens } : {}),
          ...(completionTokens !== undefined ? { eval_count: completionTokens } : {}),
          ...(promptMs !== undefined ? { prompt_eval_duration: Math.round(promptMs * 1e6) } : {}),
          ...(predictedMs !== undefined ? { eval_duration: Math.round(predictedMs * 1e6) } : {}),
          total_duration: (Date.now() - started) * 1e6,
        });
        controller.close();
      } catch (err) {
        controller.error(err);
      } finally {
        try { reader.releaseLock(); } catch { /* already released */ }
      }
    },
    cancel(reason) { void body.cancel(reason).catch(() => undefined); },
  });
}

/** The gateway answered a request with a refusal: wait while a profile holds the model, report otherwise. */
async function sendWithRefusalPolicy(send: () => Promise<Response>, opts: Required<Pick<GatewayCompatOptions, 'holdRetries' | 'holdWaitMs'>> & GatewayCompatOptions, signal: AbortSignal | null | undefined): Promise<Response> {
  const sleep = opts.sleep ?? ((ms: number) => sleepMs(ms, signal));
  let queuedTries = 0;
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    if (res.status !== 404 && res.status !== 503 && res.status !== 429) return res;
    const refusal = await classifyGatewayRefusal(res.status, { env: opts.env, fetchFn: opts.fetchFn, signal: signal ?? undefined });
    if (refusal.kind === 'hold') {
      if (attempt >= opts.holdRetries) {
        return jsonResponse({ error: `gateway_hold: the local GPU is being coordinated (${refusal.profile}); the model was not started within ${Math.round((opts.holdRetries * opts.holdWaitMs) / 1000)} s. Nothing was sent to another engine or the cloud.` }, 503);
      }
      await res.arrayBuffer().catch(() => undefined);
      await sleep(opts.holdWaitMs);
      continue;
    }
    if (refusal.kind === 'queued' && queuedTries < 5) {
      queuedTries += 1;
      await res.arrayBuffer().catch(() => undefined);
      await sleep(Math.min(8_000, 500 * 2 ** queuedTries));
      continue;
    }
    return res;
  }
}

/**
 * A `fetch` for gateway mode. Requests for the gateway's own origin on the native Ollama paths are translated; a request
 * for the old default Ollama port is refused (the gateway is the only way to a local model); anything else passes through.
 */
export function createGatewayFetch(inner: FetchLike = fetch, options: GatewayCompatOptions = {}): FetchLike {
  const env = options.env ?? process.env;
  const base = gatewayUrl(env);
  const origin = new URL(base).origin;
  const opts = { ...options, env, fetchFn: options.fetchFn ?? inner, holdRetries: options.holdRetries ?? GATEWAY_HOLD_RETRIES, holdWaitMs: options.holdWaitMs ?? GATEWAY_HOLD_WAIT_MS };
  const auth = gatewayAuthHeaders(env);
  const real = options.fetchFn ?? inner;

  const streamFetch: FetchLike = options.streamFetch ?? real;
  const gwChat = (body: unknown, signal?: AbortSignal | null) => streamFetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body), signal, redirect: 'error' });
  const gw = (path: string, init: RequestInit = {}) => real(`${base}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), ...auth }, redirect: 'error' });

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let url: URL;
    try { url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url); } catch { return inner(input, init); }
    if (url.port === '11434' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)) {
      throw new Error('direct Ollama access is disabled: every local model call goes through the inference gateway (PANDESH_GATEWAY_MODE)');
    }
    if (url.origin !== origin || !NATIVE_PATHS.has(url.pathname)) return inner(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    const signal = init?.signal;
    let body: any = {};
    if (init?.body && typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = {}; } }

    switch (url.pathname) {
      case '/api/tags': {
        const r = await gw('/v1/models', { signal });
        if (!r.ok) return r;
        const j = await r.json() as { data?: Array<{ id?: string }> };
        return jsonResponse({ models: (j.data ?? []).filter((m) => m.id).map((m) => ({ name: m.id, model: m.id, details: {} })) });
      }
      case '/api/ps': {
        const r = await gw('/running', { signal });
        if (!r.ok) return r;
        const j = await r.json() as { running?: Array<{ model?: string; state?: string }> };
        return jsonResponse({ models: (j.running ?? []).filter((m) => m.state === 'ready' && m.model).map((m) => ({ name: m.model, model: m.model })) });
      }
      case '/api/version': {
        const r = await gw('/health', { signal });
        return r.ok ? jsonResponse({ version: 'gateway' }) : jsonResponse({ error: 'gateway not healthy' }, 502);
      }
      case '/api/show': {
        const r = await gw('/v1/models', { signal });
        if (!r.ok) return r;
        const j = await r.json() as { data?: Array<Record<string, unknown> & { id?: string }> };
        const entry = (j.data ?? []).find((m) => m.id === body.model);
        if (!entry) return jsonResponse({ error: `model '${String(body.model)}' not found` }, 404);
        const caps = Array.isArray(entry.capabilities) ? (entry.capabilities as unknown[]).map(String) : undefined;
        return jsonResponse({ details: {}, model_info: {}, ...(caps ? { capabilities: caps } : {}) });
      }
      case '/api/generate': {
        if (method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);
        const ka = body.keep_alive;
        if (body.prompt === undefined && (ka === 0 || ka === '0' || ka === '0s')) {
          const r = await gw(`/api/models/unload/${encodeURIComponent(String(body.model))}`, { method: 'POST', signal });
          return r.ok ? jsonResponse({ model: body.model, done: true, done_reason: 'unload' }) : r;
        }
        const prompt = typeof body.prompt === 'string' && body.prompt ? body.prompt : undefined;
        const chat = toGatewayChatBody({ model: body.model, messages: [{ role: 'user', content: prompt ?? 'ok' }], stream: false, think: false, options: { ...(body.options ?? {}), num_predict: prompt ? body.options?.num_predict : 1 } });
        const r = await sendWithRefusalPolicy(() => gwChat(chat, signal), opts, signal);
        if (!r.ok) return r;
        const j = await r.json() as any;
        const choice = j.choices?.[0];
        return jsonResponse({ model: j.model ?? body.model, response: prompt ? (choice?.message?.content ?? '') : '', done: true, done_reason: choice?.finish_reason ?? 'stop', prompt_eval_count: j.usage?.prompt_tokens, eval_count: j.usage?.completion_tokens });
      }
      case '/api/chat': {
        if (method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405);
        const chat = toGatewayChatBody(body);
        const r = await sendWithRefusalPolicy(() => gwChat(chat, signal), opts, signal);
        if (!r.ok) {
          const text = await r.text().catch(() => '');
          return jsonResponse({ error: text.slice(0, 500) || `gateway responded ${r.status}` }, r.status);
        }
        if (chat.stream === false) {
          const j = await r.json() as any;
          const m = j.choices?.[0]?.message ?? {};
          const toolCalls = (m.tool_calls ?? []).filter((c: any) => c?.function?.name).map((c: any) => ({ function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? toolArgs(c.function.arguments) : (c.function.arguments ?? {}) } }));
          return jsonResponse({
            model: j.model ?? body.model, done: true, done_reason: j.choices?.[0]?.finish_reason === 'tool_calls' ? 'stop' : (j.choices?.[0]?.finish_reason ?? 'stop'),
            message: { role: 'assistant', content: m.content ?? '', ...(m.reasoning_content ? { thinking: m.reasoning_content } : {}), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
            prompt_eval_count: j.usage?.prompt_tokens, eval_count: j.usage?.completion_tokens,
          });
        }
        if (!r.body) return jsonResponse({ error: 'gateway sent no body' }, 502);
        return new Response(sseToOllamaNdjson(r.body, String(body.model ?? '')), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      default:
        return inner(input, init);
    }
  }) as FetchLike;
}

let installed = false;
/** Installs the gateway fetch over `globalThis.fetch` once, when gateway mode is on. Returns whether it is active. */
export function installGatewayFetchIfEnabled(env: Env = process.env): boolean {
  if (!gatewayModeEnabled(env)) return false;
  if (installed) return true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = createGatewayFetch(original, { env, streamFetch: undiciStreamFetch });
  installed = true;
  return true;
}

/** Test helper. */
export function resetGatewayFetchForTests(original?: FetchLike): void {
  installed = false;
  if (original) globalThis.fetch = original;
}
