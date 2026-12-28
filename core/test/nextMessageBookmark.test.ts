import { describe, expect, it, vi } from 'vitest';
import { FirstRequest, bookmarkBody, setBookmark, turnBegins, type ChatBody } from '../runtime/nextMessageBookmark';
import { TURN_STATE_OPEN } from '../runtime/turnState';

const rules = 'A rule of the house. '.repeat(400);
const state = { type: 'text', text: `${TURN_STATE_OPEN}\nCurrent local time: 10:00.\n[End]` };
const tool = (name: string) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
const body = (over: Partial<ChatBody> = {}): ChatBody => ({
  model: 'm', stream: true, stream_options: { include_usage: true }, max_completion_tokens: 9_000, reasoning_effort: 'low', tools: [tool('calculate')],
  messages: [{ role: 'system', content: rules }, { role: 'user', content: [{ type: 'text', text: 'Hello' }] }, { role: 'assistant', content: 'Hi.' }, { role: 'user', content: [state, { type: 'text', text: 'And now?' }] }], ...over });
const answer = (over: object = {}) => new Response(JSON.stringify({ usage: { prompt_tokens: 5_000, prompt_tokens_details: { cached_tokens: 4_800 } }, ...over }), { status: 200 });
const idle = { busy: () => false, loaded: async () => true };

describe('the point where the next message goes on', () => {
  it('is the start of the next request, letter for letter', () => {
    const mark = bookmarkBody(body(), TURN_STATE_OPEN)!;
    // The next request of the same chat, as the engine of Pandesh writes it: the last message without its facts, the answer, the new message.
    const next = [...body().messages!.slice(0, -1), { role: 'user', content: [{ type: 'text', text: 'And now?' }] }, { role: 'assistant', content: 'Later.' }, { role: 'user', content: [state, { type: 'text', text: 'Why?' }] }];
    expect(JSON.stringify(next).startsWith(JSON.stringify(mark.messages).slice(0, -1))).toBe(true);
    expect(mark).toMatchObject({ model: 'm', reasoning_effort: 'low', stream: false, max_completion_tokens: 1 });
    expect(mark).not.toHaveProperty('stream_options');
    expect(mark.tools!.map((t) => t.function!.name)).toEqual(['calculate']);
  });
  it('has the tool that the next turn gets, once and last', () => {
    expect(bookmarkBody(body(), TURN_STATE_OPEN, [tool('recall_execution')])!.tools!.map((t) => t.function!.name)).toEqual(['calculate', 'recall_execution']);
    expect(bookmarkBody(body({ tools: [tool('recall_execution'), tool('calculate')] }), TURN_STATE_OPEN, [tool('recall_execution')])!.tools).toHaveLength(2);
    expect(bookmarkBody(body({ tools: undefined }), TURN_STATE_OPEN, [tool('recall_execution')])!.tools).toBeUndefined();
  });
  it('is not set for a side question, a picture, a step in the middle or a short chat', () => {
    expect(bookmarkBody(null, TURN_STATE_OPEN)).toBeNull();
    expect(bookmarkBody(body({ response_format: { type: 'json_object' } }), TURN_STATE_OPEN)).toBeNull();
    expect(bookmarkBody(body({ messages: [{ role: 'system', content: rules }, { role: 'user', content: 'plain' }] }), TURN_STATE_OPEN)).toBeNull();
    expect(bookmarkBody(body({ messages: [{ role: 'system', content: rules }, { role: 'user', content: [state, { type: 'image_url' }] }] }), TURN_STATE_OPEN)).toBeNull();
    expect(bookmarkBody(body({ messages: [...body().messages!, { role: 'tool', content: 'x' }] }), TURN_STATE_OPEN)).toBeNull();
    expect(bookmarkBody(body({ messages: [{ role: 'system', content: 'short' }, body().messages![3]] }), TURN_STATE_OPEN)).toBeNull();
  });
  it('is taken from the first request of the turn, and what is sent stays untouched', async () => {
    const inner = vi.fn(async () => answer()); const first = new FirstRequest(TURN_STATE_OPEN); const go = first.through(inner as unknown as typeof fetch);
    const side = JSON.stringify({ model: 'm', response_format: {}, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] });
    await go('http://x', { body: side }); expect(first.body).toBeNull();
    const one = JSON.stringify(body()); await go('http://x', { body: one }); await go('http://x', { body: JSON.stringify(body({ model: 'other' })) });
    expect(first.body!.model).toBe('m');
    expect(inner.mock.calls.map((c) => (c as unknown as [string, { body: string }])[1].body)).toEqual([side, one, JSON.stringify(body({ model: 'other' }))]);
  });
});

describe('the bookmark request', () => {
  const ask = (over: Partial<Parameters<typeof setBookmark>[0]> = {}) => setBookmark({ conversationId: 'a', baseUrl: 'http://127.0.0.1:1/', body: bookmarkBody(body(), TURN_STATE_OPEN), ...idle, ...over });
  it('is one request that says what was kept', async () => {
    const f = vi.fn(async () => answer());
    expect(await ask({ fetchFn: f as unknown as typeof fetch })).toMatchObject({ promptTokens: 5_000, kept: 4_800 });
    expect(f).toHaveBeenCalledTimes(1); expect((f.mock.calls[0] as unknown[])[0]).toBe('http://127.0.0.1:1/v1/chat/completions');
  });
  it('is not sent while a turn runs, for a model that is not loaded, or without a chat to keep', async () => {
    const f = vi.fn(async () => answer()); const fetchFn = f as unknown as typeof fetch;
    expect(await ask({ fetchFn, busy: () => true })).toBeNull();
    expect(await ask({ fetchFn, loaded: async () => false })).toBeNull();
    expect(await ask({ fetchFn, loaded: async () => { throw new Error('down'); } })).toBeNull();
    expect(await ask({ fetchFn, body: null })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it('is not tried again when it fails, and the next one still goes', async () => {
    const f = vi.fn(async () => { throw new Error('no engine'); });
    expect(await ask({ fetchFn: f as unknown as typeof fetch })).toBeNull(); expect(f).toHaveBeenCalledTimes(1);
    expect(await ask({ fetchFn: (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch })).toBeNull();
    expect(await ask({ fetchFn: (async () => answer()) as unknown as typeof fetch })).not.toBeNull();
  });
  it('never runs twice at a time, and ends for a turn in another chat but not for its own', async () => {
    const hang = (seen: { stopped?: boolean }) => ((_u: string, init: { signal: AbortSignal }) => new Promise((_r, no) => init.signal.addEventListener('abort', () => { seen.stopped = true; no(new Error('stopped')); }))) as unknown as typeof fetch;
    const seen: { stopped?: boolean } = {}; const one = ask({ fetchFn: hang(seen) }); const second = vi.fn(async () => answer());
    expect(await ask({ fetchFn: second as unknown as typeof fetch })).toBeNull(); expect(second).not.toHaveBeenCalled();
    turnBegins('a'); expect(seen.stopped).toBeUndefined();
    turnBegins('b'); expect(await one).toBeNull(); expect(seen.stopped).toBe(true);
  });
});
