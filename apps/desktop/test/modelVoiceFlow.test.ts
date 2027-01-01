/** Voice/typed model commands over a fake selection service: ambiguity, answers, confirmation only after ready, failures, tray menu. */
import { describe, expect, it } from 'vitest';
import { ModelVoiceFlow, type ModelFlowPort } from '../src/host/modelVoiceFlow';
import { parseJarvisCommand, resolveModelQuery, modelQueryTokens } from '../src/host/jarvisCommands';
import { trayModelItems } from '../src/host/trayModelMenu';

const QWEN4 = { ref: 'llama-swap#strata-qwen4', engine: 'llama-swap', model: 'strata-qwen4', label: 'Qwen4 on Strata' };
const QWEN3 = { ref: 'qwen3:8b', engine: 'ollama', model: 'qwen3:8b', label: 'qwen3:8b on Ollama' };

function port(over: Partial<ModelFlowPort> = {}): ModelFlowPort & { selected: string[] } {
  const selected: string[] = [];
  return Object.assign({
    resolve: async (spoken: string) => spoken.includes('qwen') && !spoken.includes('4')
      ? { kind: 'ambiguous' as const, spoken, matches: [QWEN4, QWEN3] }
      : spoken.includes('qwen') ? { kind: 'exact' as const, spoken, pick: QWEN4, matches: [] }
      : spoken.includes('gemma') ? { kind: 'exact' as const, spoken, pick: { ...QWEN4, ref: 'gemma', label: 'Gemma on Ollama' }, matches: [] }
      : { kind: 'none' as const, spoken, matches: [] as [] },
    select: async (ref: string) => { selected.push(ref); return { ok: true as const, appliesTo: 'now' as const, loaded: true, label: ref === QWEN4.ref ? QWEN4.label : ref === QWEN3.ref ? QWEN3.label : 'Gemma on Ollama' }; },
    restore: async () => ({ ok: true as const, appliesTo: 'now' as const, loaded: true, label: 'Gemma on Ollama' }),
    status: async () => ({ selected: QWEN4.ref, selectedLabel: 'Qwen4 on Strata', scope: 'default' as const, loading: null, loaded: [QWEN4.ref], available: true, executing: [], previous: null, effectiveContext: 65_536, vision: true }),
    currentLabel: async () => 'Gemma on Ollama',
    selected,
  }, over);
}

describe('voice flow: ambiguous -> answer -> ready', () => {
  it('asks "Do you mean A or B?" and takes the next utterance (model words, number words, yes/no)', async () => {
    for (const [answer, want] of [['Qwen four', QWEN4.ref], ['the strata one', QWEN4.ref], ['two', QWEN3.ref], ['qwen three', QWEN3.ref], ['yes', QWEN4.ref], ['no', QWEN3.ref]] as const) {
      const p = port(); const flow = new ModelVoiceFlow(p);
      expect(await flow.switchTo('qwen')).toBe('Do you mean Qwen4 on Strata or qwen3:8b on Ollama?');
      expect(flow.hasPending()).toBe(true);
      expect(flow.isAnswer(answer), answer).toBe(true);
      const said = await flow.answer(answer);
      expect(p.selected, answer).toEqual([want]);
      expect(said).toMatch(/is loaded and will answer your next message\.$/);
      expect(flow.hasPending()).toBe(false);
    }
  });
  it('an unrelated message is not an answer and clears the question; the question expires', async () => {
    let t = 0; const flow = new ModelVoiceFlow(port(), () => t);
    await flow.switchTo('qwen');
    expect(flow.isAnswer('what is the weather tomorrow')).toBe(false);
    expect(await flow.answer('what is the weather tomorrow')).toBeNull();
    expect(flow.hasPending()).toBe(false);
    await flow.switchTo('qwen'); t = 61_000;
    expect(flow.hasPending()).toBe(false);
  });
  it('cancel leaves the model alone', async () => {
    const p = port(); const flow = new ModelVoiceFlow(p);
    await flow.switchTo('qwen');
    expect(await flow.answer('never mind')).toBe('Okay, I left the model as it was.');
    expect(p.selected).toEqual([]);
  });
  it('an exact match switches and confirms only after the select returns', async () => {
    const order: string[] = [];
    const p = port({ select: async () => { order.push('select'); return { ok: true as const, appliesTo: 'now' as const, loaded: true, label: 'Gemma on Ollama' }; } });
    const said = await new ModelVoiceFlow(p).switchTo('gemma');
    order.push('said');
    expect(order).toEqual(['select', 'said']);
    expect(said).toBe('Gemma on Ollama is loaded and will answer your next message.');
  });
  it('a failure says why and which model is still in use; nothing matching says so too', async () => {
    const p = port({ select: async () => ({ ok: false as const, reason: 'Strata is not answering' }) });
    await expect(new ModelVoiceFlow(p).switchTo('gemma')).rejects.toThrow('I could not switch to Gemma on Ollama: Strata is not answering. Still using Gemma on Ollama.');
    await expect(new ModelVoiceFlow(port()).switchTo('mistral')).rejects.toThrow(/no model on any engine matches "mistral".*Still using Gemma on Ollama/);
  });
  it('during a task the switch is said to apply after it', async () => {
    const p = port({ select: async () => ({ ok: true as const, appliesTo: 'next_turn' as const, label: 'Qwen4 on Strata' }) });
    // REVIEW 2026-12-14: selected but not proven loaded is never announced as loaded.
    const listed = port({ select: async () => ({ ok: true as const, appliesTo: 'now' as const, label: 'Qwen4 on Strata', loaded: false }) });
    expect(await new ModelVoiceFlow(listed).switchTo('qwen 4')).toBe('Qwen4 on Strata is selected. It is not loaded yet; it loads when it answers your next message.');
    const cloud = port({ select: async () => ({ ok: true as const, appliesTo: 'now' as const, label: 'A cloud model', cloud: true }) });
    expect(await new ModelVoiceFlow(cloud).switchTo('qwen 4')).toBe('A cloud model is selected and will answer your next message.');
    expect(await new ModelVoiceFlow(p).switchTo('qwen 4')).toBe('Qwen4 on Strata is selected and will answer your next message after the current task finishes.');
  });
  it('status speaks selected, loaded, context and vision; restore speaks the restored model', async () => {
    const flow = new ModelVoiceFlow(port());
    expect(await flow.describe()).toBe("I'm using Qwen4 on Strata: the engine reports it loaded, 66 thousand tokens of context, can see images.");
    expect(await flow.restorePrevious()).toBe('Gemma on Ollama is loaded and will answer your next message.');
    await expect(new ModelVoiceFlow(port({ restore: async () => ({ ok: false as const, reason: 'there is no earlier model to go back to' }) })).restorePrevious()).rejects.toThrow('Still using Gemma on Ollama');
  });
});

