import { describe, expect, it } from 'vitest';
import { actNow, isWatched, withCircleGuard } from '../runtime/circleGuard';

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
/** Thoughts that never say the same twice. */
const varied = (n: number) => Array.from({ length: Math.ceil(n / 1000) }, (_, i) => chunk({ reasoning_content: Array.from({ length: 200 }, (_, k) => `w${(i * 7919 + k * 104729) % 99991}`).join(' ').slice(0, 999) + ' ' }));
const line = 'Wait, the moon should be larger, and the sea below it darker. ';
const circle = Array.from({ length: 600 }, () => chunk({ reasoning_content: line }));
const act = chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'move_file', arguments: '{}' } }] });

describe('the model thinks as long as it wants', () => {
  it('thinking that is off, and other requests, are not watched', () => {
    expect([first, later, first.replace('"low"', '"none"'), first.replace('true', 'false'), 'no json'].map(isWatched)).toEqual([true, true, false, false, false]);
  });
  it.each([['the first step', first], ['a later step', later]])('%s: a thought of 200,000 characters is finished and passed on as it is', async (_n, body) => {
    const parts = [...varied(200_000), chunk({ content: 'done' }), 'data: [DONE]\n\n']; const s = server([parts]); const ended: unknown[] = [];
    expect(await (await withCircleGuard(s.fetchFn, { enabled: () => true, onCircle: (x) => ended.push(x) })('u', { body })).text()).toBe(parts.join(''));
    expect(s.asked).toHaveLength(1); expect(ended).toEqual([]);
  });
  it('an answer that has begun is never touched, whatever comes after', async () => {
    const parts = [chunk({ reasoning_content: 'short' }), chunk({ content: 'x' }), ...circle, 'data: [DONE]\n\n']; const s = server([parts]);
    expect(await (await withCircleGuard(s.fetchFn, { enabled: () => true })('u', { body: later })).text()).toBe(parts.join('')); expect(s.asked).toHaveLength(1);
  });
  it('is left alone when the person asked for thinking', async () => {
    const s = server([circle]); await (await withCircleGuard(s.fetchFn, { enabled: () => false })('u', { body: later })).text(); expect(s.asked).toHaveLength(1);
  });
});

describe('thoughts that go round in circles', () => {
  it('are ended, and the same request goes on without thinking and with the thoughts up to there, as one stream', async () => {
    const s = server([[...varied(5000), ...circle, chunk({ content: 'never' })], [act, 'data: [DONE]\n\n']]); const ended: Array<{ chars: number }> = [];
    const text = await (await withCircleGuard(s.fetchFn, { enabled: () => true, onCircle: (f) => ended.push(f) })('u', { body: later })).text();
    expect(ended).toHaveLength(1); expect(ended[0].chars).toBeLessThan(5200); expect(s.cancelled[0]).toBe(true); expect(s.asked).toHaveLength(2);
    expect(s.asked[1].reasoning_effort).toBe('none'); expect(s.asked[1].tools).toEqual([{}]); expect(s.asked[1].messages.slice(0, 3)).toEqual(JSON.parse(later).messages);
    const said = s.asked[1].messages[3].content; expect(said).toContain('w0 '); expect(said.split('the moon should be larger')).toHaveLength(2); expect(said).toMatch(/Take the next step now/); expect(said).not.toContain('Build it NOW');
    expect(text).toContain('move_file'); expect(text).toContain('[DONE]'); expect(text).not.toContain('never');
  });
  it('of a work whose first version is still to come: the next call has to build', async () => {
    const s = server([[...varied(9000), ...circle], [chunk({ content: 'ok' })]]);
    await (await withCircleGuard(s.fetchFn, { enabled: () => true, building: () => true })('u', { body: first })).text(); expect(s.asked[1].messages.at(-1).content).toMatch(/Build it NOW/);
  });
  it('gives the whole thought back, not only its end', () => { expect(actNow(later, `BEGIN${'x'.repeat(90_000)}END`)).toMatch(/BEGINx{90000}END/); });
});

