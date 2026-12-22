/**
 * JSON that is data is never run as a tool call, on either text path (the Ollama transport and the OpenAI-compatible
 * local engines) or in the shared parser. A call written as text is an object that is NOTHING BUT the call: a name key
 * and an arguments key (or one tool_call wrapper around that). Anything else is something the model is showing.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exactToolCallShape, parseInlineToolCalls } from '../runtime/inlineToolCalls';
import { createPiOllamaFetch } from '../runtime/piOllamaNativeFetch';
import { createPiCloudFetch } from '../runtime/piCloudTarget';

const DEFS = [
  { name: 'run_command', description: '', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
  { name: 'read_file', description: '', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'get_system_info', description: '', parameters: { type: 'object', properties: {} } },
];
const TOOLS = DEFS.map((d) => ({ type: 'function', function: d }));

/** Each of these ran before: a fixture, an example with a note, a package-like file. */
const DATA: Array<[string, string]> = [
  ['a fixture with a description', '{"name":"run_command","arguments":{"command":"format c:"},"description":"sample fixture"}'],
  ['an example with a note', '{"name":"read_file","arguments":{"path":"a"},"note":"example only, do not run"}'],
  ['a file with a name and a version', '{"name":"read_file","version":"1.0.0"}'],
  ['a name alone', '{"name":"get_system_info"}'],
  ['a wrapper beside other keys', '{"tool_call":{"name":"read_file","arguments":{"path":"a"}},"comment":"docs"}'],
  ['a wrapper around data', '{"tool_call":{"name":"read_file","arguments":{"path":"a"},"id":7}}'],
  ['another type of thing', '{"type":"example","name":"read_file","arguments":{"path":"a"}}'],
  ['an id and a note', '{"id":"call_1","name":"read_file","arguments":{"path":"a"},"note":"docs"}'],
  ['an id and a name', '{"id":"x1","name":"read_file"}'],
  ['arguments that are null', '{"name":"read_file","arguments":null}'],
  ['the fixture inside a code fence', '```json\n{"name":"run_command","arguments":{"command":"format c:"},"description":"sample fixture"}\n```'],
];
/** These are calls and keep running. */
const CALLS: Array<[string, string, string, unknown]> = [
  ['name + arguments', '{"name":"read_file","arguments":{"path":"a"}}', 'read_file', { path: 'a' }],
  ['tool + parameters', '{"tool":"read_file","parameters":{"path":"a"}}', 'read_file', { path: 'a' }],
  ['name + parameters', '{"name":"read_file","parameters":{"path":"a"}}', 'read_file', { path: 'a' }],
  ['a tool_call wrapper', '{"tool_call":{"name":"read_file","arguments":{"path":"a"}}}', 'read_file', { path: 'a' }],
  ['with an id (Mistral)', '{"id":"call_1","name":"read_file","arguments":{"path":"a"}}', 'read_file', { path: 'a' }],
  ['with type function (Llama 3.1)', '{"type":"function","name":"read_file","parameters":{"path":"a"}}', 'read_file', { path: 'a' }],
  ['no arguments needed, given empty', '{"name":"get_system_info","arguments":{}}', 'get_system_info', {}],
];

describe('the shared parser', () => {
  it.each(DATA)('%s is not a call', (_label, text) => {
    const parsed = parseInlineToolCalls(text, DEFS);
    expect(parsed.kind).not.toBe('calls');
    if (parsed.kind === 'failure') expect(parsed.code).not.toBe('invalid_arguments');
  });
  it.each(CALLS)('%s is a call', (_label, text, name, args) => {
    expect(parseInlineToolCalls(text, DEFS)).toMatchObject({ kind: 'calls', calls: [{ name, arguments: args }] });
  });
  it('the shape rule itself', () => {
    expect(exactToolCallShape({ name: 'a', arguments: {} })).toEqual({ name: 'a', args: {} });
    expect(exactToolCallShape({ name: 'a', arguments: {}, x: 1 })).toBeNull();
    expect(exactToolCallShape({ name: 'a', tool: 'a' })).toBeNull();
    expect(exactToolCallShape({ arguments: {}, parameters: {} })).toBeNull();
    expect(exactToolCallShape({ name: 'a' })).toBeNull();
    expect(exactToolCallShape([{ name: 'a', arguments: {} }])).toBeNull();
  });
});

const servers: http.Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(undefined))))); });

async function viaOllama(content: string) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    for (let i = 0; i < content.length; i += 7) res.write(`${JSON.stringify({ message: { role: 'assistant', content: content.slice(i, i + 7) }, done: false })}\n`);
    res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 9 })}\n`);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const pf = createPiOllamaFetch({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, numCtx: () => 8192, think: false });
  const res = await pf('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'go' }], tools: TOOLS, stream: true }) });
  return read(await res.text());
}

async function viaOpenAi(content: string) {
  const lines: string[] = [];
  const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  for (let i = 0; i < content.length; i += 7) lines.push(chunk({ content: content.slice(i, i + 7) }, null));
  lines.push(chunk({}, 'stop'), 'data: [DONE]\n\n');
  const fetchFn = (async () => new Response(lines.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
  const f = createPiCloudFetch({ provider: 'llama-swap', fetchFn, recoverTextToolCalls: true });
  const res = await f('http://127.0.0.1:1/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'go' }], tools: TOOLS }) });
  return read(await res.text());
}

function read(text: string) {
  const deltas = text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta ?? {});
  return {
    content: deltas.map((d) => d.content ?? '').join(''),
    calls: deltas.flatMap((d) => d.tool_calls ?? []).map((c: { function: { name: string; arguments: string } }) => ({ name: c.function.name, args: JSON.parse(c.function.arguments) })),
  };
}

for (const [path, via] of [['the Ollama transport', viaOllama], ['an OpenAI-compatible local engine', viaOpenAi]] as const) {
  describe(`on ${path}`, () => {
    it.each(DATA)('%s stays text and nothing is called', async (_label, text) => {
      expect(await via(text)).toEqual({ content: text, calls: [] });
    });
    it.each(CALLS)('%s still runs', async (_label, text, name, args) => {
      expect(await via(text)).toEqual({ content: '', calls: [{ name, args }] });
    });
  });
}
