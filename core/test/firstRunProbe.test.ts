/** First-run setup probe: fakes only (no engines, no GPU query, no disk). */
import { describe, it, expect } from 'vitest';
import { probeSetupReadiness, type ProbeDeps, setupRank } from '../runtime/setup/firstRunProbe';
import type { ModelChoices } from '../runtime/modelChoices';
import type { EngineConfigEntry } from '../runtime/inference/engineRegistry';

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const GB = 1024 ** 3;

/** A fake fetch: url -> body; any other url refuses; urls in `hang` never answer (and ignore the abort signal). */
function fakeFetch(routes: Record<string, unknown>, hang: string[] = []): typeof fetch {
  return (async (url: string) => {
    if (hang.some((h) => String(url).startsWith(h))) return new Promise(() => undefined);
    if (url in routes) return json(routes[url]);
    throw new Error('ECONNREFUSED');
  }) as unknown as typeof fetch;
}
const OLLAMA = { 'http://127.0.0.1:11434/api/version': { version: '0.9' }, 'http://127.0.0.1:11434/api/tags': { models: [{ name: 'qwen3:4b' }, { name: 'nomic-embed-text:latest' }] } };
const choices = (over: Partial<ModelChoices> = {}): ModelChoices => ({ at: '', auto: { selectable: false }, engines: [], choices: [], problems: [], ...over });
const ollamaChoices = choices({
  auto: { selectable: true }, engines: [{ id: 'ollama', label: 'Ollama', kind: 'ollama', baseUrl: '', reachable: true, modelCount: 2, loaded: [] }],
  choices: [{ ref: 'qwen3:4b', engine: 'ollama', model: 'qwen3:4b', selectable: true }, { ref: 'nomic-embed-text:latest', engine: 'ollama', model: 'nomic-embed-text:latest', selectable: false, code: 'embedding_only' }],
});
const builtin: EngineConfigEntry[] = [
  { id: 'ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', label: 'Ollama', source: 'builtin' },
  { id: 'llama-swap', kind: 'llama-swap', baseUrl: 'http://127.0.0.1:18090', label: 'llama-swap', source: 'builtin' },
];
const nvidia = { name: 'NVIDIA GeForce RTX 4090', totalVramMb: 24576, freeVramMb: 20000 };

function deps(over: Partial<ProbeDeps> = {}): ProbeDeps {
  return {
    fetch: fakeFetch({}), gpu: async () => null, displayAdapters: async () => [], disk: async () => 200 * GB,
    modelChoices: async () => choices(), registryEntries: () => builtin, driverFound: () => true,
    ramTotalMb: () => 32768, ramFreeMb: () => 16384, cpuCores: () => 16, platform: 'win32', timeoutMs: 200, ...over,
  };
}

