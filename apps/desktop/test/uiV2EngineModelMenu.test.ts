/** Build 249: the model menu is built from Core's choices, so it never offers a model Core would refuse. */
import { describe, expect, it } from 'vitest';
import { AUTO_MODEL, isCloudValue, localEngineGroups, modelMenu, type ModelSnapshot } from '../renderer-v2/src/composerModel';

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
    expect(byValue.get('qwen3.8:27b-mtp-q4_K_M')).toMatchObject({ label: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(byValue.get('qwen3.8:27b-mtp-q4_K_M')!.disabled).toBeUndefined();
    expect(byValue.get('nomic-embed-text:latest')).toMatchObject({ disabled: true, label: 'nomic-embed-text:latest — embedding only, cannot chat', hint: expect.stringMatching(/cannot chat/) });
    expect(byValue.get('big:70b')).toMatchObject({ label: 'big:70b', hint: expect.stringMatching(/partly on the CPU/) });
    expect(byValue.get('big:70b')!.disabled).toBeUndefined();
    expect(menu.selected).toBe(AUTO_MODEL);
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
