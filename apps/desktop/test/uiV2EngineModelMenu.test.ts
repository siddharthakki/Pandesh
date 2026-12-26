/** Build 249: the model menu is built from Core's choices, so it never offers a model Core would refuse. */
import { describe, expect, it } from 'vitest';
import { AUTO_MODEL, isCloudValue, localEngineGroups, localEngineName, modelMenu, type ModelSnapshot } from '../renderer-v2/src/composerModel';

const choices = (over: Partial<NonNullable<ModelSnapshot['modelChoices']>> = {}): NonNullable<ModelSnapshot['modelChoices']> => ({
  auto: { selectable: true },
  engines: [{ id: 'ollama', label: 'Ollama', reachable: true, modelCount: 3 }, { id: 'llama-swap', label: 'llama-swap', reachable: true, modelCount: 1 }],
  choices: [
    { ref: 'qwen3.8:27b-mtp-q4_K_M', engine: 'ollama', model: 'qwen3.8:27b-mtp-q4_K_M', selectable: true },
    { ref: 'nomic-embed-text:latest', engine: 'ollama', model: 'nomic-embed-text:latest', selectable: false, reason: 'nomic-embed-text:latest is an embedding model: it turns text into vectors and cannot chat' },
    { ref: 'big:70b', engine: 'ollama', model: 'big:70b', selectable: true, note: 'larger than the GPU: runs partly on the CPU, slower' },
    { ref: 'llama-swap#llamacpp-gpu-qwen2.5-coder-3b', engine: 'llama-swap', model: 'llamacpp-gpu-qwen2.5-coder-3b', selectable: true },
  ],
  ...over,
});

