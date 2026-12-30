/**
 * Engine adapters map engine replies to the outcome enum shared with InferenceLab, against scripted HTTP servers
 * (no real Ollama/llama-swap), and the status reader fails closed.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OllamaAdapter, LlamaSwapAdapter, classifyEngineFailure } from '../runtime/inference/engineAdapters';
import { InferenceLabStatusReader, measuredFootprint, measuredFootprintMiB, serverKvType, validateStatus } from '../runtime/inference/inferenceLabStatus';

let server: http.Server | undefined;
afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); server = undefined; });

async function serve(handler: (path: string, body: string) => { status: number; body: unknown }): Promise<string> {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const out = handler(req.url ?? '/', body);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe('classifyEngineFailure', () => {
  it.each([
    [{ status: 500, text: 'llama runner: CUDA error: out of memory' }, 'oom'],
    [{ status: 404, text: 'model "x" not found, try pulling it first' }, 'model_not_found'],
    [{ errorCode: 'ECONNREFUSED' }, 'engine_down'],
    [{ timedOut: true }, 'load_timeout'],
    [{ status: 400, text: 'the input length exceeds the context length' }, 'context_exceeded'],
    [{ status: 400, text: 'model does not support tools' }, 'unsupported'],
    [{ status: 502, text: 'upstream exited' }, 'engine_down'],
    [{ status: 503, text: 'busy' }, 'engine_down'],
    [{ text: 'fetch failed' }, 'engine_down'],
    // Build 326: the engine answered with an error it does not describe: it is up, not down.
    [{ status: 500, text: 'internal error' }, 'engine_error'],
    [{ status: 500 }, 'engine_error'],
    [{ status: 401, text: 'unauthorized' }, 'engine_error'],
  ] as const)('%j → %s', (input, outcome) => {
    expect(classifyEngineFailure(input)).toBe(outcome);
  });
});

describe('OllamaAdapter', () => {
  it('a load is ok only when /api/ps shows the whole model in VRAM', async () => {
    const url = await serve((p) => p === '/api/ps'
      ? { status: 200, body: { models: [{ name: 'gemma4:12b', size: 9_000_000_000, size_vram: 9_000_000_000, context_length: 32768 }] } }
      : { status: 200, body: {} });
    const r = await new OllamaAdapter(url).load('gemma4:12b', { numCtx: 32_768 });
    expect(r).toMatchObject({ outcome: 'ok', vramBytes: 9_000_000_000 });
  });

  it('a model that spilled into system memory is a partial offload, not a clean load', async () => {
    const url = await serve((p) => p === '/api/ps'
      ? { status: 200, body: { models: [{ name: 'big', size: 20_000_000_000, size_vram: 14_000_000_000 }] } }
      : { status: 200, body: {} });
    expect((await new OllamaAdapter(url).load('big', {})).outcome).toBe('partial_offload');
  });

  it('sends num_ctx with the load so Pandesh\'s next turn does not reload the model', async () => {
    let sent = '';
    const url = await serve((p, body) => { if (p === '/api/generate') sent = body; return p === '/api/ps' ? { status: 200, body: { models: [] } } : { status: 200, body: {} }; });
    await new OllamaAdapter(url).load('m', { numCtx: 32_768 });
    expect(JSON.parse(sent)).toMatchObject({ model: 'm', options: { num_ctx: 32_768 } });
  });

  it('OOM text from Ollama becomes oom', async () => {
    const url = await serve(() => ({ status: 500, body: { error: 'llama runner process has terminated: cudaMalloc failed: out of memory' } }));
    expect((await new OllamaAdapter(url).load('m', {})).outcome).toBe('oom');
  });

  it('a stopped Ollama is engine_down', async () => {
    expect((await new OllamaAdapter('http://127.0.0.1:9').load('m', { timeoutMs: 2_000 })).outcome).toBe('engine_down');
  });
});

describe('a model that takes long to start behind llama-swap', () => {
  /** A gateway whose chat call never answers; /running tells one state after the other, the last one for good. */
  const slow = async (states: string[]): Promise<{ url: string; asked: () => number }> => {
    let n = 0;
    server = http.createServer((req, res) => {
      if (req.url !== '/running') return; // the load call hangs
      const state = states[Math.min(n++, states.length - 1)]!;
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ running: state === 'none' ? [] : [{ model: 'big', state }] }));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, asked: () => n };
  };
  const adapter = (url: string, longestMs = 5_000) => new LlamaSwapAdapter(url, undefined, 'llama-swap', { longestMs, pollMs: 5 });
  it('is waited for while the gateway says that it is starting', async () => {
    const g = await slow(['starting', 'starting', 'starting', 'ready']);
    expect((await adapter(g.url).load('big', { timeoutMs: 50 })).outcome).toBe('ok'); expect(g.asked()).toBe(4);
  });
  it('is told when its program did not start, or needs longer than the longest start', async () => {
    const gone = await slow(['starting', 'none']); const r = await adapter(gone.url).load('big', { timeoutMs: 50 });
    expect(r).toMatchObject({ outcome: 'load_timeout', detail: expect.stringMatching(/did not start; another program may hold its port/) });
    server!.closeAllConnections(); server!.close();
    const ever = await slow(['starting']); const e = await adapter(ever.url, 120).load('big', { timeoutMs: 50 });
    expect(e).toMatchObject({ outcome: 'load_timeout', detail: expect.stringMatching(/still starting/) });
  });
  it('is not waited for after Stop', async () => {
    const g = await slow(['starting']); const stop = new AbortController(); setTimeout(() => stop.abort(), 80); const t = Date.now();
    expect((await adapter(g.url, 60_000).load('big', { timeoutMs: 40, signal: stop.signal })).outcome).not.toBe('ok'); expect(Date.now() - t).toBeLessThan(5_000);
  });
});

