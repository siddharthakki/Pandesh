/**
 * A whole Pi turn on a free cloud model — history, tools and tool results included — happens only when the user chose
 * it: a cloud model picked before the chat (`cloudChatApproved` frozen at submit), or "yes" to Pandesh's offer after
 * every local model failed (escalation.ts). Before anything is sent, the same refusals as the one-message path apply:
 * the key must have been delivered to Core and the frozen spend policy must prove the model free. No fallback.
 */
import type { AttemptContextRecord } from '../shared/wireTypes';
import type { CoreDatabase } from '../db/connection';
import { liveCloudGrantForAttempt } from '../domain/missions';
import { ModelBackendError } from './modelBackend';
import { cloudProviderLabel, refuseCloudProviderBeforeFetch, refuseCloudSpendBeforeFetch } from './attemptModelBackend';
import { sharedCloudCredentials, type CloudCredentialStore } from './cloudCredentials';
import { createTextCallRecovery } from './openAiTextCallRecovery';
import { recordPromptCalibration } from './contextBudget';
import { doesNotFit, measureRequest } from './contextKeeper';

export interface PiCloudTarget {
  provider: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  /** Why this turn may run in the cloud: the user picked it, or approved Pandesh's offer. */
  why: 'picked_before_chat' | 'approved_offer' | 'mission_grant';
}

export function resolvePiCloudTarget(input: { provider: string; context?: AttemptContextRecord; credentials?: CloudCredentialStore; db?: CoreDatabase }): PiCloudTarget {
  const { provider, context } = input;
  const label = cloudProviderLabel(provider);
  if (!context || context.selectedProvider !== provider) {
    throw new ModelBackendError(`${label} turn refused: the attempt's frozen context does not name this provider. Nothing was sent.`, 'cloud_context_mismatch');
  }
  if (context.modelSelection?.cloudChatApproved !== true) {
    throw new ModelBackendError(`${label} turn refused: you did not choose a cloud model for this chat. Nothing was sent.`, 'cloud_chat_not_approved');
  }
  // A mission's cloud permission is read from the database, for this attempt, at this moment: a revoked, expired, never-given or
  // other-model grant refuses, whatever the frozen context says.
  if (context.modelSelection?.cloudChatSource === 'mission_grant') {
    const grant = input.db ? liveCloudGrantForAttempt(input.db, context.attemptId) : null;
    if (!grant || grant.provider !== provider || grant.model !== context.selectedModel) {
      throw new ModelBackendError(`${label} turn refused: this mission has no live cloud permission for ${context.selectedModel}. Nothing was sent.`, 'cloud_chat_not_approved');
    }
  }
  const credential = refuseCloudProviderBeforeFetch(context, input.credentials ?? sharedCloudCredentials, provider);
  refuseCloudSpendBeforeFetch(context);
  return {
    provider,
    label,
    baseUrl: credential.baseUrl.replace(/\/$/, ''),
    apiKey: credential.apiKey,
    why: context.modelSelection?.cloudChatSource === 'mission_grant' ? 'mission_grant' : context.modelSelection?.cloudChatSource === 'approved_offer' ? 'approved_offer' : 'picked_before_chat',
  };
}

export interface PiCloudCall {
  provider: string;
  status: number | 'error';
  totalMs: number;
  promptTokens?: number;
  outputTokens?: number;
  error?: string;
  /** The provider's finish_reason ('stop', 'length', 'tool_calls'...); absent when the stream ended without one. */
  finishReason?: string;
  /** Answer text and reasoning ("thinking") characters the model produced, and tool calls it issued. */
  textChars?: number;
  reasoningChars?: number;
  toolCalls?: number;
  /** The output budget this call asked for (max_tokens / max_completion_tokens). */
  maxTokens?: number;
  /** Characters sent by section (local engines). */
  chars?: { system: number; history: number; tools: number };
  /** Tool calls the model wrote as text that were turned into calls (local engines only; see openAiTextCallRecovery). */
  inlineToolCallsRecovered?: number;
}

/** OpenAI-compatible providers put reasoning in one of these fields (the same list Pi reads). */
const REASONING_FIELDS = ['reasoning_content', 'reasoning', 'reasoning_text'] as const;

