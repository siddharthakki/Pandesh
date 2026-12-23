import { afterEach, describe, expect, it } from 'vitest';
import { sseToOllamaNdjson } from '../runtime/inference/gatewayOllamaCompat';
import { keepUnreadableCalls, readArguments, rejectedCall, UNNAMED_CALL, UNREADABLE } from '../runtime/unreadableCall';
import { afterToolResult, createPiHarness, type PiHarness, type TurnRecord } from './support/piHarness';

const OLLAMA = 'invalid arguments in call to tool "calculate": invalid character \'}\' after array element repair failed to produce valid JSON arguments';

describe('a tool call that nobody could read', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const told = (turn: TurnRecord) => turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);

  // The three ways Ollama and llama.cpp say it: in the stream, as the answer to the request, and without the tool's name.
  it.each([
    ['Ollama, in the stream', { raw: {}, error: OLLAMA }, 'calculate'],
    ['Ollama, as status 500', { status: 500, body: JSON.stringify({ error: OLLAMA }) }, 'calculate'],
    ['llama.cpp, without a name', { status: 500, body: JSON.stringify({ error: 'Failed to parse tool call arguments as JSON: [json.exception.parse_error.101] parse error at line 1, column 40' }) }, UNNAMED_CALL],
  ])('%s: the call comes back to the model and the turn goes on', async (_n, broken, name) => {
    h = await createPiHarness({ script: (call) => { const r = afterToolResult(call); return r === null ? broken as never : /^2\+3 = 5/.test(r) ? { text: 'The answer is 5.' } : { tool: { name: 'calculate', args: { expression: '2+3' } } }; } });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(told(turn)[0]).toMatch(name === 'calculate' ? /^Validation failed for tool "calculate":\n {2}- arguments: they could not be read as JSON[\s\S]*Nothing was done[\s\S]*Example: calculate/ : /The engine could not read your tool call/);
    // Sent once: the model is told at once, the same request is not tried again (modelRetry.ts).
    expect(turn.modelCalls.filter((c) => afterToolResult(c) === null)).toHaveLength(1);
    expect(turn.reply).toMatch(/The answer is 5/);
    expect(turn.reply).not.toMatch(/cut off/);
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['calculate:succeeded']);
  }, 60_000);

  it('a model that never gets it right is stopped, and nothing ran', async () => {
    h = await createPiHarness({ script: () => ({ raw: {}, error: OLLAMA }) as never });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(turn.toolRows).toHaveLength(0);
    expect(turn.modelCalls.length).toBeLessThanOrEqual(30);
  }, 60_000);

  it('other engine errors stay errors', () => {
    for (const e of ['model requires more system memory', 'connection refused', 'invalid model name', 'context length exceeded']) expect(rejectedCall(e), e).toBeNull();
    const m = { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'out of memory' };
    expect(keepUnreadableCalls(m, new Map())).toEqual([]);
    expect(m.stopReason).toBe('error');
  });

  it('broken text is never run with the half of it that could be read; a slip that loses nothing is put right', () => {
    const answer = (args: unknown) => ({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: '1', name: 'write_file', arguments: args }] });
    const half = answer({ filePath: 'a.txt', content: 'half' });
    expect(keepUnreadableCalls(half, new Map([[0, '{"filePath":"a.txt","content":"half of "the" text"}']]))).toEqual(['write_file']);
    expect(half.content[0].arguments).toHaveProperty([UNREADABLE]);
    expect(readArguments('{"a":["x, ]",],\n"b":"two\nlines",}')).toEqual({ a: ['x, ]'], b: 'two\nlines' });
    // What was finished before the call that broke off is kept.
    const two = { role: 'assistant', stopReason: 'error', errorMessage: 'Failed to parse tool call arguments', content: [{ type: 'toolCall', id: '1', name: 'a', arguments: {} }, { type: 'toolCall', id: '2', name: 'b', arguments: {} }] };
    keepUnreadableCalls(two, new Map([[0, '{"x":1}'], [1, '{"y":']]));
    expect(two.content.map((c) => [c.name, Object.keys(c.arguments)])).toEqual([['a', ['x']], ['b', [UNREADABLE]]]);
  });

  it('llama-swap: broken arguments are marked instead of becoming an empty call, and an error in the stream is passed on', async () => {
    const through = async (chunks: unknown[]) => {
      const body = new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n').body!;
      return (await new Response(sseToOllamaNdjson(body, 'm')).text()).trim().split('\n').map((l) => JSON.parse(l));
    };
    const call = await through([{ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'calculate', arguments: '{"expression": "2+' } }] }, finish_reason: 'tool_calls' }] }]);
    expect(call[0].message.tool_calls[0].function.arguments).toHaveProperty([UNREADABLE]);
    expect((await through([{ error: { message: 'Failed to parse tool call' } }]))[0]).toEqual({ error: 'Failed to parse tool call' });
  });
});
