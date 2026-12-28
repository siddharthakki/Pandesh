/**
 * Build 304: a request to a local engine that says nothing about thinking asks for low effort. Qwen4 on Strata defaults to
 * HIGH; on 2026-12-08 one Pandesh call to it ran 189 s and returned nothing, while the same model answered in under a
 * second when asked directly with the setting.
 */
import { describe, expect, it } from 'vitest';
import { createPiCloudFetch, LOCAL_ENGINE_REASONING_EFFORT, localEngineReasoningEffort, withDefaultReasoningEffort } from '../runtime/piCloudTarget';

const chat = (extra: Record<string, unknown> = {}) => JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }], stream: false, ...extra });

describe('reasoning effort for local engines', () => {
  it('is added to a chat request that does not set it, and never replaces one that does', () => {
    expect(JSON.parse(withDefaultReasoningEffort(chat(), 'low') as string).reasoning_effort).toBe('low');
    expect(JSON.parse(withDefaultReasoningEffort(chat(), 'low', { temperature: 0.7 }) as string)).toMatchObject({ reasoning_effort: 'low', temperature: 0.7 });
    expect(JSON.parse(withDefaultReasoningEffort(chat({ temperature: 0, reasoning_effort: 'high' }), 'low', { temperature: 0.7 }) as string)).toMatchObject({ reasoning_effort: 'high', temperature: 0 });
    expect(JSON.parse(withDefaultReasoningEffort(chat(), 'low') as string)).not.toHaveProperty('temperature');
    expect(JSON.parse(withDefaultReasoningEffort(chat({ reasoning_effort: 'high' }), 'low') as string).reasoning_effort).toBe('high');
    expect(JSON.parse(withDefaultReasoningEffort(chat({ reasoning_effort: 'none' }), 'low') as string).reasoning_effort).toBe('none');
  });

  it('the deep lane asks for medium, the fast lane for low, and nothing asks for more', () => {
    expect(localEngineReasoningEffort('fast')).toBe('low');
    expect(localEngineReasoningEffort('deep')).toBe('medium');
    expect(LOCAL_ENGINE_REASONING_EFFORT).toBe('low');
  });

  it('leaves anything that is not a chat request exactly as it was', () => {
    for (const body of ['not json', '{"input":"embed me","model":"e"}', '{broken', undefined, new Uint8Array([1, 2])]) expect(withDefaultReasoningEffort(body, 'low')).toBe(body);
  });

  it('the engine fetch sends it; a fetch without the option sends the body unchanged', async () => {
    const seen: string[] = [];
    const fake = (async (_url: unknown, init?: { body?: unknown }) => { seen.push(String(init?.body)); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); }) as unknown as typeof fetch;
    await createPiCloudFetch({ provider: 'llama-swap', fetchFn: fake, defaultReasoningEffort: LOCAL_ENGINE_REASONING_EFFORT })('http://127.0.0.1:1/v1/chat/completions', { method: 'POST', body: chat() });
    await createPiCloudFetch({ provider: 'cloud', fetchFn: fake })('http://127.0.0.1:1/v1/chat/completions', { method: 'POST', body: chat() });
    expect(JSON.parse(seen[0]).reasoning_effort).toBe('low');
    expect(seen[1]).toBe(chat());
  });
});
