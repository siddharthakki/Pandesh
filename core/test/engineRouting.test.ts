/**
 * Build 252: Auto may pick a qualified model on another local engine. Admission is measured (>=5 samples, >=80% pass),
 * the resident model wins, and a load is made only for long tasks to a model measured faster than Auto's own pick.
 */
import { describe, expect, it } from 'vitest';
import { chooseEngineRoute, engineQualifiedFor, isEngineRef } from '../domain/engineRouting';
import { AUTO_FALLBACK_MODEL, AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, routeModel } from '../domain/modelRouting';
import { engineRoutingInputFor } from '../runtime/routing/engineRoutingInput';
import { freePandeshModelsOnOtherEngines } from '../runtime/inference/engineHandover';
import { engineContextHint } from '../runtime/piAgentEngine';
import { estimateTaskProfile } from '../runtime/routing/taskProfile';
import { MODEL_CAPABILITIES, type ClassEvidence, type ModelCapabilityEntry } from '../shared/modelCapabilities';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';

const REF = 'llama-swap#ninfer-qwen38-27b';
const prov = { source: 'qualification:test', date: '2026-12-02', conditions: 'test' };
const ev = (passCount: number, sampleCount: number): ClassEvidence => ({ passCount, sampleCount, scenarioCount: sampleCount, provenance: prov });

function engineEntry(over: Partial<ModelCapabilityEntry> = {}): ModelCapabilityEntry {
  return {
    model: REF,
    engine: 'llama-swap',
    paramsB: 27,
    vision: false,
    tools: true,
    maxContextTokens: 32_768,
    footprints: [],
    latency: { ttftMs: 200, tokPerS: 210, loadMs: 20_000, provenance: prov },
    complexPrior: { fit: 'comfortable', provenance: prov },
    classes: { build: ev(5, 5), multi_step: ev(4, 5), chat: ev(5, 5) },
    notes: [],
    ...over,
  };
}
const table = (entry = engineEntry()) => [...MODEL_CAPABILITIES, entry];

const BUILD_TEXT = 'Build a small Python script in this repo that parses the CSV logs, add unit tests, and run them until they pass.';
const CHAT_TEXT = 'hey, how are you today?';

describe('Build 252: engine route choice', () => {
  it('recognises engine refs', () => {
    expect(isEngineRef(REF)).toBe(true);
    expect(isEngineRef(AUTO_PRIMARY_MODEL)).toBe(false);
    expect(isEngineRef('#x')).toBe(false);
    expect(isEngineRef('llama-swap#')).toBe(false);
  });

  it('admits only measured evidence: >=5 samples and >=80% verified', () => {
    const e = engineEntry({ classes: { build: ev(4, 4), multi_step: ev(4, 5), lookup: ev(3, 5) } });
    expect(engineQualifiedFor(e, 'build')).toBe(false); // 4 samples
    expect(engineQualifiedFor(e, 'multi_step')).toBe(true); // 80%
    expect(engineQualifiedFor(e, 'lookup')).toBe(false); // 60%
    expect(engineQualifiedFor(e, 'chat')).toBe(false); // none
  });

  it('as shipped (no engine evidence in the table) never picks an engine model', () => {
    expect(chooseEngineRoute({ taskClass: 'build', needsVision: false, baseline: AUTO_PRIMARY_MODEL, engines: { available: [REF], resident: [REF] } })).toBeNull();
  });

  it('a long task loads a qualified, faster engine model', () => {
    const c = chooseEngineRoute({ taskClass: 'build', needsVision: false, baseline: AUTO_PRIMARY_MODEL, engines: { available: [REF], resident: [] }, table: table() });
    expect(c).toMatchObject({ model: REF, switches: true });
    expect(c!.why).toMatch(/5\/5 verified/);
  });

  it('a short task never forces a load, but uses the engine model when it is already resident', () => {
    expect(chooseEngineRoute({ taskClass: 'chat', needsVision: false, baseline: AUTO_PRIMARY_MODEL, engines: { available: [REF], resident: [] }, table: table() })).toBeNull();
    expect(chooseEngineRoute({ taskClass: 'chat', needsVision: false, baseline: AUTO_PRIMARY_MODEL, engines: { available: [REF], resident: [REF] }, table: table() })).toMatchObject({ model: REF, switches: false });
  });

  it('never picks an engine that is down, an unqualified class, a slower model or a non-vision model for pictures', () => {
    const base = { taskClass: 'build' as const, needsVision: false, baseline: AUTO_PRIMARY_MODEL, table: table() };
    expect(chooseEngineRoute({ ...base, engines: { available: [], resident: [] } })).toBeNull();
    expect(chooseEngineRoute({ ...base, taskClass: 'lookup', engines: { available: [REF], resident: [REF] } })).toBeNull();
    expect(chooseEngineRoute({ ...base, needsVision: true, engines: { available: [REF], resident: [REF] } })).toBeNull();
    const slow = table(engineEntry({ latency: { ttftMs: 200, tokPerS: 50, loadMs: 20_000, provenance: prov } }));
    expect(chooseEngineRoute({ ...base, table: slow, engines: { available: [REF], resident: [] } })).toBeNull();
  });
});

