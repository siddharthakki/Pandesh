import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ScriptedModelCall, ScriptedReply } from './scriptedOllama';

/**
 * Build 249: a scripted local server speaking the OpenAI-compatible API (`/v1/models`, streamed and plain
 * `/v1/chat/completions`), standing in for llama-swap / LocalAI / llama.cpp server in engine tests. Like scriptedOllama
 * it records what the engine sends and answers with the test's script. Nothing leaves the machine.
 */
/** Argument text sent exactly as written, also when it is not valid JSON: `args: new RawArguments('{"a": ')`. */
export class RawArguments { constructor(readonly text: string) {} }
const argumentText = (args: unknown): string => (args instanceof RawArguments ? args.text : JSON.stringify(args));

export interface ScriptedOpenAI {
  url: string;
  calls: Array<ScriptedModelCall & { model: string; maxTokens?: number; reasoningEffort?: string }>;
  /** Slice 332: 1-token load probes seen, /running requests seen, and what /running answers (404 when unset). */
  probes: number;
  runningRequests: number;
  running?: () => { status: number; list?: Array<{ model: string; state: string }> };
  close(): Promise<void>;
}

/** A server refusal, as llama.cpp sends one (`{ error: { code, message, type } }`). */
export type ScriptedHttpError = { httpError: { status: number; message: string } };

/** Build 250: a reasoning model that spends every token thinking (LocalAI, thinking off): reasoning only, length, no text. */
export type ScriptedThoughtOnly = { thoughtOnly: string };

/**
 * Build 249 (review): optional engine metadata. `meta` adds fields to a model's `/v1/models` entry (llama-swap style);
 * `capabilities` answers LocalAI's `/v1/models/capabilities` (404 when absent, like other engines); `redirectTo`
 * answers every request with a 302 to that address.
 */
export interface ScriptedOpenAIOptions {
  meta?: Record<string, Record<string, unknown>>;
  capabilities?: Record<string, string[] | null>;
  redirectTo?: string;
  /** Build 326: llama.cpp /props n_ctx per model (served at /upstream/<model>/props, llama-swap style); 404 when absent. */
  nCtx?: Record<string, number>;
}

export async function startScriptedOpenAI(models: string[], script: (call: ScriptedModelCall & { model: string }) => ScriptedReply | ScriptedHttpError | ScriptedThoughtOnly, options: ScriptedOpenAIOptions = {}): Promise<ScriptedOpenAI> {
  const calls: Array<ScriptedModelCall & { model: string; maxTokens?: number; reasoningEffort?: string }> = [];
  const state = { probes: 0, runningRequests: 0 };
  const handle: { running?: ScriptedOpenAI['running'] } = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (options.redirectTo) { res.writeHead(302, { location: options.redirectTo }); res.end(); return; }
      if (req.url?.startsWith('/running')) {
        state.runningRequests++;
        const r = handle.running?.();
        if (!r) { res.writeHead(404); res.end(); return; }
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ running: r.list ?? [] }));
        return;
      }
      const propsOf = /^\/upstream\/([^/]+)\/props/.exec(req.url ?? '');
      if (propsOf) {
        const n = options.nCtx?.[decodeURIComponent(propsOf[1])];
        if (!n) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ default_generation_settings: { n_ctx: n } }));
        return;
      }
      if (req.url?.startsWith('/v1/models/capabilities')) {
        if (!options.capabilities) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model', capabilities: options.capabilities![id] ?? null })) }));
        return;
      }
      if (req.url?.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model', ...(options.meta?.[id] ?? {}) })) }));
        return;
      }
      if (!req.url?.startsWith('/v1/chat/completions')) { res.writeHead(404); res.end(); return; }
      const payload = JSON.parse(body);
      if (!models.includes(payload.model)) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `model ${payload.model} not found` } })); return; }
      const messages = payload.messages as ScriptedModelCall['messages'];
      const call = {
        model: String(payload.model),
        system: String(messages.find((m) => m.role === 'system' || m.role === 'developer')?.content ?? ''),
        messages: messages.filter((m) => m.role !== 'system' && m.role !== 'developer'),
        tools: (payload.tools ?? []).map((t: any) => t.function.name),
        maxTokens: typeof payload.max_tokens === 'number' ? payload.max_tokens : typeof payload.max_completion_tokens === 'number' ? payload.max_completion_tokens : undefined,
        ...(typeof payload.reasoning_effort === 'string' ? { reasoningEffort: payload.reasoning_effort } : {}),
      };
      // The engine's own load probe (1 token, not streamed) is not a model call of the turn.
      const isProbe = payload.max_tokens === 1 && !payload.stream;
      if (isProbe) state.probes++; else calls.push(call);
      const scripted = isProbe ? { text: 'ok' } : script(call);
      if ('httpError' in scripted) {
        res.writeHead(scripted.httpError.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: scripted.httpError.status, message: scripted.httpError.message, type: 'exceed_context_size_error' } }));
        return;
      }
      if ('thoughtOnly' in scripted) {
        if (!payload.stream) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', model: payload.model, choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: '', reasoning_content: scripted.thoughtOnly } }], usage: { prompt_tokens: 1, completion_tokens: payload.max_tokens ?? 40 } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const sendT = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        sendT({ id: 'c1', object: 'chat.completion.chunk', model: payload.model, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: scripted.thoughtOnly }, finish_reason: null }] });
        sendT({ id: 'c1', object: 'chat.completion.chunk', model: payload.model, choices: [{ index: 0, delta: {}, finish_reason: 'length' }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const reply: ScriptedReply = scripted;
      const toolCalls = 'tool' in reply ? [reply.tool] : 'tools' in reply ? reply.tools : [];
      if (!payload.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: 'c1', object: 'chat.completion', model: payload.model,
          choices: [{ index: 0, finish_reason: toolCalls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: 'text' in reply ? reply.text : '', ...(toolCalls.length ? { tool_calls: toolCalls.map((t, i) => ({ id: `call_${i}`, type: 'function', function: { name: t.name, arguments: argumentText(t.args) } })) } : {}) } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      const chunk = (delta: Record<string, unknown>, finish: string | null) => ({ id: 'c1', object: 'chat.completion.chunk', model: payload.model, choices: [{ index: 0, delta, finish_reason: finish }] });
      if (toolCalls.length) {
        send(chunk({ role: 'assistant', tool_calls: toolCalls.map((t, i) => ({ index: i, id: `call_${calls.length}_${i}`, type: 'function', function: { name: t.name, arguments: argumentText(t.args) } })) }, null));
        send(chunk({}, 'tool_calls'));
      } else {
        send(chunk({ role: 'assistant', content: 'text' in reply ? reply.text : '' }, null));
        send(chunk({}, 'stop'));
      }
      send({ id: 'c1', object: 'chat.completion.chunk', model: payload.model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    get probes() { return state.probes; },
    set probes(n: number) { state.probes = n; },
    get runningRequests() { return state.runningRequests; },
    get running() { return handle.running; },
    set running(fn) { handle.running = fn; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
