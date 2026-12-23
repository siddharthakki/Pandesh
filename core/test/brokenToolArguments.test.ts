/**
 * A tool call whose arguments are not valid JSON must not run with the part that could be read. pi-ai 1.2.0 did that on
 * every OpenAI-compatible path (llama-swap, Strata, LocalAI, cloud): a write_file whose HTML carried unescaped quotes
 * became content "<div class=" and passed every check. Production path (real executor and engine), scripted server.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig } from '../runtime/inference/engineRegistry';
import { afterToolResult, createPiHarness, type PiHarness, type ScriptedModelCall, type ScriptedReply } from './support/piHarness';
import { guessedArguments, isArgumentError, shortArgumentError } from '../runtime/toolArgumentErrors';
import { validateToolArguments } from '@earendil-works/pi-ai';
import { RawArguments, startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let engine: ScriptedOpenAI;
let script: (call: ScriptedModelCall, n: number) => ScriptedReply = () => ({ text: 'unset' });
let h: PiHarness | undefined;

beforeAll(async () => { engine = await startScriptedOpenAI(['qwen-3b'], (call) => script(call, engine.calls.length)); });
afterAll(async () => { setActiveInferenceCoordinator(undefined); await engine.close(); });
afterEach(async () => { setActiveInferenceCoordinator(undefined); await h?.close(); h = undefined; });

async function turn(text: string) {
  h = await createPiHarness({ answer: 'approve' });
  engine.calls.length = 0;
  const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
  setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
  const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' });
  appendMessage(h.db, conv.id, { role: 'user', content: text, actor: 'user' });
  const { attempt } = submitRequest(h.db, {
    clientId: 'desktop', currentMessage: text, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace,
    requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b', toolPermissionPolicy: { profile: 'confirm-mutations' },
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
  } as Parameters<typeof submitRequest>[1]);
  await h.executor.execute(attempt.id);
  return { ...h.collect(attempt.id, conv.id), results: engine.calls.map((c) => afterToolResult(c as ScriptedModelCall)).filter((r): r is string => r !== null) };
}

const write = (args: unknown): ScriptedReply => ({ tool: { name: 'write_file', args } });
const ASK = 'Create the file page.html in the project folder with a small page';
const PAGE = '<div class="box">hello</div>';
const BROKEN = '{"filePath": "page.html", "content": "<div class="box">hello</div>"}';

describe('arguments that are not valid JSON', () => {
  it('never run a write with the part that could be read; the model is told and its corrected call runs', async () => {
    script = (_call, n) => (n === 1 ? write(new RawArguments(BROKEN)) : n === 2 ? write({ filePath: 'page.html', content: PAGE }) : { text: 'The page is ready.' });
    const t = await turn(ASK);
    // One write: the corrected one. The broken call reached no card, no journal row and no file.
    expect(t.toolRows.filter((r) => r.toolName === 'write_file').map((r) => r.status)).toEqual(['succeeded']);
    expect(fs.readFileSync(path.join(h!.workspace, 'page.html'), 'utf8')).toBe(PAGE);
    expect(t.results[0]).toMatch(/^Invalid arguments for tool "write_file": /);
    expect(t.results[0]).toContain('Nothing was run.');
    expect(t.results[0]).toContain(BROKEN);
    expect(t.results[0]).toMatch(/\nExpected parameters: filePath \(required\), content, find, replace\.$/);
  }, 60_000);

  it('a long broken write does not come back in full', async () => {
    const long = `{"filePath": "page.html", "content": "<div class="box">${'line of the page '.repeat(3000)}</div>"}`;
    script = (_call, n) => (n === 1 ? write(new RawArguments(long)) : { text: 'I could not write it.' });
    const t = await turn(ASK);
    expect(t.approvals).toHaveLength(0);
    expect(h!.workspaceFiles()).toEqual([]);
    expect(t.results[0]).toContain('characters left out');
    expect(t.results[0].length).toBeLessThan(1_500);
  }, 60_000);

  it.each([
    ['a comma before the closing bracket', '{"filePath": "page.html", "content": "hello",}'],
    ['a code fence', '```json\n{"filePath": "page.html", "content": "hello"}\n```'],
    ['the object encoded twice', JSON.stringify('{"filePath": "page.html", "content": "hello"}')],
  ])('%s is no guess: the call still runs at once', async (_what, raw) => {
    script = (_call, n) => (n === 1 ? write(new RawArguments(raw)) : { text: 'The file is ready.' });
    const t = await turn(ASK);
    expect(t.toolRows.filter((r) => r.toolName === 'write_file').map((r) => r.status)).toEqual(['succeeded']);
    expect(fs.readFileSync(path.join(h!.workspace, 'page.html'), 'utf8')).toBe('hello');
  }, 60_000);

  it('a model that keeps sending them is stopped by the six-in-a-row guard', async () => {
    script = () => write(new RawArguments(BROKEN));
    const t = await turn(ASK);
    expect(t.events.filter((e) => e.eventType === 'unknown_tool_loop_stopped').length).toBeGreaterThanOrEqual(1);
    expect(t.toolRows.filter((r) => r.toolName === 'write_file')).toHaveLength(0);
  }, 60_000);
});

describe('null where a text is needed', () => {
  it('is refused before any card: no file is named "null"', async () => {
    script = (_call, n) => (n === 1 ? write({ filePath: null, content: 'hello' }) : { text: 'I need a name for it.' });
    const t = await turn(ASK);
    expect(t.approvals).toHaveLength(0);
    expect(t.toolRows.filter((r) => r.toolName === 'write_file')).toHaveLength(0);
    expect(h!.workspaceFiles()).toEqual([]);
    expect(t.results[0]).toMatch(/^Validation failed for tool "write_file":\n  - filePath: expected text, got null\nExpected parameters: /);
  }, 60_000);
});

describe('what the library converts', () => {
  const str = { type: 'string' }; const list = { type: 'array', items: str }; const int = { type: 'integer' }; const num = { type: 'number' };
  /** The refusal, or the arguments the tool would get: the library's own conversion, then ours. */
  const outcome = (type: object, value: unknown, required = true): unknown => {
    const sent = { v: value };
    const used = validateToolArguments({ name: 'x', description: '', parameters: { type: 'object', properties: { v: type }, required: required ? ['v'] : [] } } as never, { type: 'toolCall', id: '1', name: 'x', arguments: sent } as never) as unknown;
    return guessedArguments('x', sent, used) ?? used;
  };

  it.each<[string, object, unknown, RegExp]>([
    ['null for a text', str, null, /v: expected text, got null/],
    ['null in a list of texts', list, ['a', null], /v\.1: expected text, got null/],
    ['null for a list', list, null, /v: expected a list, got null/],
    ['several addresses in one text', list, 'a@x.com, b@y.com', /v: expected a list, got text/],
    ['a list cut off', list, '["a","b', /v: expected a list, got text/],
    ['a list, where it may also be null', { anyOf: [list, { type: 'null' }] }, 'a, b', /v: expected a list, got text/],
    ['a fraction for a whole number', int, 3.5, /v: expected a whole number, got 3\.5/],
    ['a fraction as text', int, '3.5', /v: expected a whole number, got 3\.5/],
    ['nothing for a number', num, '', /v: expected a number, got empty text/],
    ['null deep inside', { type: 'array', items: { type: 'object', properties: { t: str }, required: ['t'] } }, [{ t: null }], /v\.0\.t: expected text, got null/],
  ])('%s is refused, as an argument error', (_what, type, value, why) => {
    const said = outcome(type, value);
    expect(said).toMatch(why);
    expect(isArgumentError(String(said))).toBe(true);
  });

  it.each<[string, object, unknown, unknown, boolean]>([
    ['a number as text', num, '5', { v: 5 }, true], ['a whole number as text', int, ' 12 ', { v: 12 }, true], ['a number for a text', str, 3, { v: '3' }, true],
    ['yes as 1', { type: 'boolean' }, 1, { v: true }, true], ['an optional null', str, null, {}, false], ['a null that is allowed', { type: ['string', 'null'] }, null, { v: null }, true], ['a list', list, ['a'], { v: ['a'] }, true],
  ])('%s is read as meant', (_what, type, value, used, required) => { expect(outcome(type, value, required)).toEqual(used); });
});

describe('an argument error in the window of the model', () => {
  it('leaves out arguments the model still has in front of it, and touches no other text', () => {
    expect(shortArgumentError('Validation failed for tool "x":\n  - a: missing\n\nReceived arguments:\n{ "b": 1 }')).toBe('Validation failed for tool "x":\n  - a: missing');
    expect(shortArgumentError('NOT DONE: you declined this.\n\nReceived arguments:\n{}')).toBe('NOT DONE: you declined this.\n\nReceived arguments:\n{}');
  });
});
