/**
 * A tool call written as text on an OpenAI-compatible local engine becomes the call in the stream (createPiCloudFetch
 * with recoverTextToolCalls), under the Ollama transport's rules. Cloud calls and ordinary replies pass through untouched.
 */
import { describe, expect, it } from 'vitest';
import { createPiCloudFetch, type PiCloudCall } from '../runtime/piCloudTarget';

const TOOLS = [
  { type: 'function', function: { name: 'calculate', description: '', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } } },
  { type: 'function', function: { name: 'read_file', description: '', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
];
const request = (extra: Record<string, unknown> = {}) => JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }], tools: TOOLS, ...extra });
const CALL = '{"name": "calculate", "arguments": {"expression": "2+3"}}';

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] });
const USAGE = { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } };
/** An SSE body from payloads, cut into network pieces of `size` bytes (so lines are split in the middle). */
function sse(payloads: unknown[], options: { size?: number; done?: boolean } = {}): { body: ReadableStream<Uint8Array>; text: string } {
  const text = payloads.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + (options.done === false ? '' : 'data: [DONE]\n\n');
  const bytes = new TextEncoder().encode(text);
  const size = options.size ?? 37;
  let at = 0;
  return { text, body: new ReadableStream<Uint8Array>({ pull(c) { if (at >= bytes.length) { c.close(); return; } c.enqueue(bytes.slice(at, at + size)); at += size; } }) };
}
const pieces = (text: string, n = 9): Array<Record<string, unknown>> => Array.from({ length: Math.ceil(text.length / n) }, (_, i) => chunk({ content: text.slice(i * n, i * n + n) }));

