/**
 * A tool call a local model WROTE AS TEXT on an OpenAI-compatible engine (llama-swap, Strata, LocalAI, llama.cpp
 * server) is turned into the call it is, in the stream, before the agent loop reads it. The Ollama transport has done
 * this since Build 161 (piOllamaNativeFetch); the other local engines passed the text on, so the action never ran and
 * the turn spent a second model call on a correction.
 *
 * The rules are the Ollama transport's, unchanged:
 *  - only when the reply is NOTHING BUT the call(s): complete JSON, optionally in one code fence. A call the model
 *    shows inside a sentence, or follows with prose, stays text;
 *  - only when no native tool call came in the same reply, and never from a reply the token limit cut off;
 *  - only a call to a tool offered in this request, parsed by parseInlineToolCalls (same caps, same refusals);
 *  - a well-formed call to an offered tool that only lacks a required argument goes through as a call, so the agent
 *    loop's own validation tells the model what is missing.
 * The recovered call is an ordinary tool call from there on: every check that applies to a native call applies to it.
 *
 * To decide, a reply that starts like JSON or a code fence is held back until it ends (as on Ollama); any other reply
 * streams through untouched.
 */
import { parseInlineToolCalls } from './inlineToolCalls';
import { onlyCompleteJsonValues, singleInlineCall } from './piOllamaNativeFetch';
import type { ModelToolDefinition } from './modelBackend';

export interface TextCallRecovery {
  /** One line of the upstream SSE body (without its newline); returns the lines to pass on. */
  line(line: string): string[];
  /** The upstream body ended; returns anything still held. */
  end(): string[];
  /** How many tool calls were recovered from text in this reply. */
  readonly recovered: number;
}

function offeredTools(body: unknown): ModelToolDefinition[] | null {
  try {
    const parsed = JSON.parse(String(body)) as { stream?: unknown; tools?: unknown };
    if (parsed.stream !== true || !Array.isArray(parsed.tools)) return null;
    const tools: ModelToolDefinition[] = [];
    for (const item of parsed.tools as Array<{ function?: { name?: unknown; description?: unknown; parameters?: unknown } }>) {
      const fn = item?.function;
      if (typeof fn?.name !== 'string' || !fn.name) continue;
      tools.push({ name: fn.name, description: typeof fn.description === 'string' ? fn.description : '', parameters: (fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : { type: 'object' }) as Record<string, unknown> });
    }
    return tools.length ? tools : null;
  } catch { return null; }
}

const data = (payload: unknown): string => `data: ${JSON.stringify(payload)}`;
let recoveredCallSeq = 0;

/** A recovery for one streamed chat request, or null when the request offers no tools (nothing could be a call). */
export function createTextCallRecovery(requestBody: unknown): TextCallRecovery | null {
  const tools = offeredTools(requestBody);
  if (!tools) return null;
  const offeredNames = new Set(tools.map((t) => t.name));
  let mode: 'undecided' | 'holding' | 'streaming' = 'undecided';
  let held = '';
  let nativeCalls = 0;
  let finishHeld: Record<string, any> | null = null;
  let lastPayload: Record<string, any> | null = null;
  const tail: string[] = [];
  let flushed = false;
  let recovered = 0;

  const chunk = (delta: Record<string, unknown>, finish: string | null): Record<string, unknown> => {
    const { usage: _usage, choices: _choices, ...base } = (finishHeld ?? lastPayload ?? { object: 'chat.completion.chunk' }) as Record<string, unknown>;
    return { ...base, choices: [{ index: 0, delta, finish_reason: finish }] };
  };

  const flush = (): string[] => {
    if (flushed || (held === '' && !finishHeld)) return [];
    flushed = true;
    const out: string[] = [];
    const finishReason = finishHeld ? String(finishHeld.choices?.[0]?.finish_reason ?? '') : '';
    const recoverable = nativeCalls === 0 && mode === 'holding' && finishHeld !== null && finishReason !== 'length' && onlyCompleteJsonValues(held);
    const parsed = recoverable ? parseInlineToolCalls(held, tools) : { kind: 'none' as const };
    const incomplete = parsed.kind === 'failure' && parsed.code === 'invalid_arguments' ? singleInlineCall(held, offeredNames) : null;
    const calls = parsed.kind === 'calls' && parsed.calls.every((c) => offeredNames.has(c.name)) ? parsed.calls.map((c) => ({ name: c.name, arguments: c.arguments ?? {} }))
      : incomplete ? [incomplete] : [];
    if (calls.length > 0 && finishHeld) {
      recovered = calls.length;
      const stamp = Date.now().toString(36);
      out.push(data(chunk({ tool_calls: calls.map((c, index) => ({ index, id: `call_text_${stamp}_${recoveredCallSeq++}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) }, null)), '');
      finishHeld.choices[0].finish_reason = 'tool_calls';
    } else if (held !== '') {
      out.push(data(chunk({ content: held }, null)), '');
    }
    held = '';
    if (finishHeld) out.push(data(finishHeld), '');
    out.push(...tail);
    tail.length = 0;
    return out;
  };

  return {
    get recovered() { return recovered; },
    end: flush,
    line(line: string): string[] {
      if (mode === 'streaming' || flushed) return [line];
      const text = /^data:\s*(.*)$/.exec(line.trim())?.[1];
      if (text === undefined) return finishHeld && line.trim() === '' ? [] : [line];
      if (text === '[DONE]') return [...flush(), line];
      let payload: Record<string, any>;
      try { payload = JSON.parse(text); } catch { return [line]; }
      if (!payload || typeof payload !== 'object') return [line];
      if (finishHeld) { tail.push(line, ''); return []; }
      const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
      if (!choice || typeof choice !== 'object') return [line];
      lastPayload = payload;
      const delta = (choice.delta && typeof choice.delta === 'object' ? choice.delta : {}) as Record<string, unknown>;
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) nativeCalls += delta.tool_calls.length;
      const content = typeof delta.content === 'string' ? delta.content : '';
      if (!content && !choice.finish_reason) return [line];
      if (content) {
        held += content;
        if (mode === 'undecided') {
          const lead = held.trimStart();
          if (lead) mode = lead.startsWith('{') || lead.startsWith('```') ? 'holding' : 'streaming';
        }
        if (mode === 'streaming') {
          // Ordinary prose: everything held so far goes out with this chunk, and the rest of the reply streams through.
          const all = held;
          held = '';
          return [data({ ...payload, choices: [{ ...choice, delta: { ...delta, content: all } }, ...payload.choices.slice(1)] })];
        }
      }
      if (choice.finish_reason && held === '') return [line];
      // Held back: the text stays here; anything else the chunk carries (role, reasoning, a native call) goes on.
      const { content: _content, ...rest } = delta;
      const carriesMore = Object.values(rest).some((v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0));
      if (choice.finish_reason) {
        finishHeld = { ...payload, choices: [{ ...choice, delta: {} }, ...payload.choices.slice(1)] };
        return carriesMore ? [data(chunk(rest, null))] : [];
      }
      return carriesMore ? [data({ ...payload, choices: [{ ...choice, delta: rest }, ...payload.choices.slice(1)] })] : [];
    },
  };
}
