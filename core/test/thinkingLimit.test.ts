import { describe, expect, it } from 'vitest';
import { actNow, FIRST_STEP_LIMIT, LATER_STEP_LIMIT, PLAN_LIMIT, thinkingLimitFor, withThinkingLimit } from '../runtime/thinkingLimit';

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
  it('a plan stays on the table until the first version is there, and is not made a second time', async () => {
    const act = chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'update_plan', arguments: '{}' } }] });
    const s = server([[...long(9_000), act], [...long(9_000), chunk({ content: 'never' })], [act], [...long(9_000), act], [act]]);
    let building = true; const used: number[] = [];
    const f = withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => PLAN_LIMIT, building: () => building, onPlanned: (n) => used.push(n) });
    await (await f('u', { body: first })).text(); expect(s.asked[0].messages).toHaveLength(2);
    // It only noted its steps: the next request carries the plan and leaves little room to plan again.
    await (await f('u', { body: later })).text();
    expect(s.asked[1].messages.slice(0, 3)).toEqual(JSON.parse(later).messages); expect(s.asked[1].messages[3].content).toMatch(/plan you made[\s\S]*0 hm hm[\s\S]*Build it NOW/);
    expect(s.cancelled[1]).toBe(true); expect(s.asked[2].messages).toHaveLength(5); expect(used).toEqual([9_000]);
    // Once the first version is there, steps are as they always were.
    building = false; await (await f('u', { body: later })).text(); expect(s.asked[3].messages).toHaveLength(3); expect(s.cancelled[3]).toBe(false);
  });
  it('a short thought is no plan', async () => {
    const s = server([[...long(3_000), chunk({ content: 'x' })], [chunk({ content: 'y' })]]);
    const f = withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => PLAN_LIMIT, building: () => true });
    await (await f('u', { body: first })).text(); await (await f('u', { body: later })).text(); expect(s.asked[1].messages).toHaveLength(3);
  });
  it('is left alone when the person asked for thinking', async () => {
    const s = server([long(LATER_STEP_LIMIT * 2)]);
    await (await withThinkingLimit(s.fetchFn, { enabled: () => false })('u', { body: later })).text();
    expect(s.asked).toHaveLength(1);
  });
  const varied = (n: number) => Array.from({ length: Math.ceil(n / 1000) }, (_, i) => chunk({ reasoning_content: `${i} `.padEnd(1000, `a${i * 7919}b${i * 104729} `) }));
  it('a work to be looked at is planned at length, also when the folder was listed first', async () => {
    const parts = [...varied(PLAN_LIMIT - 10_000), chunk({ tool_calls: [{ index: 0 }] }), 'data: [DONE]\n\n']; const s = server([parts]); const used: number[] = [];
    expect(await (await withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => PLAN_LIMIT, onPlanned: (n) => used.push(n) })('u', { body: later })).text()).toBe(parts.join(''));
    expect(s.asked).toHaveLength(1); expect(used).toEqual([PLAN_LIMIT - 10_000]);
  });
  it('past that the plan is given back whole and the next call has to build', async () => {
    const s = server([varied(PLAN_LIMIT + 9000), [chunk({ content: 'ok' })]]); const used: number[] = [];
    await (await withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => PLAN_LIMIT, onPlanned: (n) => used.push(n) })('u', { body: later })).text();
    const said = s.asked[1].messages[3].content; expect(used).toEqual([PLAN_LIMIT]);
    expect(said).toContain('0 a0b0'); expect(said).toMatch(/Build it NOW, completely, with your next call/);
  });
  it('a used-up plan leaves the usual limit; other steps are not told to build', async () => {
    const s = server([varied(LATER_STEP_LIMIT + 9000), [chunk({ content: 'ok' })]]);
    await (await withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => 500 })('u', { body: later })).text();
    expect(s.asked).toHaveLength(2); expect(s.asked[1].messages[3].content).not.toContain('Build it NOW');
  });
  it('a plan that goes round in circles is stopped early and given back once', async () => {
    const line = 'Wait, the moon should be larger, and the sea below it darker. ';
    const s = server([[...varied(5000), ...Array.from({ length: 600 }, () => chunk({ reasoning_content: line }))], [chunk({ content: 'ok' })]]); const cuts: Array<{ chars: number }> = [];
    await (await withThinkingLimit(s.fetchFn, { enabled: () => true, plan: () => PLAN_LIMIT, onCut: (f) => cuts.push(f) })('u', { body: first })).text();
    expect(cuts).toHaveLength(1); expect(cuts[0].chars).toBeLessThan(5200); expect(s.asked[1].messages.at(-1).content.split('the moon should be larger')).toHaveLength(2);
  });
  it('uncut: a long thought is finished, however long; only circles are ended', async () => {
    const words = Array.from({ length: 130 }, (_, i) => chunk({ reasoning_content: Array.from({ length: 60 }, (_, k) => `w${(i * 7919 + k * 104729) % 99991}`).join(' ') + ' ' }));
    const s = server([[...words, chunk({ content: 'done' }), 'data: [DONE]\n\n']]); const cuts: unknown[] = [];
    const text = await (await withThinkingLimit(s.fetchFn, { enabled: () => true, uncut: () => true, onCut: (x) => cuts.push(x) })('u', { body: later })).text();
    expect(text).toContain('done'); expect(cuts).toEqual([]); expect(s.asked).toHaveLength(1);
    const round = Array.from({ length: 40 }, () => chunk({ reasoning_content: 'wait, the moon should be larger and the sea should be calmer, then the boat can stand at the left. '.repeat(5) }));
    const c = server([[...round, chunk({ content: 'never' })], [chunk({ content: 'ok' })]]);
    expect(await (await withThinkingLimit(c.fetchFn, { enabled: () => true, uncut: () => true, onCut: (x) => cuts.push(x) })('u', { body: later })).text()).toContain('ok'); expect(cuts).toHaveLength(1);
  });
  it('gives the whole plan back, not only its end', () => {
    expect(actNow(later, `BEGIN${'x'.repeat(FIRST_STEP_LIMIT)}END`)).toMatch(/BEGINx{24000}END/);
    expect(actNow(later, `BEGIN${'x'.repeat(90_000)}END`).length).toBeLessThan(30_000);
  });
});