describe('Build 252: routeModel with engines', () => {
  const catalog = { reachable: true, models: [AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL] };

  it('the task texts classify as intended', () => {
    expect(estimateTaskProfile({ text: BUILD_TEXT, mode: 'karke_dikha' }).taskClass).toBe('build');
    expect(estimateTaskProfile({ text: CHAT_TEXT, mode: 'baat_kar' }).taskClass).toBe('chat');
  });

  it('routes a build task to the qualified engine model, recovering on the whole Ollama chain', () => {
    const r = routeModel('karke_dikha', undefined, catalog, {
      measured: { mode: 'off', task: { text: BUILD_TEXT } },
      engines: { available: [REF], resident: [] },
      engineTable: table(),
    });
    expect(r.selectedModel).toBe(REF);
    expect(r.selectedProvider).toBe('ollama');
    expect(r.selectionReason).toMatch(/^Cross-engine routing: /);
    expect(r.escalationCandidates.map((c) => c.model)).toEqual([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL]);
  });

  it('keeps the Ollama choice without engines, without evidence, or for a chat with nothing loaded', () => {
    expect(routeModel('karke_dikha', undefined, catalog, { measured: { mode: 'off', task: { text: BUILD_TEXT } } }).selectedModel).toBe(AUTO_PRIMARY_MODEL);
    expect(routeModel('karke_dikha', undefined, catalog, { measured: { mode: 'off', task: { text: BUILD_TEXT } }, engines: { available: [REF], resident: [REF] } }).selectedModel).toBe(AUTO_PRIMARY_MODEL);
    expect(routeModel('baat_kar', undefined, catalog, { measured: { mode: 'off', task: { text: CHAT_TEXT } }, engines: { available: [REF], resident: [] }, engineTable: table() }).selectedModel).toBe(AUTO_PRIMARY_MODEL);
  });
});

describe('Build 252: engine routing input', () => {
  const adapter = (models: string[] | null, resident: string[] | undefined, delayMs = 0): EngineAdapter => ({
    listModelsOrNull: () => new Promise((r) => setTimeout(() => r(models), delayMs)),
    resident: async () => resident?.map((model) => ({ model })),
  }) as unknown as EngineAdapter;

  it('asks no engine while the table has no engine models', async () => {
    let asked = 0;
    await expect(engineRoutingInputFor({ engine: () => { asked++; return adapter([], []); } })).resolves.toBeUndefined();
    expect(asked).toBe(0);
  });

  it('lists the engine models as refs, and an engine that is slow or down offers nothing', async () => {
    const fast = await engineRoutingInputFor({ engine: (id) => (id === 'llama-swap' ? adapter(['ninfer-qwen38-27b'], ['ninfer-qwen38-27b']) : undefined), table: table() });
    expect(fast).toEqual({ available: [REF], resident: [REF] });
    const slow = await engineRoutingInputFor({ engine: () => adapter(['ninfer-qwen38-27b'], [], 500), table: table(), deadlineMs: 50 });
    expect(slow).toEqual({ available: [], resident: [] });
    const down = await engineRoutingInputFor({ engine: () => adapter(null, undefined), table: table() });
    expect(down).toEqual({ available: [], resident: [] });
  });
});

