import { describe, expect, it } from 'vitest';
import { actNow, FIRST_STEP_LIMIT, LATER_STEP_LIMIT, thinkingLimitFor, withThinkingLimit } from '../runtime/thinkingLimit';

const enc = new TextEncoder();
const chunk = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
/** A server that streams these pieces; notes what it was asked and whether the caller hung up. */
const server = (answers: string[][]) => {
  const asked: any[] = []; const cancelled: boolean[] = [];
  const fetchFn = (async (_u: any, init: any) => {
    const n = asked.length; asked.push(JSON.parse(init.body)); cancelled.push(false); let i = 0; const parts = answers[n];
    return new Response(new ReadableStream({ pull(c) { if (i < parts.length) c.enqueue(enc.encode(parts[i++])); else c.close(); }, cancel() { cancelled[n] = true; } }, { highWaterMark: 0 }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchFn, asked, cancelled };
};
const first = JSON.stringify({ stream: true, reasoning_effort: 'low', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'tidy up' }] });
const later = JSON.stringify({ stream: true, reasoning_effort: 'low', tools: [{}], messages: [{ role: 'user', content: 'tidy up' }, { role: 'assistant', content: '' }, { role: 'tool', content: 'ok' }] });
const long = (n: number) => Array.from({ length: Math.ceil(n / 1000) }, (_, i) => chunk({ reasoning_content: `${i} `.padEnd(1000, 'hm ') }));

describe('thinking that does not end', () => {
  it('the first step may think longer than the later ones; thinking that is off, and other requests, are not watched', () => {
    expect([thinkingLimitFor(first), thinkingLimitFor(later)]).toEqual([FIRST_STEP_LIMIT, LATER_STEP_LIMIT]);
    expect([thinkingLimitFor(first.replace('"low"', '"none"')), thinkingLimitFor(first.replace('true', 'false')), thinkingLimitFor('no json')]).toEqual([null, null, null]);
  });
  it('is cut, and the same request goes on without thinking and with the end of the thoughts, as one stream', async () => {
    const s = server([[...long(LATER_STEP_LIMIT + 9000), chunk({ content: 'never' })], [chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'move_file', arguments: '{}' } }] }), 'data: [DONE]\n\n']]);
    const cuts: unknown[] = [];
    const text = await (await withThinkingLimit(s.fetchFn, { enabled: () => true, onCut: (f) => cuts.push(f) })('http://127.0.0.1/v1/chat/completions', { method: 'POST', body: later })).text();
    expect(cuts).toHaveLength(1); expect(s.cancelled[0]).toBe(true); expect(s.asked).toHaveLength(2);
    expect(s.asked[1].reasoning_effort).toBe('none'); expect(s.asked[1].tools).toEqual([{}]);
    expect(s.asked[1].messages.slice(0, 3)).toEqual(JSON.parse(later).messages);
    expect(s.asked[1].messages[3]).toMatchObject({ role: 'user', content: expect.stringMatching(/hm hm[\s\S]*Take the next step now/) });
    expect(text).toContain('move_file'); expect(text).toContain('[DONE]'); expect(text).not.toContain('never');
  });
  it('an answer that begins in time is passed on as it is, however long it gets', async () => {
    const parts = [chunk({ reasoning_content: 'short' }), chunk({ content: 'x' }), ...long(LATER_STEP_LIMIT * 2), 'data: [DONE]\n\n'];
    const s = server([parts]);
    expect(await (await withThinkingLimit(s.fetchFn, { enabled: () => true })('u', { body: later })).text()).toBe(parts.join(''));
    expect(s.asked).toHaveLength(1);
  });
  it('is left alone when the person asked for thinking', async () => {
    const s = server([long(LATER_STEP_LIMIT * 2)]);
    await (await withThinkingLimit(s.fetchFn, { enabled: () => false })('u', { body: later })).text();
    expect(s.asked).toHaveLength(1);
  });
  it('gives the whole plan back, not only its end', () => {
    expect(actNow(later, `BEGIN${'x'.repeat(FIRST_STEP_LIMIT)}END`)).toMatch(/BEGINx{24000}END/);
    expect(actNow(later, `BEGIN${'x'.repeat(90_000)}END`).length).toBeLessThan(30_000);
  });
});