describe('LlamaSwapAdapter', () => {
  it('unload is verified against /running', async () => {
    let running = [{ model: 'llamacpp-gpu', state: 'ready' }];
    const url = await serve((p) => {
      if (p.startsWith('/api/models/unload/')) { running = []; return { status: 200, body: 'OK' }; }
      if (p === '/running') return { status: 200, body: { running } };
      return { status: 404, body: {} };
    });
    expect((await new LlamaSwapAdapter(url).unload('llamacpp-gpu')).outcome).toBe('ok');
  });

  it('a backend that never stops is unload_unverified', async () => {
    const url = await serve((p) => p === '/running' ? { status: 200, body: { running: [{ model: 'k', state: 'ready' }] } } : { status: 200, body: 'OK' });
    expect((await new LlamaSwapAdapter(url).unload('k')).outcome).toBe('unload_unverified');
  });
});

describe('InferenceLab status reader', () => {
  const good = { schema: 'inferencelab-status/1', checkedAt: 'x', engines: [], loadedModels: [], gpu: { totalMiB: 24576, usedMiB: 7000, freeMiB: 17576 }, externalVramMiB: 7000, footprints: { entries: [{ model_id: 'gemma4:12b', engine: 'ollama', ctx: 32768, peak_mib_above_baseline: 8581 }, { model_id: 'gemma4:12b', engine: 'ollama', ctx: 65536, peak_mib_above_baseline: 9474 }] }, loopbackOnly: true };

  it('fails closed on a missing script, a timeout, bad JSON, a wrong schema or a non-loopback engine', async () => {
    const reader = (stdout: string, extra: Partial<{ timedOut: boolean; exists: boolean }> = {}) => new InferenceLabStatusReader({ script: 's', exists: () => extra.exists ?? true, cacheMs: 0, run: async () => ({ code: 0, stdout, timedOut: extra.timedOut ?? false }) });
    expect((await reader('', { exists: false }).read()).ok).toBe(false);
    expect((await reader('', { timedOut: true }).read()).ok).toBe(false);
    expect((await reader('not json').read()).ok).toBe(false);
    expect((await reader(JSON.stringify({ ...good, schema: 'other/9' })).read()).ok).toBe(false);
    expect((await reader(JSON.stringify({ ...good, loopbackOnly: false })).read()).ok).toBe(false);
    expect((await reader(JSON.stringify(good)).read()).ok).toBe(true);
  });

  it('caches for 2 s and shares one in-flight run', async () => {
    let runs = 0;
    let now = 0;
    const r = new InferenceLabStatusReader({ script: 's', exists: () => true, now: () => now, run: async () => { runs += 1; return { code: 0, stdout: JSON.stringify(good), timedOut: false }; } });
    await Promise.all([r.read(), r.read()]);
    await r.read();
    expect(runs).toBe(1);
    now = 2_500;
    await r.read();
    expect(runs).toBe(2);
  });

  it('uses the smallest measured context that covers the request', () => {
    const s = validateStatus(good);
    if (!('status' in s)) throw new Error('bad fixture');
    expect(measuredFootprintMiB(s.status, 'gemma4:12b', 'ollama', 32_768)).toBe(8581);
    expect(measuredFootprintMiB(s.status, 'gemma4:12b', 'ollama', 40_000)).toBe(9474);
    expect(measuredFootprintMiB(s.status, 'gemma4:12b', 'ollama', 131_072)).toBeUndefined();
  });
});

describe('D1: footprint provenance', () => {
  const status = (entries: Array<{ ctx: number; kv_type?: string }>) => {
    const s = validateStatus({ schema: 'inferencelab-status/1', checkedAt: 'x', engines: [], loadedModels: [], gpu: { totalMiB: 24576, usedMiB: 7000, freeMiB: 1 }, externalVramMiB: 7000, loopbackOnly: true,
      footprints: { entries: entries.map((e) => ({ model_id: 'gemma4:26b-a4b-it-qat', engine: 'ollama', peak_mib_above_baseline: 16_186, ...e })) } });
    if (!('status' in s)) throw new Error('bad fixture');
    return s.status;
  };

  it('exact only for the same context and the server KV type', () => {
    expect(measuredFootprint(status([{ ctx: 32768, kv_type: 'q8_0' }]), 'gemma4:26b-a4b-it-qat', 'ollama', 32768, 'q8_0')).toEqual({ mib: 16_186, exact: true });
  });

  it('a covering but larger context is used, not exact', () => {
    expect(measuredFootprint(status([{ ctx: 65536, kv_type: 'q8_0' }]), 'gemma4:26b-a4b-it-qat', 'ollama', 32768, 'q8_0')).toEqual({ mib: 16_186, exact: false });
  });

  it('another KV type, or an unknown server KV type, is not exact', () => {
    expect(measuredFootprint(status([{ ctx: 32768, kv_type: 'f16' }]), 'gemma4:26b-a4b-it-qat', 'ollama', 32768, 'q8_0')?.exact).toBe(false);
    expect(measuredFootprint(status([{ ctx: 32768, kv_type: 'q8_0' }]), 'gemma4:26b-a4b-it-qat', 'ollama', 32768, undefined)?.exact).toBe(false);
  });

  it('server KV type: the status echo first, then the environment, else unknown', () => {
    const s = status([]);
    expect(serverKvType({ ...s, ollamaKvCacheType: 'q8_0' } as typeof s, {})).toBe('q8_0');
    expect(serverKvType(s, { OLLAMA_KV_CACHE_TYPE: 'q4_0' })).toBe('q4_0');
    expect(serverKvType(s, {})).toBeUndefined();
  });
});