describe('thoughts that end in silence', () => {
  const stop = (delta: unknown = {}) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\n`; const usage = 'data: {"choices":[],"usage":{"completion_tokens":9}}\n\n';
  it('are given back at once, and the answer goes on as one stream', async () => {
    const s = server([[...varied(9_000), stop(), usage, 'data: [DONE]\n\n'], [act, 'data: [DONE]\n\n']]); const silent: Array<{ chars: number }> = [];
    const text = await (await withCircleGuard(s.fetchFn, { enabled: () => true, building: () => true, onSilence: (f) => silent.push(f) })('u', { body: first })).text();
    expect(silent).toHaveLength(1); expect(silent[0].chars).toBeGreaterThan(8_000); expect(s.asked).toHaveLength(2); expect(s.asked[1].reasoning_effort).toBe('none');
    expect(s.asked[1].messages.at(-1).content).toMatch(/ended without a word[\s\S]*w0 [\s\S]*Build it NOW[\s\S]*with everything you worked out/);
    expect(text).toContain('move_file'); expect(text.match(/\[DONE\]/g)).toHaveLength(1); expect(text).not.toContain('"stop"');
    // Every line a reader gets is a whole one.
    for (const l of text.split('\n').filter((x) => x.startsWith('data: {'))) expect(() => JSON.parse(l.slice(6))).not.toThrow();
  });
  it('whole lines are passed on, however the network cuts them', async () => {
    const whole = [...varied(3_000), chunk({ content: 'done' }), stop(), 'data: [DONE]\n\n'].join(''); const cut = whole.match(/[\s\S]{1,37}/g)!; const s = server([cut]);
    expect(await (await withCircleGuard(s.fetchFn, { enabled: () => true })('u', { body: later })).text()).toBe(whole); expect(s.asked).toHaveLength(1);
    const silent = [...varied(3_000), stop(), 'data: [DONE]\n\n'].join('').match(/[\s\S]{1,37}/g)!; const t = server([silent, [act, 'data: [DONE]\n\n']]); const text = await (await withCircleGuard(t.fetchFn, { enabled: () => true })('u', { body: later })).text();
    expect(t.asked).toHaveLength(2); for (const l of text.split('\n').filter((x) => x.startsWith('data: {'))) expect(() => JSON.parse(l.slice(6))).not.toThrow(); expect(text).toContain('move_file');
  });
  it('an answer, a call, a passing thought and a full window end as they are', async () => {
    for (const parts of [[...varied(3_000), chunk({ content: 'x' }), stop()], [...varied(3_000), stop({ content: 'x' })], [chunk({ reasoning_content: 'hm' }), stop()], [...varied(3_000), `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`]]) {
      const s = server([parts]); expect(await (await withCircleGuard(s.fetchFn, { enabled: () => true })('u', { body: later })).text()).toBe(parts.join('')); expect(s.asked).toHaveLength(1);
    }
  });
});

describe('a plan of a drawn work', () => {
  it('stays on the table until the first version is there', async () => {
    const s = server([[...varied(9_000), act], [act], [act]]); let building = true; const f = withCircleGuard(s.fetchFn, { enabled: () => true, building: () => building });
    await (await f('u', { body: first })).text(); expect(s.asked[0].messages).toHaveLength(2);
    await (await f('u', { body: later })).text(); expect(s.asked[1].messages.slice(0, 3)).toEqual(JSON.parse(later).messages); expect(s.asked[1].messages[3].content).toMatch(/plan you made[\s\S]*w0 [\s\S]*Build it NOW/);
    building = false; await (await f('u', { body: later })).text(); expect(s.asked[2].messages).toHaveLength(3);
  });
  it('a short thought is no plan', async () => {
    const s = server([[...varied(3_000), chunk({ content: 'x' })], [chunk({ content: 'y' })]]); const f = withCircleGuard(s.fetchFn, { enabled: () => true, building: () => true });
    await (await f('u', { body: first })).text(); await (await f('u', { body: later })).text(); expect(s.asked[1].messages).toHaveLength(3);
  });
});
