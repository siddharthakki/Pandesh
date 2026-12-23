/** A model call that failed is sent again, up to three tries in a row; a tool that ran never runs again for it. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPiHarness, sequence, type PiHarness, type ScriptStep } from './support/piHarness';

let h: PiHarness;
beforeAll(() => { process.env.PANDESH_MODEL_RETRY_WAIT_MS = '20'; });
afterAll(() => { delete process.env.PANDESH_MODEL_RETRY_WAIT_MS; });
afterEach(async () => { await h?.close(); });

const FAIL = { status: 500 };
const write = (file: string) => ({ tool: { name: 'write_file', args: { filePath: file, content: file } } });
const run = async (steps: ScriptStep[], fallback?: ScriptStep) => {
  h = await createPiHarness({ script: sequence(steps, fallback) });
  return h.run('Write one.txt and two.txt.');
};
const written = (t: Awaited<ReturnType<typeof run>>) => t.toolRows.filter((r) => r.toolName === 'write_file').length;
const retries = (t: Awaited<ReturnType<typeof run>>) => t.events.filter((e) => e.eventType === 'model_call_retried_after_error').map((e) => e.metadata);

describe('a failed model call', () => {
  it('the first call of a turn is tried again, with a longer wait each time', async () => {
    const t = await run([FAIL, FAIL, write('one.txt'), write('two.txt'), { text: 'Both files are written.' }]);
    expect(h.workspaceFiles()).toEqual(['one.txt', 'two.txt']);
    expect(t.reply).toContain('Both files are written.');
    expect(t.modelCalls).toHaveLength(5);
    const waits = retries(t).map((m) => Number(m.waitMs));
    expect(waits).toHaveLength(2);
    expect(waits[1]).toBeGreaterThan(waits[0]);
  });

  it('a tool that ran never runs again: the connection breaks after it, twice, the second time with a call already in the reply', async () => {
    const t = await run([
      write('one.txt'),
      { frames: [{ message: { role: 'assistant', content: 'Now the' } }], drop: true },
      { frames: [{ message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: { filePath: 'never.txt', content: 'n' } } }] } }], drop: true },
      write('two.txt'),
      { text: 'Both files are written.' },
    ]);
    expect(h.workspaceFiles()).toEqual(['one.txt', 'two.txt']);
    expect(written(t)).toBe(2);
    expect(t.modelCalls).toHaveLength(5);
    // The same request goes out again: one result of the one call, and nothing of the broken replies.
    for (const c of t.modelCalls.slice(1, 4)) expect(c.messages).toEqual(t.modelCalls[1].messages);
    expect(t.reply).toContain('Both files are written.');
  });

  it('after a success the count starts again', async () => {
    const t = await run([FAIL, FAIL, write('one.txt'), FAIL, FAIL, write('two.txt'), FAIL, FAIL, { text: 'Both files are written.' }]);
    expect(t.reply).toContain('Both files are written.');
    expect(written(t)).toBe(2);
    expect(retries(t)).toHaveLength(6);
  });

  it('three tries in a row and no more', async () => {
    const t = await run([write('one.txt')], FAIL);
    expect(retries(t)).toHaveLength(2);
    expect(written(t)).toBe(1);
  });

  it.each([['a refused key', 401], ['a request that is too long or not valid', 400]])('%s is not sent again', async (_name, status) => {
    const t = await run([], { status: status as number });
    expect(retries(t)).toHaveLength(0);
  });

  it('Stop works during the wait', async () => {
    process.env.PANDESH_MODEL_RETRY_WAIT_MS = '20000';
    try {
      h = await createPiHarness({ script: () => FAIL });
      const t = h.start('Write one.txt and two.txt.');
      const seen = () => h.db.get<{ n: number }>("SELECT COUNT(*) n FROM runtime_events WHERE entityId = ? AND eventType = 'model_call_retried_after_error'", [t.attemptId])!.n;
      await h.waitFor(() => seen() === 1, 'the wait before the second try', 10_000);
      const calls = h.model.calls.length;
      const stoppedAt = Date.now();
      await h.stop(t.attemptId);
      await t.running;
      expect(Date.now() - stoppedAt).toBeLessThan(5_000);
      expect(h.collect(t.attemptId, t.conversationId).status).toBe('cancelled');
      expect(h.model.calls.length).toBe(calls);
    } finally { process.env.PANDESH_MODEL_RETRY_WAIT_MS = '20'; }
  });
});
