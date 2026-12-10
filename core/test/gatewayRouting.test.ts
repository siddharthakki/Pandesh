/**
 * One inference gateway: native Ollama calls are answered by llama-swap and nothing falls back to another engine.
 * The gateway is a scripted stub; no network and no model is touched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { classifyGatewayRefusal, defaultOllamaUrl, gatewayModeEnabled, gatewayUrl, setGatewayProfile } from '../runtime/inference/gatewayConfig';
import { createGatewayFetch, sseToOllamaNdjson, toGatewayChatBody } from '../runtime/inference/gatewayOllamaCompat';
import { comfyUiBaseUrl, comfyUrl, submitComfyWorkflow } from '../runtime/comfyUiClient';

const GW = 'http://127.0.0.1:18090';
const ENV = { PANDESH_GATEWAY_MODE: 'on' } as Record<string, string>;

interface Seen { method: string; url: string; body?: any }
function stubGateway(handler: (req: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fn = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    let body: any;
    if (init?.body && typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    const req = { method: (init?.method ?? 'GET').toUpperCase(), url, body };
    seen.push(req);
    return handler(req);
  }) as unknown as typeof fetch;
  return { fn, seen };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
function sse(chunks: unknown[]): Response {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
async function frames(res: Response): Promise<any[]> {
  const out: any[] = [];
  for (const line of (await res.text()).split('\n')) if (line.trim()) out.push(JSON.parse(line));
  return out;
}
const noWait = async () => undefined;

describe('gateway mode configuration', () => {
  it('is off unless asked for and then changes no address', () => {
    expect(gatewayModeEnabled({})).toBe(false);
    expect(defaultOllamaUrl({})).toBe('http://127.0.0.1:11434');
    expect(defaultOllamaUrl({ KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9999/' })).toBe('http://127.0.0.1:9999');
  });
  it('points every local model address at the gateway, whatever the old setting says', () => {
    const env = { PANDESH_GATEWAY_MODE: 'on', KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:11434' };
    expect(gatewayModeEnabled(env)).toBe(true);
    expect(defaultOllamaUrl(env)).toBe(GW);
    expect(gatewayUrl({ PANDESH_GATEWAY_URL: 'http://127.0.0.1:19000/v1/' })).toBe('http://127.0.0.1:19000');
  });
});

describe('native Ollama calls answered by the gateway', () => {
  it('lists models, residency and version from the gateway; capabilities only when it states them', async () => {
    const gw = stubGateway((r) => {
      if (r.url.endsWith('/v1/models')) return json({ data: [{ id: 'ollama-gemma4-12b', capabilities: ['completion', 'tools'] }, { id: 'ollama-nomic-embed' }] });
      if (r.url.endsWith('/running')) return json({ running: [{ model: 'ollama-gemma4-12b', state: 'ready' }, { model: 'ollama-mimo', state: 'starting' }] });
      if (r.url.endsWith('/health')) return new Response('OK');
      return json({}, 404);
    });
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: noWait });
    expect((await (await f(`${GW}/api/tags`)).json() as any).models.map((m: any) => m.name)).toEqual(['ollama-gemma4-12b', 'ollama-nomic-embed']);
    // only ready models, and no size is invented
    const ps = await (await f(`${GW}/api/ps`)).json() as any;
    expect(ps.models).toEqual([{ name: 'ollama-gemma4-12b', model: 'ollama-gemma4-12b' }]);
    expect((await (await f(`${GW}/api/version`)).json() as any).version).toBe('gateway');
    const withCaps = await (await f(`${GW}/api/show`, { method: 'POST', body: JSON.stringify({ model: 'ollama-gemma4-12b' }) })).json() as any;
    expect(withCaps.capabilities).toEqual(['completion', 'tools']);
    const noCaps = await (await f(`${GW}/api/show`, { method: 'POST', body: JSON.stringify({ model: 'ollama-nomic-embed' }) })).json() as any;
    expect(noCaps.capabilities).toBeUndefined();
    expect((await f(`${GW}/api/show`, { method: 'POST', body: JSON.stringify({ model: 'nope' }) })).status).toBe(404);
  });

  it('streams a chat: content, thinking, a tool call in fragments and the usage, with no lifecycle fields sent', async () => {
    const gw = stubGateway(() => sse([
      { model: 'ollama-gemma4-12b', choices: [{ delta: { reasoning_content: 'hm' } }] },
      { model: 'ollama-gemma4-12b', choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } },
    ]));
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: noWait });
    const res = await f(`${GW}/api/chat`, { method: 'POST', body: JSON.stringify({
      model: 'ollama-gemma4-12b', stream: true, keep_alive: '30m', think: false, options: { num_ctx: 32768, num_predict: 200, temperature: 0.2 },
      messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'see', images: ['iVBORw0KGgo='] }, { role: 'tool', content: '[x] done' }],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
    }) });
    const out = await frames(res);
    expect(out.filter((f) => f.message?.thinking).map((f) => f.message.thinking).join('')).toBe('hm');
    expect(out.map((f) => f.message?.content ?? '').join('')).toBe('Hello');
    const tool = out.find((f) => f.message?.tool_calls);
    expect(tool.message.tool_calls[0].function).toEqual({ name: 'read_file', arguments: { path: 'a.txt' } });
    const done = out[out.length - 1];
    expect(done).toMatchObject({ done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 5 });

    const sent = gw.seen.find((s) => s.url.endsWith('/v1/chat/completions'))!.body;
    expect(sent.keep_alive).toBeUndefined();
    expect(sent.options).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain('num_ctx');
    expect(sent).toMatchObject({ stream: true, reasoning_effort: 'none', max_tokens: 200, temperature: 0.2, tool_choice: 'auto' });
    expect(sent.messages[1].content[1].image_url.url).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(sent.messages[2]).toEqual({ role: 'user', content: 'Tool observation:\n[x] done' });
  });

  it('answers a non-streaming chat with one message', async () => {
    const gw = stubGateway(() => json({ model: 'm', choices: [{ message: { content: 'hi' }, finish_reason: 'length' }], usage: { prompt_tokens: 1, completion_tokens: 2 } }));
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: noWait });
    const j = await (await f(`${GW}/api/chat`, { method: 'POST', body: JSON.stringify({ model: 'm', stream: false, messages: [{ role: 'user', content: 'x' }] }) })).json() as any;
    expect(j).toMatchObject({ done: true, done_reason: 'length', message: { content: 'hi' }, eval_count: 2 });
  });

  it('maps unload to the gateway and a bare generate to a one-token load', async () => {
    const gw = stubGateway((r) => (r.url.includes('/api/models/unload/') ? json({ status: 'ok' }) : json({ model: 'm', choices: [{ message: { content: 'k' }, finish_reason: 'length' }] })));
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: noWait });
    await f(`${GW}/api/generate`, { method: 'POST', body: JSON.stringify({ model: 'ollama-gemma4-12b', keep_alive: 0 }) });
    expect(gw.seen[0]).toMatchObject({ method: 'POST', url: `${GW}/api/models/unload/ollama-gemma4-12b` });
    const loaded = await (await f(`${GW}/api/generate`, { method: 'POST', body: JSON.stringify({ model: 'ollama-gemma4-12b', keep_alive: '30m', options: { num_ctx: 8192 } }) })).json() as any;
    expect(loaded).toMatchObject({ done: true, response: '' });
    expect(gw.seen[1].body.max_tokens).toBe(1);
    expect(JSON.stringify(gw.seen[1].body)).not.toContain('keep_alive');
  });

  it('refuses the old Ollama port: the gateway is the only way to a local model', async () => {
    const gw = stubGateway(() => json({}));
    const f = createGatewayFetch(gw.fn, { env: ENV });
    await expect(f('http://127.0.0.1:11434/api/tags')).rejects.toThrow(/gateway/);
    expect(gw.seen).toHaveLength(0);
    await f('http://127.0.0.1:5678/other');            // anything unrelated passes through
    expect(gw.seen).toHaveLength(1);
  });
});

describe('a gateway refusal is never answered by another engine', () => {
  const chatBody = JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'x' }] });

  it('waits while a runtime profile holds the model, then serves it', async () => {
    let chats = 0;
    const gw = stubGateway((r) => {
      if (r.url.endsWith('/api/profiles')) return json({ active: chats < 3 ? 'comfy-busy' : '' });
      chats += 1;
      return chats < 3 ? json({ error: 'model not found' }, 404) : sse([{ choices: [{ delta: { content: 'ok' } }] }]);
    });
    const waits: number[] = [];
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: async (ms) => { waits.push(ms); }, holdWaitMs: 3_000, holdRetries: 20 });
    const out = await frames(await f(`${GW}/api/chat`, { method: 'POST', body: chatBody }));
    expect(out.map((x) => x.message?.content ?? '').join('')).toBe('ok');
    expect(waits).toEqual([3_000, 3_000]);
  });

  it('gives up after the bounded wait with a hold message, and sends nothing anywhere else', async () => {
    const gw = stubGateway((r) => (r.url.endsWith('/api/profiles') ? json({ active: 'gpu-hold' }) : json({ error: 'no' }, 404)));
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: noWait, holdRetries: 3, holdWaitMs: 3_000 });
    const res = await f(`${GW}/api/chat`, { method: 'POST', body: chatBody });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).toMatch(/gateway_hold.*gpu-hold.*another engine or the cloud/);
    expect(new Set(gw.seen.map((s) => new URL(s.url).origin))).toEqual(new Set([GW]));
    expect(gw.seen.filter((s) => s.url.endsWith('/v1/chat/completions'))).toHaveLength(4);
  });

  it('a 404 with no profile is a missing model: reported at once, no waiting', async () => {
    const gw = stubGateway((r) => (r.url.endsWith('/api/profiles') ? json({ active: '' }) : json({ error: 'model not found' }, 404)));
    const waits: number[] = [];
    const f = createGatewayFetch(gw.fn, { env: ENV, sleep: async (ms) => { waits.push(ms); } });
    const res = await f(`${GW}/api/chat`, { method: 'POST', body: chatBody });
    expect(res.status).toBe(404);
    expect(waits).toEqual([]);
    expect(await classifyGatewayRefusal(404, { env: ENV, fetchFn: gw.fn })).toEqual({ kind: 'missing' });
  });

  it('classifies a busy gateway as queued and an unreadable profile as missing, never as a reason to switch', async () => {
    expect(await classifyGatewayRefusal(503, { env: ENV })).toEqual({ kind: 'queued' });
    const down = stubGateway(() => { throw new Error('ECONNREFUSED'); });
    expect(await classifyGatewayRefusal(404, { env: ENV, fetchFn: down.fn })).toEqual({ kind: 'missing' });
  });
});

describe('request and stream translation helpers', () => {
  it('omits lifecycle fields and keeps sampling', () => {
    const b = toGatewayChatBody({ model: 'm', messages: [{ role: 'user', content: 'x' }], options: { num_ctx: 4096, seed: 7 }, think: true });
    expect(b).toEqual({ model: 'm', messages: [{ role: 'user', content: 'x' }], stream: true, stream_options: { include_usage: true }, seed: 7 });
  });
  it('keeps a half-finished tool call out of the result', async () => {
    const body = new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n').body!;
    const out = await frames(new Response(sseToOllamaNdjson(body, 'm')));
    expect(out.some((f) => f.message?.tool_calls)).toBe(false);
    expect(out[out.length - 1].done).toBe(true);
  });
});

describe('ComfyUI behind the gateway', () => {
  const saved = { mode: process.env.PANDESH_GATEWAY_MODE, url: process.env.PANDESH_GATEWAY_URL };
  afterEach(() => {
    if (saved.mode === undefined) delete process.env.PANDESH_GATEWAY_MODE; else process.env.PANDESH_GATEWAY_MODE = saved.mode;
    if (saved.url === undefined) delete process.env.PANDESH_GATEWAY_URL; else process.env.PANDESH_GATEWAY_URL = saved.url;
  });

  it('keeps the /comfyui prefix in gateway mode and the plain address otherwise', () => {
    expect(comfyUiBaseUrl()).toBe('http://127.0.0.1:8188');
    process.env.PANDESH_GATEWAY_MODE = 'on';
    expect(comfyUiBaseUrl()).toBe(`${GW}/comfyui`);
    expect(comfyUrl('/prompt', comfyUiBaseUrl()).toString()).toBe(`${GW}/comfyui/prompt`);
    expect(comfyUrl('/history/abc', comfyUiBaseUrl()).toString()).toBe(`${GW}/comfyui/history/abc`);
  });

  it('reserves the GPU (comfy-busy) before the job is submitted', async () => {
    process.env.PANDESH_GATEWAY_MODE = 'on';
    const gw = stubGateway((r) => (r.url.endsWith('/api/profiles/active') ? json({}) : json({ prompt_id: 'p1' })));
    const id = await submitComfyWorkflow({ '1': {} }, { fetchImpl: gw.fn });
    expect(id).toBe('p1');
    expect(gw.seen.map((s) => `${s.method} ${s.url}`)).toEqual([`PUT ${GW}/api/profiles/active`, `POST ${GW}/comfyui/prompt`]);
    expect(gw.seen[0].body).toEqual({ name: 'comfy-busy' });
  });

  it('submits nothing when the gateway refuses the reservation (an LLM request would kill the job)', async () => {
    process.env.PANDESH_GATEWAY_MODE = 'on';
    const gw = stubGateway((r) => (r.url.endsWith('/api/profiles/active') ? json({ error: 'no such profile' }, 400) : json({ prompt_id: 'p1' })));
    await expect(submitComfyWorkflow({ '1': {} }, { fetchImpl: gw.fn })).rejects.toThrow(/could not be reserved/);
    expect(gw.seen.some((s) => s.url.includes('/comfyui/prompt'))).toBe(false);
  });

  it('setGatewayProfile reports a refusal as false', async () => {
    const gw = stubGateway(() => json({}, 500));
    expect(await setGatewayProfile('comfy-busy', { env: ENV, fetchFn: gw.fn })).toBe(false);
  });
});