describe('model menu from Core\'s choices', () => {
  it('greys out what Core refuses, with the reason, and offers the rest', () => {
    const menu = modelMenu({ model: null, modelIsAuto: true, installedModels: ['ignored-when-core-answers'], modelChoices: choices() });
    const byValue = new Map(menu.options.map((o) => [o.value, o]));
    expect(byValue.has('ignored-when-core-answers')).toBe(false);
    expect(byValue.get('qwen3.8:27b-mtp-q4_K_M')).toMatchObject({ label: 'Qwen3.8 27B', hint: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(byValue.get('llama-swap#llamacpp-gpu-qwen2.5-coder-3b')).toMatchObject({ label: 'Qwen2.5 Coder 3B' });
    expect(byValue.get('qwen3.8:27b-mtp-q4_K_M')!.disabled).toBeUndefined();
    expect(byValue.get('nomic-embed-text:latest')).toMatchObject({ disabled: true, label: 'nomic-embed-text:latest — embedding only, cannot chat', hint: expect.stringMatching(/cannot chat/) });
    expect(byValue.get('big:70b')).toMatchObject({ label: 'Big 70B', hint: expect.stringMatching(/partly on the CPU/) });
    expect(byValue.get('big:70b')!.disabled).toBeUndefined();
    expect(menu.selected).toBe(AUTO_MODEL);
  });

  it('two models that would read the same keep their technical name', () => {
    const one = (model: string) => ({ ref: model, engine: 'ollama', model, selectable: true });
    const menu = modelMenu({ model: null, modelIsAuto: true, modelChoices: choices({ choices: [one('gemma4:26b-a4b-ctx32k'), one('hf.co/someone/Gemma4-26B-A4B-GGUF:Q4_K_M'), one('gemma4:12b')] }) });
    expect(menu.options.filter((o) => o.group === 'local' && o.value).map((o) => o.label)).toEqual(['Gemma4 26B (gemma4:26b-a4b-ctx32k)', 'Gemma4 26B (Gemma4-26B-A4B-GGUF:Q4_K_M)', 'Gemma4 12B']);
  });

  it('groups local models per engine, Ollama first, and an engine pick is not a cloud pick', () => {
    const menu = modelMenu({ model: null, modelIsAuto: true, modelChoices: choices() });
    const groups = localEngineGroups(menu.options);
    expect(groups.map(([g]) => g)).toEqual(['Ollama', 'llama-swap']);
    expect(groups[1][1].map((o) => o.value)).toEqual(['llama-swap#llamacpp-gpu-qwen2.5-coder-3b']);
    expect(isCloudValue('llama-swap#llamacpp-gpu-qwen2.5-coder-3b')).toBe(false);
  });

  it('Auto is greyed out with the reason when Core cannot choose', () => {
    const menu = modelMenu({ model: 'qwen3.8:27b-mtp-q4_K_M', modelIsAuto: false, modelChoices: choices({ auto: { selectable: false, reason: 'Ollama is not answering, so Auto has no model to choose' } }) });
    const auto = menu.options.find((o) => o.value === AUTO_MODEL)!;
    expect(auto).toMatchObject({ disabled: true, hint: expect.stringMatching(/not answering/) });
    expect(auto.label).toMatch(/unavailable/);
  });

  it('a stored pick Core no longer lists stays visible as the selection but cannot be chosen again', () => {
    const menu = modelMenu({ model: 'gone:7b', modelIsAuto: false, modelChoices: choices() });
    expect(menu.selected).toBe('gone:7b');
    expect(menu.options.find((o) => o.value === 'gone:7b')).toMatchObject({ disabled: true, label: 'gone:7b (not installed)' });
  });

  it('Build 250: an engine that is not running is told apart from one running with no models (production 2026-12-02)', () => {
    // Production showed "No local models found on any engine" while Ollama and llama-swap were restarting.
    const offline = modelMenu({ model: null, modelIsAuto: true, modelChoices: choices({
      auto: { selectable: false, reason: 'Ollama is not answering, so Auto has no model to choose' },
      engines: [{ id: 'ollama', label: 'Ollama', reachable: false, modelCount: 0 }, { id: 'localai', label: 'LocalAI', reachable: true, modelCount: 0 }],
      choices: [],
    }) });
    const groups = new Map(localEngineGroups(offline.options));
    expect(groups.get('Ollama')).toEqual([expect.objectContaining({ label: 'Not running', disabled: true, hint: expect.stringMatching(/not answering/) })]);
    expect(groups.get('LocalAI')).toEqual([expect.objectContaining({ label: 'No models installed', disabled: true })]);
    expect(offline.options.some((o) => /No local models found/.test(o.label))).toBe(false);
    // A running engine with models gets no status line.
    const normal = modelMenu({ model: null, modelIsAuto: true, modelChoices: choices() });
    expect(normal.options.some((o) => o.label === 'Not running' || o.label === 'No models installed')).toBe(false);
  });

  it('Build 250: uncensored variants sit in their own advanced group, last, picked by hand only', () => {
    const menu = modelMenu({ model: null, modelIsAuto: true, modelChoices: choices({
      engines: [{ id: 'ollama', label: 'Ollama', reachable: true, modelCount: 1 }, { id: 'localai', label: 'LocalAI', reachable: true, modelCount: 2 }],
      choices: [
        { ref: 'localai#inkling-2-mini-heretic', engine: 'localai', model: 'inkling-2-mini-heretic', selectable: true, advanced: true },
        { ref: 'qwen3.8:27b-mtp-q4_K_M', engine: 'ollama', model: 'qwen3.8:27b-mtp-q4_K_M', selectable: true },
        { ref: 'localai#inkling-2-mini', engine: 'localai', model: 'inkling-2-mini', selectable: true },
      ],
    }) });
    const groups = localEngineGroups(menu.options);
    expect(groups.map(([g]) => g)).toEqual(['Ollama', 'LocalAI', 'LocalAI · advanced (manual pick only, never Auto)']);
    expect(groups[2][1].map((o) => o.value)).toEqual(['localai#inkling-2-mini-heretic']);
  });

  it('without Core\'s choices an embedding model is still never offered (scratch 2026-12-02: nomic-embed-text was)', () => {
    const menu = modelMenu({ model: null, modelIsAuto: true, installedModels: ['gemma4:12b', 'nomic-embed-text:latest'] });
    expect(menu.options.find((o) => o.value === 'nomic-embed-text:latest')).toMatchObject({ disabled: true, label: 'nomic-embed-text:latest — embedding only, cannot chat' });
    expect(menu.options.find((o) => o.value === 'gemma4:12b')!.disabled).toBeUndefined();
  });

  it('without Core\'s choices (older Core) the Ollama list is used as before', () => {
    const menu = modelMenu({ model: 'gemma4:12b', modelIsAuto: false, installedModels: ['gemma4:12b'] });
    expect(menu.options.map((o) => o.value)).toEqual([AUTO_MODEL, 'gemma4:12b']);
    expect(localEngineGroups(menu.options).map(([g]) => g)).toEqual(['Ollama']);
  });
});

describe('the provider line names the engine that serves the model (directive P3: no hardcoded "Ollama")', () => {
  const engines = [{ id: 'ollama', label: 'Ollama', reachable: true, modelCount: 3 }, { id: 'llama-swap', label: 'llama-swap', reachable: true, modelCount: 1 }];
  const snap = (model: string | null): ModelSnapshot => ({ model, modelIsAuto: false, modelChoices: { auto: { selectable: true }, engines, choices: [{ ref: 'llama-swap#strata-qwen4', engine: 'llama-swap', model: 'strata-qwen4', selectable: true }] } });
  it('Qwen4 on llama-swap is not called Ollama; a bare ref is Ollama; no model is neutral', () => {
    expect(localEngineName(snap('llama-swap#strata-qwen4'))).toBe('llama-swap');
    expect(localEngineName(snap('gemma4:26b'))).toBe('Ollama');
    expect(localEngineName(snap('lmstudio#some-model'))).toBe('lmstudio');
    expect(localEngineName(snap(null))).toBe('a local engine');
  });
});
