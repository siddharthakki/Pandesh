/**
 * Build 249: the model menu and Core agree. Every choice the menu offers is accepted by the turn-time check, and every
 * one it greys out is refused with the same code (the reviewer's parity requirement).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { checkModelChoice, listModelChoices, type ModelChoiceDeps } from '../runtime/modelChoices';
import { OpenAICompatibleAdapter, type EngineAdapter } from '../runtime/inference/engineAdapters';
import type { ModelFact, ModelSnapshot } from '../runtime/modelAwareness';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

const fact = (name: string, over: Partial<ModelFact> = {}): ModelFact => ({ name, capabilities: ['completion', 'tools'], canSee: false, canUseTools: true, isEmbedding: false, loaded: false, selected: false, fitsGpu: true, autoEligible: true, ...over });
const snapshot = (models: ModelFact[], available = true): ModelSnapshot => ({ at: new Date().toISOString(), available, selected: null, selectedKind: 'unknown', models } as ModelSnapshot);

let engine: ScriptedOpenAI;
beforeAll(async () => { engine = await startScriptedOpenAI(['qwen-3b', 'coder-7b'], () => ({ text: 'hi' })); });
afterAll(async () => { await engine.close(); });

function deps(over: Partial<ModelChoiceDeps> & { models?: ModelFact[]; available?: boolean; engines?: Record<string, EngineAdapter> } = {}): ModelChoiceDeps {
  const engines: Record<string, EngineAdapter> = over.engines ?? { swap: new OpenAICompatibleAdapter('swap', engine.url), down: new OpenAICompatibleAdapter('down', 'http://127.0.0.1:9') };
  return {
    snapshot: async () => snapshot(over.models ?? [fact('qwen3.8:27b-mtp-q4_K_M'), fact('nomic-embed-text:latest', { isEmbedding: true, capabilities: ['embedding'] }), fact('big:70b', { fitsGpu: false, autoEligible: false })], over.available ?? true),
    engine: (id) => engines[id],
    engineIds: () => ['ollama', ...Object.keys(engines)],
    labels: () => ({ ollama: { label: 'Ollama', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }, swap: { label: 'llama-swap', kind: 'llama-swap', baseUrl: engine.url }, down: { label: 'LocalAI', kind: 'openai', baseUrl: 'http://127.0.0.1:9' } }),
    problems: () => [],
    approved: ['qwen3.8:27b-mtp-q4_K_M'],
  };
}

describe('model choices', () => {
  it('lists every engine and model with Core\'s verdict', async () => {
    const c = await listModelChoices(deps());
    expect(c.auto.selectable).toBe(true);
    expect(c.engines.map((e) => [e.id, e.reachable, e.modelCount])).toEqual([['ollama', true, 3], ['swap', true, 2], ['down', false, 0]]);
    const byRef = new Map(c.choices.map((x) => [x.ref, x]));
    expect(byRef.get('qwen3.8:27b-mtp-q4_K_M')!.selectable).toBe(true);
    expect(byRef.get('nomic-embed-text:latest')).toMatchObject({ selectable: false, code: 'embedding_only' });
    expect(byRef.get('big:70b')).toMatchObject({ selectable: true, note: expect.stringMatching(/partly on the CPU/) });
    expect(byRef.get('swap#qwen-3b')).toMatchObject({ selectable: true, engine: 'swap', model: 'qwen-3b' });
  });

  it('Auto is unavailable when Ollama is down or no approved model is installed', async () => {
    expect((await listModelChoices(deps({ available: false }))).auto).toMatchObject({ selectable: false, code: 'auto_unavailable' });
    expect((await listModelChoices(deps({ models: [fact('other:7b')] }))).auto).toMatchObject({ selectable: false, reason: expect.stringMatching(/none of the approved models/) });
  });

  it('parity: every listed choice gets the same verdict from the turn-time check', async () => {
    const d = deps();
    const c = await listModelChoices(d);
    for (const choice of c.choices) {
      const verdict = await checkModelChoice(choice.ref, d);
      expect({ ref: choice.ref, selectable: verdict.selectable, code: verdict.code }).toEqual({ ref: choice.ref, selectable: choice.selectable, code: choice.code });
    }
  });

  it('refuses what the menu never offers, with the reason', async () => {
    const d = deps();
    expect(await checkModelChoice('nowhere#x', d)).toMatchObject({ selectable: false, code: 'engine_not_configured' });
    expect(await checkModelChoice('down#x', d)).toMatchObject({ selectable: false, code: 'engine_unreachable' });
    expect(await checkModelChoice('swap#not-there', d)).toMatchObject({ selectable: false, code: 'model_not_installed' });
  });

  // 2026-12-08: llama-swap answered in 2 ms but Core did not run for 3.1 s, the 3 s limit expired, and the turn was refused.
  it('one missed listing is not "the engine is not answering": the check tries once more', async () => {
    let calls = 0;
    const once = { id: 'swap', baseUrl: engine.url, listModelsOrNull: async () => (++calls === 1 ? null : ['qwen-3b']), listModels: async () => ['qwen-3b'], resident: async () => [] } as unknown as EngineAdapter;
    expect(await checkModelChoice('swap#qwen-3b', deps({ engines: { swap: once } }))).toMatchObject({ selectable: true });
    expect(calls).toBe(2);
    let never = 0;
    const down = { id: 'swap', baseUrl: engine.url, listModelsOrNull: async () => { never++; return null; }, listModels: async () => [], resident: async () => [] } as unknown as EngineAdapter;
    expect(await checkModelChoice('swap#qwen-3b', deps({ engines: { swap: down } }))).toMatchObject({ selectable: false, code: 'engine_unreachable' });
    expect(never).toBe(6); // asked twice, and twice again after each of two short pauses
  });

  it('an Ollama model is refused only on positive evidence (its list can lag a fresh pull)', async () => {
    expect(await checkModelChoice('just-pulled:1b', deps())).toEqual({ selectable: true });
    expect(await checkModelChoice('anything:1b', deps({ available: false }))).toEqual({ selectable: true });
  });
});