describe('commands that reach the flow', () => {
  it('parses status, switch back and engine-named switches', () => {
    expect(parseJarvisCommand('which model are you using')).toEqual({ kind: 'model_status' });
    expect(parseJarvisCommand('Model status')).toEqual({ kind: 'model_status' });
    expect(parseJarvisCommand('switch back')).toEqual({ kind: 'model_restore' });
    expect(parseJarvisCommand('go back to the previous model')).toEqual({ kind: 'model_restore' });
    expect(parseJarvisCommand('switch to Qwen')).toEqual({ kind: 'switch_model', target: 'named', query: 'qwen' });
    expect(parseJarvisCommand('switch to strata qwen four')).toEqual({ kind: 'switch_model', target: 'named', query: 'strata qwen four' });
    expect(parseJarvisCommand('switch back to normal voice')).toEqual({ kind: 'normal_voice' });
  });
  it('modelQueryTokens still serves the host (moved to a shared module)', () => {
    expect(modelQueryTokens('gemma twelve b')).toEqual(['gemma', '12b']);
    expect(resolveModelQuery('gemma 12b', ['gemma4:12b'])).toBe('gemma4:12b');
  });
});

describe('tray Model submenu', () => {
  const choices = [
    { ref: 'llama-swap#q4', label: 'Qwen4 on Strata', loaded: true, selectable: true },
    { ref: 'gemma', label: 'Gemma on Ollama', selectable: true },
    { ref: 'embed', label: 'embed on Ollama', selectable: false },
  ];
  it('lists Auto and every selectable model, the current one checked, loaded and loading marked', () => {
    const items = trayModelItems({ auto: true, choices, current: 'llama-swap#q4', loading: 'gemma' });
    expect(items.map((i) => i.label)).toEqual(['Auto', 'Qwen4 on Strata (loaded)', 'Gemma on Ollama (loading…)']);
    expect(items.filter((i) => i.checked).map((i) => i.ref)).toEqual(['llama-swap#q4']);
    expect(trayModelItems({ auto: false, choices, current: 'auto' }).some((i) => i.ref === 'auto')).toBe(false);
  });
  it('lists the uncensored ones too, marked and last, and the menu knows when one is in use', () => {
    const items = trayModelItems({ auto: true, choices: [{ ref: 'free', label: 'Gemma free on Ollama', selectable: true, advanced: true }, ...choices], current: 'free' });
    expect(items.map((i) => i.label)).toEqual(['Auto', 'Qwen4 on Strata (loaded)', 'Gemma on Ollama', 'Gemma free on Ollama · advanced']);
    expect(items.find((i) => i.checked)?.ref).toBe('free');
  });
});
