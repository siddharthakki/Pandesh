import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A scripted local server speaking Ollama's native /api/chat (Pi's transport) that stands in for Ollama in Pi engine tests. It records the context the
 * engine assembles for every model call (system prompt, messages, offered tool names) and answers with whatever the
 * test's script returns: plain text or one tool call. Nothing leaves the machine.
 */

export interface ScriptedModelCall {
  /** The model the engine asked for. */
  model?: string;
  system: string;
  messages: Array<{ role: string; content: unknown; tool_calls?: Array<{ function: { name: string; arguments: unknown } }> }>;
  tools: string[];
  /** The definitions as they went over the wire. */
  toolDefs?: unknown[];
  /** The window the call asked Ollama for. */
  numCtx?: number;
}

/**
 * What the script answers one model call with. Besides plain text and tool calls (args may be a raw string, which is how a
 * model's malformed arguments arrive), it can fail the HTTP call (`status`: 500, 429, ...), stall (`stall`: headers sent,
 * then silence until the client gives up or the server closes) or send an arbitrary message frame (`raw`). `frames` are sent as
 * they are, the last one included (done_reason, a call in the closing frame); with `drop` the connection breaks after them.
 */
export type ScriptedReply =
  | { text: string; /** Ended at the length limit, not by itself. */ cutOff?: boolean }
  | { tool: { name: string; args: unknown } }
  | { tools: Array<{ name: string; args: unknown }> }
  | { status: number; body?: string }
  | { stall: true }
  | { frames: Array<Record<string, unknown>>; drop?: true }
  | { raw: Record<string, unknown>; error?: string };

export interface ScriptedOllama {
  url: string;
  calls: ScriptedModelCall[];
  /** Calls the client dropped before the server finished (a stalled call the engine cancelled counts here). */
  aborted: number;
  /** Forget the recorded calls and aborts (a shared server serves several tests). */
  reset(): void;
  close(): Promise<void>;
}

function frame(res: http.ServerResponse, message: Record<string, unknown>, done: boolean, reason = 'stop') {
  res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: reason, prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
}

/** The text of the last user message in a call, lower-cased (what most scripts branch on). */
export function lastUserText(call: ScriptedModelCall): string {
  const user = [...call.messages].reverse().find((m) => m.role === 'user');
  return JSON.stringify(user?.content ?? '').toLowerCase();
}

/** True when the most recent message is a tool result (the model is being asked to continue after a tool ran). */
export function afterToolResult(call: ScriptedModelCall): string | null {
  const last = call.messages[call.messages.length - 1];
  if (last?.role !== 'tool') return null;
  return typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
}

/** A single question outside the chat (/api/generate with a prompt): what it carried. */
export interface ScriptedQuestion { system: string; prompt: string }

export async function startScriptedOllama(script: (call: ScriptedModelCall) => ScriptedReply, options: { show?: Record<string, unknown>; generate?: (q: ScriptedQuestion) => string | undefined } = {}): Promise<ScriptedOllama> {
  const calls: ScriptedModelCall[] = [];
  const state = { aborted: 0 };
  const loaded = new Set<string>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) {
        const q = JSON.parse(body || '{}') as { model?: string; prompt?: string; system?: string };
        if (q.model) loaded.add(q.model);
        const answer = q.prompt && options.generate ? options.generate({ system: q.system ?? '', prompt: q.prompt }) : undefined;
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(answer === undefined ? '{}' : JSON.stringify({ response: answer, done_reason: 'stop' })); return;
      }
      // A test that answers single questions also gets a server that says what it loaded, as the real one does.
      if (req.url?.startsWith('/api/ps') && options.generate && loaded.size) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [...loaded].map((name) => ({ name })) })); return; }
      // What real Ollama says about a model stored on this PC (no remote_host): routeLocality.ts asks.
      if (req.url?.startsWith('/api/show')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ details: { format: 'gguf' }, ...options.show })); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      const payload = JSON.parse(body);
      const messages = payload.messages as ScriptedModelCall['messages'];
      const call: ScriptedModelCall = {
        model: String(payload.model ?? ''),
        system: String(messages.find((m) => m.role === 'system' || m.role === 'developer')?.content ?? ''),
        messages: messages.filter((m) => m.role !== 'system' && m.role !== 'developer'),
        tools: (payload.tools ?? []).map((t: any) => t.function.name), toolDefs: payload.tools ?? [], numCtx: payload.options?.num_ctx,
      };
      calls.push(call);
      const reply = script(call);
      if ('status' in reply) { res.writeHead(reply.status, { 'content-type': 'application/json' }); res.end(reply.body ?? JSON.stringify({ error: `scripted ${reply.status}` })); return; }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if ('stall' in reply) { res.on('close', () => { if (!res.writableEnded) state.aborted += 1; }); res.write(''); return; }
      if ('frames' in reply) {
        for (const f of reply.frames) res.write(`${JSON.stringify({ model: 'fake', done: false, ...f })}\n`);
        if (reply.drop) setTimeout(() => res.destroy(), 30); else res.end();
        return;
      }
      if ('raw' in reply) { frame(res, reply.raw, false); if (reply.error) { res.write(`${JSON.stringify({ error: reply.error })}\n`); res.end(); return; } frame(res, {}, true); res.end(); return; }
      if ('tool' in reply) frame(res, { tool_calls: [{ function: { name: reply.tool.name, arguments: reply.tool.args } }] }, false);
      else if ('tools' in reply) frame(res, { tool_calls: reply.tools.map((t) => ({ function: { name: t.name, arguments: t.args } })) }, false);
      else if (reply.cutOff) { frame(res, { content: reply.text }, false); frame(res, {}, true, 'length'); res.end(); return; }
      else frame(res, { content: reply.text }, false);
      frame(res, {}, true);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    get aborted() { return state.aborted; },
    reset: () => { calls.length = 0; state.aborted = 0; },
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  };
}
