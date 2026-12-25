/** A model that writes the same block over and over is stopped at once and asked once more (modelRetry.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import { createModelRetry } from '../runtime/modelRetry';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';

const BLOCK = 'ctx.fillRect(12, 40, 8, 8); ctx.fill();\n';
let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });

/** A stream as pi gives it: `deltas` of one content part, then the end. */
const streamOf = (type: 'text_delta' | 'toolcall_delta', deltas: string[], onNext: () => void) => {
  const part = () => (type === 'text_delta' ? { type: 'text', text: all } : { type: 'toolCall', name: 'write_file', arguments: {} }); let all = '';
  const message = () => ({ role: 'assistant', content: [part()], stopReason: 'stop' });
  return { async *[Symbol.asyncIterator]() { yield { type: 'start', partial: message() }; for (const d of deltas) { onNext(); all += d; yield { type, contentIndex: 0, delta: d, partial: message() }; } yield { type: 'done', reason: 'stop', message: message() }; }, result: async () => message() };
};
const play = async (type: 'text_delta' | 'toolcall_delta', answers: string[][]) => {
  const bodies: any[] = []; const signals: AbortSignal[] = []; const loops: any[] = []; let read = 0; let n = 0;
  const retry = createModelRetry({ onLoop: (i) => loops.push(i) }); const net = (async (_u: unknown, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); signals.push(init.signal!); return new Response('ok'); }) as typeof fetch;
  const s = retry.stream(net, undefined, (f) => { const mine = answers[n++]; void f('http://x', { body: JSON.stringify({ messages: [{ role: 'user', content: 'draw' }] }) }); return streamOf(type, mine, () => { read++; }); });
  const events: any[] = []; for await (const e of s) events.push(e); await new Promise((r) => setTimeout(r, 5));
  return { bodies, signals, loops, read, events, reply: await s.result() };
};

describe('an answer that repeats itself', () => {
  const loop = ['const c = 1;\n', ...Array(5_000).fill(BLOCK)];
  it.each(['text_delta', 'toolcall_delta'] as const)('is stopped early, and the model is asked once more with the reason (%s)', async (type) => {
    const r = await play(type, [loop, ['All of it, with a loop.']]);
    expect(r.read).toBeLessThan(200); expect(r.signals[0].aborted).toBe(true); expect(r.signals[1].aborted).toBe(false);
    expect(r.loops).toEqual([expect.objectContaining({ again: true })]); expect(r.bodies[1].messages).toHaveLength(2); expect(r.bodies[1].messages[1].content).toContain('ctx.fillRect(12, 40, 8, 8)');
    expect(r.reply.stopReason).toBe('stop'); expect(r.events.filter((e) => e.type === 'done')).toHaveLength(1);
  });
  it('twice in a row: the text is kept as far as it made sense, an unfinished call is an error', async () => {
    const text = await play('text_delta', [loop, loop]); expect(text.loops.map((l) => l.again)).toEqual([true, false]); expect(text.reply).toMatchObject({ stopReason: 'stop' });
    expect(text.reply.content[0].text).toBe('const c = 1;\n' + BLOCK); expect(text.bodies).toHaveLength(2);
    const call = await play('toolcall_delta', [loop, loop]); expect(call.reply).toMatchObject({ stopReason: 'error', errorMessage: expect.stringContaining('repeat itself twice') }); expect(call.events.at(-1).type).toBe('error');
  });
  it('through the whole turn: the person reads the second answer', async () => {
    h = await createPiHarness({ script: sequence([{ frames: Array.from({ length: 1_500 }, () => ({ message: { role: 'assistant', content: 'I will look at the roof and the door. ' } })), drop: true }, { text: 'The house has two doors.' }]) });
    const t = await h.run('How many doors does the house in my story have? It has a front door and a back door.');
    expect(t.reply).toContain('The house has two doors.'); expect(t.reply).not.toMatch(/roof/); expect(t.events.some((e) => e.eventType === 'looping_answer_stopped')).toBe(true); expect(t.modelCalls).toHaveLength(2);
  });
});