/** Accumulates one OpenAI-compatible chat completion (streamed chunks or a whole body) into a PiCloudCall's counts. */
class CompletionTally {
  finishReason?: string;
  textChars = 0;
  reasoningChars = 0;
  private toolIds = new Set<string>();
  promptTokens?: number;
  outputTokens?: number;
  add(payload: any): void {
    if (payload?.usage) { this.promptTokens = payload.usage.prompt_tokens ?? this.promptTokens; this.outputTokens = payload.usage.completion_tokens ?? this.outputTokens; }
    const choice = payload?.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) this.finishReason = String(choice.finish_reason);
    const part = choice.delta ?? choice.message ?? {};
    if (typeof part.content === 'string') this.textChars += part.content.length;
    const reasoning = REASONING_FIELDS.map((f) => part[f]).find((v) => typeof v === 'string' && v.length > 0);
    if (reasoning) this.reasoningChars += reasoning.length;
    for (const [i, call] of (Array.isArray(part.tool_calls) ? part.tool_calls : []).entries()) this.toolIds.add(String(call?.id ?? call?.index ?? i));
  }
  counts() {
    return { finishReason: this.finishReason, textChars: this.textChars, reasoningChars: this.reasoningChars, toolCalls: this.toolIds.size, promptTokens: this.promptTokens, outputTokens: this.outputTokens };
  }
}

function requestedMaxTokens(body: unknown): number | undefined {
  try { const b = JSON.parse(String(body)); const n = b.max_completion_tokens ?? b.max_tokens; return typeof n === 'number' ? n : undefined; } catch { return undefined; }
}

/**
 * The fetch a cloud Pi turn uses: plain HTTPS to the provider, with each call's outcome recorded (no body, no key).
 * A streamed answer is passed through unchanged and read on the way (Build 246): its finish_reason and how much was text
 * and how much reasoning are reported when the stream ends, so "thought until the budget ran out" is recorded, not guessed.
 */
/** The message an OpenAI-compatible server put in its error body (`{ error: { message } }` or `{ message }`), else the text. */
export function providerErrorMessage(body: string): string | undefined {
  const text = body.trim();
  if (!text) return undefined;
  try {
    const j = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const m = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message;
    if (typeof m === 'string' && m.trim()) return m.trim().slice(0, 300);
  } catch { /* not JSON */ }
  return text.replace(/\s+/g, ' ').slice(0, 300);
}

/**
 * Build 250 (production 2026-12-02: a GLM turn waited 6 minutes with no data and nothing ended it): the longest a call may
 * go without receiving anything, before the answer starts and between streamed chunks. Thinking models stream their
 * reasoning as they go, so silence this long is a stalled provider, not a slow answer. Cloud 120 s; a local engine may
 * first have to load a model (minutes for a big one), so it gets longer. PANDESH_MODEL_SILENCE_LIMIT_MS overrides both.
 */
export const CLOUD_SILENCE_LIMIT_MS = 120_000;
export const LOCAL_ENGINE_SILENCE_LIMIT_MS = 600_000;
export class ModelSilenceError extends Error {
  constructor(readonly provider: string, readonly waitedMs: number, readonly phase: 'response' | 'stream') {
    super(`no data from ${provider} for ${Math.round(waitedMs / 1000)} s ${phase === 'response' ? 'waiting for the answer to start' : 'in the middle of the answer'}: the call was stopped`);
    this.name = 'ModelSilenceError';
  }
}

/**
 * Build 304: what a local engine is asked for when the request says nothing about thinking. Ollama turns run with thinking
 * off (piOllamaNativeFetch), but requests to other engines carried no setting at all, so a model whose own default is
 * HIGH (Qwen4 on Strata, 2026-12-08) thought at full effort: one call ran 189 s and returned nothing. "low" is a value
 * every OpenAI-compatible server accepts or ignores.
 */
export const LOCAL_ENGINE_REASONING_EFFORT = 'low';
/**
 * The deep lane (reasoningLane.ts: the person asked for thinking, or this is the one retry after an unfinished turn) asks
 * for "medium". Never higher: "high" is the setting that ran 189 s and returned nothing.
 */
export const LOCAL_ENGINE_DEEP_REASONING_EFFORT = 'medium';
export function localEngineReasoningEffort(lane: 'fast' | 'deep'): string {
  return lane === 'deep' ? LOCAL_ENGINE_DEEP_REASONING_EFFORT : LOCAL_ENGINE_REASONING_EFFORT;
}

/** The request body with reasoning_effort added when it is a chat request that does not set one; otherwise unchanged. */
export function withDefaultReasoningEffort(body: unknown, effort: string, words: Readonly<Record<string, number>> | null = null): unknown {
  if (typeof body !== 'string' || !body.startsWith('{')) return body;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (!Array.isArray(parsed.messages)) return body;
    const calm = words && parsed.temperature == null ? words : null;
    if (parsed.reasoning_effort != null) return calm ? JSON.stringify({ ...parsed, ...calm }) : body;
    return JSON.stringify({ ...parsed, reasoning_effort: effort, ...(calm ?? {}) });
  } catch { return body; }
}

