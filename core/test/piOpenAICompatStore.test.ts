/**
 * Build 321: live acceptance on Build 320 (2026-12-11) ran every scenario on Gemini and each turn failed in 5 s with
 * 400 "Unknown name \"store\"": Pi adds `store: false` to providers it does not list as non-standard, and Google's
 * OpenAI-compatible endpoint rejects the field. Pandesh's models are built with PI_OPENAI_COMPAT, which turns it off.
 * The test drives Pi's real request builder with a captured fetch.
 */
import { describe, expect, it } from 'vitest';
import { PI_OPENAI_COMPAT } from '../runtime/piAgentEngine';

async function firstRequestBody(compat: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ai: any = await import('@earendil-works/pi-ai');
  const openai: any = await import('@earendil-works/pi-ai/api/openai-completions.lazy');
  const bodies: string[] = [];
  const fetchFn = (async (_u: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
  const model = {
    id: 'gemma-4-26b-a4b-it', name: 'Gemini model', api: 'openai-completions', provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', reasoning: false, input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 1024, compat,
  };
  const provider = ai.createProvider({ id: 'gemini', name: 'Gemini', baseUrl: model.baseUrl, auth: { apiKey: { name: 'Gemini', resolve: async () => ({ auth: { apiKey: 'test-key' } }) } }, models: [model], api: openai.openAICompletionsApi() });
  const models = ai.createModels();
  models.setProvider(provider);
  const stream = models.streamSimple(model, { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] }, { fetch: fetchFn });
  for await (const _ of stream) { /* drain */ }
  expect(bodies.length).toBeGreaterThan(0);
  return JSON.parse(bodies[0]);
}

describe('OpenAI-compatible requests carry no `store` field', () => {
  it('with the compat Pandesh uses, a Gemini request has no store field', async () => {
    expect(PI_OPENAI_COMPAT.supportsStore).toBe(false);
    const body = await firstRequestBody({ ...PI_OPENAI_COMPAT });
    expect(body).not.toHaveProperty('store');
    expect(body.model).toBe('gemma-4-26b-a4b-it');
  });

  it('without it, Pi would send store: false to Google (the failure seen live)', async () => {
    const body = await firstRequestBody({ supportsDeveloperRole: false, supportsReasoningEffort: false });
    expect(body.store).toBe(false);
  });
});
