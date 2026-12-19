/**
 * One Ollama-shaped structured chat call (POST /api/chat with `format`) that also reaches the other local engines.
 *
 * Owner 2026-12-18 ("make a pyramid ... see where it failed"): the Workshop's designers and scene writer spoke only the
 * Ollama protocol, so with Qwen4 on llama-swap (`llama-swap#strata-qwen4-…`, the primary model) every one answered
 * `400 invalid model name` and the Workshop fell back to placing parts by hand. A model reference naming another engine
 * is sent to that engine's OpenAI-compatible endpoint (structured output as `response_format: json_schema`), and the
 * answer comes back in Ollama's shape, so each caller keeps its own parsing. A bare (Ollama) name is passed through as is.
 */
import { getActiveEngineConfig, isNonOllamaLocalRef, parseLocalModelRef } from './engineRegistry';

type Fetch = typeof fetch;

export interface EngineChatOptions {
  /** Test seam: an engine id -> its base URL (defaults to the active engine config). */
  engineUrl?: (engineId: string) => string | null;
}

function isLoopback(url: string): boolean {
  try { const h = new URL(url).hostname; return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1'; } catch { return false; }
}

function refusal(status: number, text: string): Response {
  return new Response(JSON.stringify({ error: text }), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function engineAwareChat(fetcher: Fetch, ollamaChatUrl: string, init: RequestInit, options: EngineChatOptions = {}): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>; } catch { return fetcher(ollamaChatUrl, init); }
  const ref = typeof body.model === 'string' ? body.model : '';
  if (!isNonOllamaLocalRef(ref)) return fetcher(ollamaChatUrl, init);
  const { engine, model } = parseLocalModelRef(ref);
  const lookup = options.engineUrl ?? ((id: string) => getActiveEngineConfig().entries.find((e) => e.id === id)?.baseUrl ?? null);
  const base = lookup(engine)?.replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!base) return refusal(400, `the local engine ${engine} is not configured`);
  if (!isLoopback(base)) return refusal(400, `the local engine ${engine} is not on this PC`);
  const opts = (body.options ?? {}) as { temperature?: number; num_predict?: number };
  const openai: Record<string, unknown> = {
    model,
    stream: false,
    messages: body.messages,
    ...(typeof opts.temperature === 'number' ? { temperature: opts.temperature } : {}),
    ...(typeof opts.num_predict === 'number' && opts.num_predict > 0 ? { max_tokens: opts.num_predict } : {}),
    ...(body.format && typeof body.format === 'object' ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: body.format } } } : {}),
    // These calls want the answer, not the reasoning (Ollama's `think: false`).
    chat_template_kwargs: { enable_thinking: false },
  };
  const res = await fetcher(`${base}/v1/chat/completions`, { ...init, body: JSON.stringify(openai) });
  if (!res.ok) return res;
  const json = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> };
  const content = json.choices?.[0]?.message?.content ?? '';
  return new Response(JSON.stringify({ message: { role: 'assistant', content } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}