/**
 * Local engines (Build 326): the long limit above is kept only for the wait before the first output (the engine may still be
 * loading the model or reading a big prompt). Once output has started, silence this long is a stuck engine, as on Ollama
 * (piOllamaNativeFetch: 120 s, 300 s when tools are offered, because a tool call arrives whole).
 */
export const LOCAL_ENGINE_IDLE_LIMIT_MS = 120_000;
export const LOCAL_ENGINE_TOOL_IDLE_LIMIT_MS = 300_000;

/** True when the request body offers tools to the model. */
function requestOffersTools(body: unknown): boolean {
  try { const b = JSON.parse(String(body)); return Array.isArray(b?.tools) && b.tools.length > 0; } catch { return false; }
}

export interface PiCloudStallInfo { provider: string; waitedMs: number; phase: 'response' | 'stream'; midReply: boolean }

export function createPiCloudFetch(options: {
  provider: string; fetchFn?: typeof fetch; onCall?: (call: PiCloudCall) => void; noRedirects?: boolean; silenceLimitMs?: number; defaultReasoningEffort?: string;
  /** How the model picks its words where the request does not say; null keeps the setting of the engine. */
  wordChoice?: () => Readonly<Record<string, number>> | null;
  /** Silence allowed once output has started (between streamed chunks); default: the same as silenceLimitMs. */
  idleLimitMs?: number;
  /** Same, when the request offers tools. */
  toolIdleLimitMs?: number;
  /** Called once when a call is stopped for silence (no retry is made). */
  onStall?: (info: PiCloudStallInfo) => void;
  /** Local engines only: a streamed reply that is nothing but a tool call written as text becomes that call. Off for cloud. */
  recoverTextToolCalls?: boolean;
  /** Local engines only: the real window, and the name the model's measured characters per token are kept under. A request that does not fit is not sent. */
  window?: { model: string; tokens: () => number };
}): typeof fetch {
  const base = options.fetchFn ?? fetch;
  const envLimit = Number(process.env.PANDESH_MODEL_SILENCE_LIMIT_MS);
  const silenceMs = envLimit > 0 ? envLimit : (options.silenceLimitMs ?? CLOUD_SILENCE_LIMIT_MS);
  const plainIdleMs = envLimit > 0 ? envLimit : (options.idleLimitMs ?? silenceMs);
  const toolIdleMs = envLimit > 0 ? envLimit : (options.toolIdleLimitMs ?? plainIdleMs);
  const announceStall = (error: unknown, midReply: boolean) => {
    if (!(error instanceof ModelSilenceError)) return;
    try { options.onStall?.({ provider: error.provider, waitedMs: error.waitedMs, phase: error.phase, midReply }); } catch { /* status only */ }
  };
  return (async (input: any, rawInit?: any) => {
    // Build 249 (review): a local engine's calls never follow a redirect (it could lead off this PC).
    // Build 250: the call is also stopped when nothing arrives for silenceMs; the turn's own Stop still works.
    const silence = new AbortController();
    const signal = rawInit?.signal ? AbortSignal.any([rawInit.signal, silence.signal]) : silence.signal;
    const init = { ...(rawInit ?? {}), signal, ...(options.noRedirects ? { redirect: 'error' } : {}), ...(options.defaultReasoningEffort && rawInit?.body != null ? { body: withDefaultReasoningEffort(rawInit.body, options.defaultReasoningEffort, options.wordChoice?.() ?? null) } : {}) };
    const started = Date.now();
    const maxTokens = requestedMaxTokens(init?.body);
    let sent: ReturnType<typeof measureRequest> | null = null;
    if (options.window && init?.body) { try { sent = measureRequest({ ...JSON.parse(String(init.body)), model: options.window.model }); } catch { /* not a chat request */ } }
    const onCall = (call: PiCloudCall) => {
      if (sent && !sent.total.images && call.promptTokens) recordPromptCalibration(options.window!.model, sent.total.chars, call.promptTokens, sent.total.dense);
      options.onCall?.({ ...call, ...(sent ? { chars: { system: sent.system.chars, history: sent.history.chars, tools: sent.tools.chars } } : {}) });
    };
    const tooLong = sent ? doesNotFit(sent.tokens, options.window!.tokens()) : null;
    if (tooLong) {
      onCall({ provider: options.provider, status: 400, totalMs: 0, maxTokens, error: tooLong });
      return new Response(JSON.stringify({ error: { message: tooLong, type: 'context_length_exceeded' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    try {
      const waiting = setTimeout(() => silence.abort(new ModelSilenceError(options.provider, silenceMs, 'response')), silenceMs);
      let response: Response;
      try { response = await base(input, init); } finally { clearTimeout(waiting); }
      const streamed = Boolean(init?.body && /"stream"\s*:\s*true/.test(String(init.body)));
      if (!streamed || !response.ok || !response.body) {
        // Build 250 (review): a whole (non-streamed) answer or an error body is read here under the same silence limit,
        // so a provider that sends headers and then stalls is stopped too. The caller gets the body already read.
        const bodyTimer = setTimeout(() => silence.abort(new ModelSilenceError(options.provider, silenceMs, 'stream')), silenceMs);
        let text = '';
        try { text = await response.text(); } finally { clearTimeout(bodyTimer); }
        const tally = new CompletionTally();
        if (!streamed && response.ok) { try { tally.add(JSON.parse(text)); } catch { /* not JSON */ } }
        // Build 249: a refused call keeps the server's own reason ("request (5015 tokens) exceeds the available context size").
        const error = !response.ok ? providerErrorMessage(text) : undefined;
        onCall({ provider: options.provider, status: response.status, totalMs: Date.now() - started, maxTokens, ...tally.counts(), ...(error ? { error } : {}) });
        return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
      }
      const tally = new CompletionTally();
      const decoder = new TextDecoder();
      let pending = '';
      const scan = (line: string) => {
        const data = /^data:\s*(.*)$/.exec(line.trim())?.[1];
        if (!data || data === '[DONE]') return;
        try { tally.add(JSON.parse(data)); } catch { /* a partial or non-JSON line */ }
      };
      const recovery = options.recoverTextToolCalls ? createTextCallRecovery(init?.body) : null;
      let reported = false;
      const report = (extra: Partial<PiCloudCall> = {}) => {
        if (reported) return;
        reported = true;
        onCall({ provider: options.provider, status: response.status, totalMs: Date.now() - started, maxTokens, ...tally.counts(), ...(recovery?.recovered ? { inlineToolCallsRecovered: recovery.recovered } : {}), ...extra });
      };
      const reader = response.body.getReader();
      const encoder = new TextEncoder();
      const idleMs = requestOffersTools(init?.body) ? Math.max(plainIdleMs, toolIdleMs) : plainIdleMs;
      let sawChunk = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
         // With text-call recovery a read may give nothing to pass on yet (the reply is held until it ends): read on, as a
         // pull that enqueues nothing is not called again.
         for (;;) {
          let quiet: ReturnType<typeof setTimeout> | undefined;
          // Before the first chunk the long limit applies; after it, the idle limit.
          const limitMs = sawChunk ? idleMs : silenceMs;
          try {
            const { done, value } = await Promise.race([
              reader.read(),
              new Promise<never>((_, reject) => { quiet = setTimeout(() => reject(new ModelSilenceError(options.provider, limitMs, 'stream')), limitMs); }),
            ]);
            clearTimeout(quiet);
            if (!done) sawChunk = true;
            if (done && recovery) {
              const rest = [...(pending ? recovery.line(pending) : []), ...recovery.end()];
              pending = '';
              for (const line of rest) scan(line);
              if (rest.length) controller.enqueue(encoder.encode(rest.map((line) => `${line}\n`).join('')));
              report(); controller.close(); return;
            }
            if (done) { scan(pending); pending = ''; report(); controller.close(); return; }
            let nl: number;
            if (recovery) {
              pending += decoder.decode(value, { stream: true });
              const out: string[] = [];
              while ((nl = pending.indexOf('\n')) >= 0) { out.push(...recovery.line(pending.slice(0, nl))); pending = pending.slice(nl + 1); }
              if (out.length === 0) continue;
              for (const line of out) scan(line);
              controller.enqueue(encoder.encode(out.map((line) => `${line}\n`).join('')));
              return;
            }
            controller.enqueue(value);
            pending += decoder.decode(value, { stream: true });
            while ((nl = pending.indexOf('\n')) >= 0) { scan(pending.slice(0, nl)); pending = pending.slice(nl + 1); }
            return;
          } catch (error) {
            clearTimeout(quiet);
            if (error instanceof ModelSilenceError) { announceStall(error, sawChunk); try { silence.abort(error); await reader.cancel(error.message); } catch { /* already closed */ } }
            report({ status: 'error', error: error instanceof Error ? error.message : String(error) });
            controller.error(error);
            return;
          }
         }
        },
        cancel(reason) {
          report({ error: 'stream cancelled' });
          return reader.cancel(reason);
        },
      });
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) {
      // A silence stop surfaces as the abort reason: report the cause, not "This operation was aborted".
      const cause = silence.signal.aborted && silence.signal.reason instanceof ModelSilenceError ? silence.signal.reason : error;
      announceStall(cause, false);
      onCall({ provider: options.provider, status: 'error', totalMs: Date.now() - started, maxTokens, error: cause instanceof Error ? cause.message : String(cause) });
      throw cause;
    }
  }) as typeof fetch;
}