describe('Build 252: engine handover (one GPU, several engines)', () => {
  const engines = () => {
    const unloaded: string[] = [];
    const make = (id: string, resident: string[]): EngineAdapter => ({
      id,
      resident: async () => resident.map((model) => ({ model })),
      unload: async (model: string) => { unloaded.push(`${id}:${model}`); return { outcome: 'ok', latencyMs: 1 }; },
    }) as unknown as EngineAdapter;
    const map: Record<string, EngineAdapter> = {
      ollama: make('ollama', [AUTO_PRIMARY_MODEL, 'hf.co/someone/owner-experiment:Q4_K_M']),
      'llama-swap': make('llama-swap', ['ninfer-qwen38-27b', 'owner-other-key']),
    };
    return { unloaded, engine: (id: string) => map[id] };
  };

  it('before an engine load, unloads only Ollama models Pandesh loaded (never the owner\'s own experiment)', async () => {
    const e = engines();
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: 'llama-swap', engine: e.engine, otherAttemptsRunning: false, ownRefs: [AUTO_PRIMARY_MODEL] });
    expect(r.unloaded).toEqual([AUTO_PRIMARY_MODEL]);
    expect(e.unloaded).toEqual([`ollama:${AUTO_PRIMARY_MODEL}`]);
  });

  it('before an Ollama load, unloads only engine models Pandesh loaded', async () => {
    const e = engines();
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', engine: e.engine, otherAttemptsRunning: false, ownRefs: [REF] });
    expect(r.unloaded).toEqual([REF]);
    expect(e.unloaded).toEqual(['llama-swap:ninfer-qwen38-27b']);
  });

  it('touches nothing while another attempt runs, and nothing Pandesh did not load', async () => {
    const busy = engines();
    await freePandeshModelsOnOtherEngines({ targetEngine: 'llama-swap', engine: busy.engine, otherAttemptsRunning: true, ownRefs: [AUTO_PRIMARY_MODEL, REF] });
    expect(busy.unloaded).toEqual([]);
    const shipped = engines();
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', engine: shipped.engine, otherAttemptsRunning: false });
    expect(shipped.unloaded).toEqual([]);
  });

  // 2026-12-08: with the 27B resident and idle, Ollama never made room for the 26B chat model; every load timed out at 180 s.
  it('Build 304: before an Ollama load of a model that is not resident, Pandesh\'s other Ollama models are unloaded', async () => {
    const unloaded: string[] = [];
    const ollama = { id: 'ollama', resident: async () => [{ model: AUTO_RETAINED_MODEL }, { model: 'hf.co/someone/owner-experiment:Q4_K_M' }], unload: async (model: string) => { unloaded.push(model); return { outcome: 'ok', latencyMs: 1 }; } } as unknown as EngineAdapter;
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: AUTO_PRIMARY_MODEL, engine: (id) => (id === 'ollama' ? ollama : undefined), otherAttemptsRunning: false, ownRefs: [AUTO_RETAINED_MODEL] });
    expect(unloaded).toEqual([AUTO_RETAINED_MODEL]); // never the owner's own experiment
    expect(r.unloaded).toEqual([AUTO_RETAINED_MODEL]);
  });

  it('Build 304: nothing is unloaded when the model is already resident, while another attempt runs, or when Ollama does not answer', async () => {
    const unloaded: string[] = [];
    const make = (resident: string[] | undefined) => ({ id: 'ollama', resident: async () => resident?.map((model) => ({ model })), unload: async (model: string) => { unloaded.push(model); return { outcome: 'ok', latencyMs: 1 }; } }) as unknown as EngineAdapter;
    const both = make([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL]);
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: AUTO_PRIMARY_MODEL, engine: () => both, otherAttemptsRunning: false, ownRefs: [AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL] });
    const other = make([AUTO_RETAINED_MODEL]);
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: AUTO_PRIMARY_MODEL, engine: () => other, otherAttemptsRunning: true, ownRefs: [AUTO_RETAINED_MODEL] });
    const down = make(undefined);
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: AUTO_PRIMARY_MODEL, engine: () => down, otherAttemptsRunning: false, ownRefs: [AUTO_RETAINED_MODEL] });
    expect(unloaded).toEqual([]);
  });

  // 2026-12-14: OpenCode loaded gemma4:12b on the shared Ollama; every Pandesh turn unloaded it (engine_handover
  // "unloaded":["gemma4:12b"]) because the name is on Pandesh's approved list. A name is not ownership.
  it('U-07: an approved or table model that another program loaded is never unloaded', async () => {
    const unloaded: string[] = [];
    const make = (id: string, resident: string[]) => ({ id, resident: async () => resident.map((model) => ({ model })), unload: async (model: string) => { unloaded.push(`${id}:${model}`); return { outcome: 'ok', latencyMs: 1 }; } }) as unknown as EngineAdapter;
    const map: Record<string, EngineAdapter> = { ollama: make('ollama', [AUTO_RETAINED_MODEL, AUTO_PRIMARY_MODEL]), 'llama-swap': make('llama-swap', ['ninfer-qwen38-27b']) };
    for (const targetEngine of ['llama-swap', 'ollama', '__creative__']) {
      await freePandeshModelsOnOtherEngines({ targetEngine, targetModel: targetEngine === 'ollama' ? 'gemma-next:9b' : undefined, engine: (id) => map[id], otherAttemptsRunning: false, ownRefs: [] });
    }
    expect(unloaded).toEqual([]);
    // Pandesh's own model next to it is still made room for; the other program's model stays.
    await freePandeshModelsOnOtherEngines({ targetEngine: 'llama-swap', engine: (id) => map[id], otherAttemptsRunning: false, ownRefs: [AUTO_PRIMARY_MODEL] });
    expect(unloaded).toEqual([`ollama:${AUTO_PRIMARY_MODEL}`]);
  });
});

describe('Build 252: engine context hint uses the real numbers', () => {
  it('names the window, the need and a size that fits (production 2026-12-02: 20271 > 16384)', () => {
    const h = engineContextHint('llamacpp-gpu-inkling-2-mini', 'llama-swap', 'request (20271 tokens) exceeds the available context size (16384 tokens), try increasing it');
    expect(h).toMatch(/16384-token context window/);
    expect(h).toMatch(/needed 20271 tokens/);
    expect(h).toMatch(/-c 32768/);
    expect(h).not.toMatch(/16384 or more/);
  });
  it('stays generic when the engine gives no numbers', () => {
    expect(engineContextHint('m', 'e', 'context length exceeded')).toMatch(/larger context/);
  });
});