describe('probeSetupReadiness', () => {
  it('no engines: not ready, one blocker, CPU-only is not an error', async () => {
    const r = await probeSetupReadiness({ workspaceFolder: __dirname, selectedModel: null }, deps({ displayAdapters: async () => ['Intel(R) UHD Graphics'] }));
    expect(r.engines.every((e) => !e.reachable)).toBe(true);
    expect(r.verdict).toBe('not_ready');
    expect(r.items.filter((i) => i.severity === 'blocker').map((i) => [i.id, i.fix])).toEqual([['no_engine_running', 'start_engine']]);
    expect(r.hardware).toMatchObject({ cpuOnly: true, cpuLogicalCores: 16, gpu: { vendor: 'intel', name: 'Intel(R) UHD Graphics', vramMb: null } });
  });

  it('a PC with nothing registered and nothing running says "get an engine"', async () => {
    const r = await probeSetupReadiness({}, deps({ registryEntries: () => [] }));
    expect(r.items.find((i) => i.severity === 'blocker')).toMatchObject({ id: 'no_engine_running', fix: 'get_engine' });
  });

  it('Ollama only, model chosen: ready except advice', async () => {
    const r = await probeSetupReadiness({ selectedModel: 'qwen3:4b', workspaceFolder: __dirname, voice: 'ready' }, deps({ fetch: fakeFetch(OLLAMA), gpu: async () => nvidia, modelChoices: async () => ollamaChoices }));
    const ollama = r.engines.find((e) => e.id === 'ollama')!;
    expect(ollama).toMatchObject({ reachable: true, registered: true, models: ['qwen3:4b', 'nomic-embed-text:latest'] });
    expect(r.usableModels.map((m) => m.ref)).toEqual(['qwen3:4b']);
    expect(r.model).toEqual({ selected: 'qwen3:4b', usable: true, auto: false });
    expect(r.hardware).toMatchObject({ cpuOnly: false, gpu: { vendor: 'nvidia', vramMb: 24576 } });
    expect(r.verdict).toBe('ready');
    expect(r.items).toEqual([]);
  });

  it('usable models but none chosen is a blocker with the choose_model fix; Auto counts when Core allows it', async () => {
    const none = await probeSetupReadiness({ selectedModel: null, workspaceFolder: __dirname }, deps({ fetch: fakeFetch(OLLAMA), modelChoices: async () => ollamaChoices }));
    expect(none.items.find((i) => i.severity === 'blocker')).toMatchObject({ id: 'no_model_selected', fix: 'choose_model' });
    const auto = await probeSetupReadiness({ selectedModel: '__auto__', workspaceFolder: __dirname }, deps({ fetch: fakeFetch(OLLAMA), modelChoices: async () => ollamaChoices }));
    expect(auto.model).toEqual({ selected: '__auto__', usable: true, auto: true });
  });

  it('llama-swap only (registered): its models are offered with the engine ref', async () => {
    const swap = choices({ engines: [{ id: 'llama-swap', label: 'llama-swap', kind: 'llama-swap', baseUrl: '', reachable: true, modelCount: 1, loaded: [] }], choices: [{ ref: 'llama-swap#qwen4', engine: 'llama-swap', model: 'qwen4', selectable: true }] });
    const r = await probeSetupReadiness({ workspaceFolder: __dirname }, deps({ fetch: fakeFetch({ 'http://127.0.0.1:18090/v1/models': { data: [{ id: 'qwen4' }] } }), modelChoices: async () => swap }));
    expect(r.engines.find((e) => e.id === 'llama-swap')).toMatchObject({ reachable: true, registered: true, models: ['qwen4'] });
    expect(r.usableModels).toEqual([{ ref: 'llama-swap#qwen4', engine: 'llama-swap', engineLabel: 'llama-swap', model: 'qwen4' }]);
  });

  it('several engines at once, with llama.cpp answering only /props and a configured extra engine', async () => {
    const extra: EngineConfigEntry = { id: 'localai', kind: 'openai', baseUrl: 'http://127.0.0.1:18082', label: 'LocalAI', source: 'file' };
    const r = await probeSetupReadiness({}, deps({
      registryEntries: () => [...builtin, extra],
      fetch: fakeFetch({
        ...OLLAMA,
        'http://127.0.0.1:1234/v1/models': { data: [{ id: 'phi-3' }] },
        'http://127.0.0.1:8080/props': { model_alias: 'tiny.gguf' },
        'http://127.0.0.1:18082/v1/models': { data: [{ id: 'm1' }, { id: 'm2' }] },
      }),
    }));
    const by = new Map(r.engines.map((e) => [e.id, e]));
    expect(by.get('lm-studio')).toMatchObject({ reachable: true, registered: false, models: ['phi-3'] });
    expect(by.get('llama-cpp')).toMatchObject({ reachable: true, models: ['tiny.gguf'] });
    expect(by.get('localai')).toMatchObject({ reachable: true, registered: true, models: ['m1', 'm2'] });
    expect(by.get('vllm')!.reachable).toBe(false);
    expect(by.get('jan')!.reachable).toBe(false);
    expect(r.engines.filter((e) => e.reachable)).toHaveLength(4);
  });

  it('an engine that is running but not registered is reported as "not connected", not as missing', async () => {
    const r = await probeSetupReadiness({ workspaceFolder: __dirname }, deps({ fetch: fakeFetch({ 'http://127.0.0.1:1234/v1/models': { data: [{ id: 'phi-3' }] } }) }));
    expect(r.items.find((i) => i.severity === 'blocker')).toMatchObject({ id: 'engine_not_connected', fix: 'connect_engine' });
  });

  it('an engine that has no model gives the choose_model fix', async () => {
    const r = await probeSetupReadiness({ workspaceFolder: __dirname }, deps({ fetch: fakeFetch({ 'http://127.0.0.1:11434/api/version': {}, 'http://127.0.0.1:11434/api/tags': { models: [] } }) }));
    expect(r.items.find((i) => i.severity === 'blocker')).toMatchObject({ id: 'no_model', fix: 'choose_model' });
  });

  it('a hung engine, a hung GPU query and a hung disk read are bounded and never an error', async () => {
    const never = () => new Promise<never>(() => undefined);
    const t0 = Date.now();
    const r = await probeSetupReadiness({ workspaceFolder: __dirname }, deps({
      fetch: fakeFetch({}, ['http://127.0.0.1:11434']), gpu: never, displayAdapters: never, disk: never, modelChoices: never, timeoutMs: 100,
    }));
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.engines.find((e) => e.id === 'ollama')).toMatchObject({ reachable: false, timedOut: true });
    expect(r.hardware.diskFreeBytes).toBeNull();
    expect(r.hardware.gpu.vendor).toBe('unknown');
    expect(r.verdict).toBe('not_ready');
  });

  it('advice items: no workspace, low disk, no computer control, voice missing; verdict partially_ready when a model works', async () => {
    const r = await probeSetupReadiness({ selectedModel: 'qwen3:4b', workspaceFolder: null, voice: 'missing' }, deps({
      fetch: fakeFetch(OLLAMA), modelChoices: async () => ollamaChoices, disk: async () => 2 * GB, driverFound: () => false,
    }));
    expect(r.verdict).toBe('partially_ready');
    expect(r.items.map((i) => [i.id, i.fix])).toEqual([
      ['no_workspace', 'pick_workspace'], ['low_disk', 'free_disk'], ['no_computer_control', 'set_up_computer_control'], ['no_voice', 'set_up_voice'],
    ]);
    expect(r.items.every((i) => i.severity === 'advice')).toBe(true);
  });

  it('a workspace folder that no longer exists is reported as missing', async () => {
    const r = await probeSetupReadiness({ workspaceFolder: 'Z:\\definitely\\not\\here' }, deps());
    expect(r.workspace.exists).toBe(false);
    expect(r.items.some((i) => i.id === 'no_workspace')).toBe(true);
  });

  it('the plain-language items avoid internal jargon', async () => {
    const r = await probeSetupReadiness({ voice: 'missing' }, deps({ driverFound: () => false }));
    for (const i of r.items) expect(`${i.title} ${i.detail}`).not.toMatch(/\bCore\b|worker|ollama pull/i);
  });
});

it('setup takes the model that is in memory, and a mini or code-only one last', () => {
  const order = (loaded: string | null) => ['a-mini', 'b-coder-3b', 'c-coder-30b', 'd-27b', 'e-35b-a3b'].map((model) => ({ model, loaded: model === loaded })).sort((a, b) => setupRank(a) - setupRank(b)).map((m) => m.model);
  expect(order('e-35b-a3b')[0]).toBe('e-35b-a3b'); expect(order(null)).toEqual(['d-27b', 'e-35b-a3b', 'c-coder-30b', 'a-mini', 'b-coder-3b']);
  expect(setupRank({ model: 'd-27b', canUseTools: false })).toBeGreaterThan(setupRank({ model: 'a-mini' }));
});