interface Out { raw: string; content: string; toolCalls: Array<{ name: string; arguments: string; id: string }>; finish: string | null; reasoning: string; usage: unknown; done: boolean; calls: PiCloudCall[] }
async function run(payloads: unknown[], options: { recover?: boolean; body?: string; done?: boolean; size?: number } = {}): Promise<Out & { upstream: string }> {
  const upstream = sse(payloads, { done: options.done, size: options.size });
  const calls: PiCloudCall[] = [];
  const fetchFn = (async () => new Response(upstream.body, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
  const f = createPiCloudFetch({ provider: 'llama-swap', fetchFn, onCall: (c) => calls.push(c), ...(options.recover === false ? {} : { recoverTextToolCalls: true }) });
  const res = await f('http://127.0.0.1:1/v1/chat/completions', { method: 'POST', body: options.body ?? request() });
  const raw = await res.text();
  const out: Out = { raw, content: '', toolCalls: [], finish: null, reasoning: '', usage: undefined, done: false, calls };
  for (const line of raw.split('\n')) {
    const data = /^data:\s*(.*)$/.exec(line)?.[1];
    if (!data) continue;
    if (data === '[DONE]') { out.done = true; continue; }
    const p = JSON.parse(data);
    if (p.usage) out.usage = p.usage;
    const choice = p.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) out.finish = choice.finish_reason;
    if (typeof choice.delta?.content === 'string') out.content += choice.delta.content;
    if (typeof choice.delta?.reasoning_content === 'string') out.reasoning += choice.delta.reasoning_content;
    for (const t of choice.delta?.tool_calls ?? []) out.toolCalls.push({ name: t.function?.name, arguments: t.function?.arguments, id: t.id });
  }
  return { ...out, upstream: upstream.text };
}

describe('a tool call written as text on a local OpenAI-compatible engine', () => {
  it('a reply that is nothing but the call becomes the call', async () => {
    const out = await run([chunk({ role: 'assistant', content: '' }), ...pieces(CALL), chunk({}, 'stop'), USAGE]);
    expect(out.toolCalls).toHaveLength(1);
    expect(out.toolCalls[0].name).toBe('calculate');
    expect(JSON.parse(out.toolCalls[0].arguments)).toEqual({ expression: '2+3' });
    expect(out.toolCalls[0].id).toMatch(/^call_text_/);
    expect(out.content).toBe('');
    expect(out.finish).toBe('tool_calls');
    expect(out.usage).toEqual(USAGE.usage);
    expect(out.done).toBe(true);
    expect(out.calls).toHaveLength(1);
    expect(out.calls[0]).toMatchObject({ status: 200, finishReason: 'tool_calls', toolCalls: 1, textChars: 0, inlineToolCallsRecovered: 1, promptTokens: 11, outputTokens: 7 });
  });

  it('also inside one code fence, with reasoning before it, and with two calls', async () => {
    const fenced = await run([chunk({ reasoning_content: 'let me think' }), ...pieces('```json\n' + CALL + '\n```'), chunk({}, 'stop')]);
    expect(fenced.toolCalls.map((t) => t.name)).toEqual(['calculate']);
    expect(fenced.reasoning).toBe('let me think');
    expect(fenced.content).toBe('');
    const two = await run([...pieces(`${CALL}\n{"name": "read_file", "arguments": {"path": "a.txt"}}`), chunk({}, 'stop')]);
    expect(two.toolCalls.map((t) => t.name)).toEqual(['calculate', 'read_file']);
    expect(new Set(two.toolCalls.map((t) => t.id)).size).toBe(2);
    expect(two.calls[0].inlineToolCallsRecovered).toBe(2);
  });

  it('the finishing chunk may carry the last of the text', async () => {
    const out = await run([chunk({ content: CALL.slice(0, 20) }), chunk({ content: CALL.slice(20) }, 'stop')]);
    expect(out.toolCalls.map((t) => t.name)).toEqual(['calculate']);
    expect(out.finish).toBe('tool_calls');
  });

  it('a well-formed call that only lacks a required argument goes through as a call (the loop then says what is missing)', async () => {
    const out = await run([...pieces('{"name": "calculate", "arguments": {}}'), chunk({}, 'stop')]);
    expect(out.toolCalls.map((t) => `${t.name} ${t.arguments}`)).toEqual(['calculate {}']);
  });

  it.each([
    ['a call shown inside a sentence', `Here is how I would call it: ${CALL} and that is all.`],
    ['a call followed by prose', `${CALL}\nThen I will explain the result.`],
    ['a fenced call followed by prose', '```json\n' + CALL + '\n```\nThis is an example of a tool call.'],
    ['a call to a tool that is not offered', '{"name": "delete_everything", "arguments": {"path": "C:/"}}'],
    ['a slipped name (the text path takes exact names only)', '{"name": "Calculate", "arguments": {"expression": "2+3"}}'],
    ['plain JSON data', '{"theme": "dark", "size": 12}'],
    ['a fenced data block', '```json\n{"theme": "dark"}\n```'],
    ['more calls than the cap allows', Array.from({ length: 5 }, () => CALL).join('\n')],
    ['a call cut before its end', CALL.slice(0, -1)],
    ['broken JSON', '{"name": "calculate", "arguments": {expression: 2+3}}'],
  ])('%s stays text, exactly as written', async (_label, text) => {
    const out = await run([chunk({ role: 'assistant', content: '' }), ...pieces(text), chunk({}, 'stop'), USAGE]);
    expect(out.toolCalls).toHaveLength(0);
    expect(out.content).toBe(text);
    expect(out.finish).toBe('stop');
    expect(out.usage).toEqual(USAGE.usage);
    expect(out.done).toBe(true);
    expect(out.calls[0].inlineToolCallsRecovered).toBeUndefined();
    expect(out.calls[0]).toMatchObject({ textChars: text.length, toolCalls: 0 });
  });

  it('never from a reply the token limit cut off, or one that ended without a finish', async () => {
    const cut = await run([...pieces(CALL), chunk({}, 'length')]);
    expect(cut.toolCalls).toHaveLength(0);
    expect(cut.content).toBe(CALL);
    expect(cut.finish).toBe('length');
    const dropped = await run([...pieces(CALL)], { done: false });
    expect(dropped.toolCalls).toHaveLength(0);
    expect(dropped.content).toBe(CALL);
  });

  it('never when a native call came in the same reply', async () => {
    const native = { index: 0, id: 'call_n', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } };
    const out = await run([...pieces(CALL), chunk({ tool_calls: [native] }), chunk({}, 'tool_calls')]);
    expect(out.toolCalls.map((t) => t.id)).toEqual(['call_n']);
    expect(out.content).toBe(CALL);
    expect(out.finish).toBe('tool_calls');
  });

  it('a native call and an ordinary answer are passed on line for line', async () => {
    const native = [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_n', type: 'function', function: { name: 'calculate', arguments: '{"expression":"2+3"}' } }] }), chunk({}, 'tool_calls'), USAGE];
    const a = await run(native);
    expect(a.raw).toBe(a.upstream);
    const prose = await run([chunk({ role: 'assistant', content: '' }), chunk({ content: 'The answer' }), chunk({ content: ' is 5.' }), chunk({}, 'stop'), USAGE]);
    expect(prose.raw).toBe(prose.upstream);
  });

  it('is off for cloud calls and when the request offers no tools: the bytes are untouched', async () => {
    const payloads = [...pieces(CALL), chunk({}, 'stop'), USAGE];
    const cloud = await run(payloads, { recover: false });
    expect(cloud.raw).toBe(cloud.upstream);
    expect(cloud.content).toBe(CALL);
    const noTools = await run(payloads, { body: JSON.stringify({ model: 'm', stream: true, messages: [] }) });
    expect(noTools.raw).toBe(noTools.upstream);
  });

  it('whatever the network piece size, the outcome is the same', async () => {
    for (const size of [1, 5, 64, 100_000]) {
      const out = await run([chunk({ role: 'assistant', content: '' }), ...pieces(CALL), chunk({}, 'stop'), USAGE], { size });
      expect(out.toolCalls.map((t) => t.name), `size ${size}`).toEqual(['calculate']);
      const text = await run([...pieces('{"theme": "dark"}'), chunk({}, 'stop')], { size });
      expect(text.content, `size ${size}`).toBe('{"theme": "dark"}');
    }
  });
});
