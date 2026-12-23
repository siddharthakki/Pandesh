/** A reply that ran into the token limit after a tool call: what is complete runs, the model is told that the rest is lost, and a broken-off call never runs. */
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, sequence, type PiHarness, type ScriptedReply } from './support/piHarness';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const call = (file: string, content = 'x') => ({ function: { name: 'write_file', arguments: { filePath: file, content } } });
const CUT = { message: { role: 'assistant', content: '' }, done: true, done_reason: 'length', prompt_eval_count: 1, eval_count: 1 };
const toolTexts = (messages: Array<{ role: string; content: unknown }>) => messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
const REQUEST = 'Write one.txt, two.txt and three.txt.';
const run = async (...steps: ScriptedReply[]) => {
  h = await createPiHarness({ script: sequence(steps, { text: 'one.txt is written. two.txt and three.txt are not.' }) });
  return h.run(REQUEST);
};

describe('a reply cut off at the token limit', () => {
  it('the complete calls run once, and the last result says that the reply was cut and how to go on', async () => {
    const t = await run({ frames: [{ message: { role: 'assistant', content: '', tool_calls: [call('one.txt'), call('two.txt')] } }, CUT] });
    expect(h.workspaceFiles()).toEqual(['one.txt', 'two.txt']);
    const shown = toolTexts(t.modelCalls[1].messages);
    expect(shown).toHaveLength(2);
    expect(shown[0]).not.toMatch(/cut off/i);
    expect(shown[1]).toMatch(/cut off here/i);
    expect(shown[1]).toMatch(/smaller parts/i);
  });

  it('a call in the frame that ends a cut reply is not complete: it does not run and is named', async () => {
    const t = await run({ frames: [{ message: { role: 'assistant', content: '', tool_calls: [call('one.txt')] } }, { ...CUT, message: { role: 'assistant', content: '', tool_calls: [call('two.txt', 'half a te')] } }] });
    expect(h.workspaceFiles()).toEqual(['one.txt']);
    const last = toolTexts(t.modelCalls[1].messages).at(-1)!;
    expect(last).toMatch(/cut off here/i);
    expect(last).toMatch(/write_file[^.]*not run/i);
  });

  it('nothing but a broken-off call: it does not run, and the model is told and goes on', async () => {
    const t = await run({ frames: [{ ...CUT, message: { role: 'assistant', content: '', tool_calls: [call('two.txt', 'half a te')] } }] }, { tool: { name: 'write_file', args: { filePath: 'one.txt', content: 'x' } } });
    expect(h.workspaceFiles()).toEqual(['one.txt']);
    expect(toolTexts(t.modelCalls[1].messages).at(-1)).toMatch(/not executed.*limit/i);
  });

  it('arguments that are broken JSON text never run, whatever the reply says about its end', async () => {
    await run({ frames: [{ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: '{"filePath":"two.txt","content":"half a te' } }] } }, { ...CUT, done_reason: 'stop' }] });
    expect(h.workspaceFiles()).toEqual([]);
  });

  it('a reply that ended by itself gets no such note', async () => {
    const t = await run({ tool: { name: 'write_file', args: { filePath: 'one.txt', content: 'x' } } });
    expect(toolTexts(t.modelCalls[1].messages).join()).not.toMatch(/cut off/i);
  });
});
