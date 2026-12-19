import { describe, expect, it } from 'vitest';
import { engineAwareChat } from '../runtime/inference/engineChat';

const OLLAMA = 'http://127.0.0.1:11434/api/chat';
const ollamaBody = (model: string) => JSON.stringify({ model, stream: false, think: false, format: { type: 'object', properties: { a: { type: 'number' } } }, messages: [{ role: 'user', content: 'hi' }], options: { temperature: 0.2, num_ctx: 8192 } });

describe('Workshop model calls reach the engine the chat runs on (owner 2026-12-18 pyramid: 400 invalid model name)', () => {
  it('a llama-swap model goes to its OpenAI endpoint with the bare model name and a json_schema, answer comes back in Ollama shape', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fake = (async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }] }), { status: 200 }); }) as unknown as typeof fetch;
    const res = await engineAwareChat(fake, OLLAMA, { method: 'POST', body: ollamaBody('llama-swap#strata-qwen4-35b-a3b-iq3xxs') }, { engineUrl: () => 'http://127.0.0.1:18090/v1' });
    expect(calls[0]!.url).toBe('http://127.0.0.1:18090/v1/chat/completions');
    expect(calls[0]!.body.model).toBe('strata-qwen4-35b-a3b-iq3xxs');
    expect(calls[0]!.body.response_format.type).toBe('json_schema');
    expect(calls[0]!.body.response_format.json_schema.schema.properties.a.type).toBe('number');
    expect(calls[0]!.body.temperature).toBe(0.2);
    expect(((await res.json()) as any).message.content).toBe('{"a":1}');
  });
  it('an Ollama model is passed through untouched', async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => { calls.push(url); return new Response('{"message":{"content":"x"}}', { status: 200 }); }) as unknown as typeof fetch;
    await engineAwareChat(fake, OLLAMA, { method: 'POST', body: ollamaBody('qwen3.8:27b') });
    expect(calls).toEqual([OLLAMA]);
  });
  it('an unknown engine or one off this PC is refused, nothing is sent', async () => {
    let sent = 0;
    const fake = (async () => { sent += 1; return new Response('{}'); }) as unknown as typeof fetch;
    expect((await engineAwareChat(fake, OLLAMA, { body: ollamaBody('nope#m') }, { engineUrl: () => null })).status).toBe(400);
    expect((await engineAwareChat(fake, OLLAMA, { body: ollamaBody('far#m') }, { engineUrl: () => 'http://10.0.0.5:8080' })).status).toBe(400);
    expect(sent).toBe(0);
  });
  it('an engine error status is passed back to the caller', async () => {
    const fake = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    expect((await engineAwareChat(fake, OLLAMA, { body: ollamaBody('llama-swap#m') }, { engineUrl: () => 'http://127.0.0.1:18090' })).status).toBe(503);
  });
});

describe('pictures for vision calls', () => {
  it('Ollama images become OpenAI image_url parts; plain messages are unchanged', async () => {
    const { openAiMessages } = await import('../runtime/inference/engineChat');
    const out = openAiMessages([{ role: 'system', content: 'be brief' }, { role: 'user', content: 'caption this', images: ['QUJD'] }]) as any[];
    expect(out[0]).toEqual({ role: 'system', content: 'be brief' });
    expect(out[1].images).toBeUndefined();
    expect(out[1].content).toEqual([{ type: 'text', text: 'caption this' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
  });
});
