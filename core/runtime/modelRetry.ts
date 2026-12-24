/**
 * A failed model call is sent again (2026-12-23).
 *
 * Before: one retry a turn, only behind a tool result, and not when the broken reply already held a call. A server that was busy for
 * two seconds ended a turn of thirty steps.
 *
 * The retry sits under the agent loop, around the stream of ONE model call: the loop sees a single reply that took longer. It runs the
 * calls of a reply only when that reply has ended well, and the request that goes out again is the same one, results included. So no
 * tool runs a second time because of a retry.
 *
 * Whether to try again is read from what happened, not from the words of the error: an answer of the 4xx kind (the key was refused, the
 * request is too long or not valid) comes back the same for the same request, a request that was never sent fails the same way again,
 * and a server that stayed silent for the whole allowance has had its second try in the transport.
 */

import { ModelSilenceError } from './piCloudTarget';
import { ModelStalledError } from './piOllamaNativeFetch';
import { loopAtEnd, loopNote, LOOP_WATCH_CHARS } from './replyRepetition';
import { rejectedCall } from './unreadableCall';

interface ReplyLike { stopReason?: string; errorMessage?: string; content?: Array<{ type?: string; text?: string }> }
interface StreamLike extends AsyncIterable<{ type: string }> { result(): Promise<ReplyLike> }

/** Tries in a row, the first one included. */
export const MODEL_CALL_TRIES = 3;
/** No further try once the failed ones took this long together: a server that goes silent in the middle costs minutes each time. */
const MOST_LOST_MS = 5 * 60_000;
const FIRST_WAIT_MS = 1_000;
const WAIT_GROWS_BY = 4;
/** Refusals of the 4xx kind that pass by themselves: too slow, a conflict, too early, too many requests. */
const PASSING_REFUSALS = new Set([408, 409, 425, 429]);

export interface ModelRetryInfo { error: string; failedInARow: number; waitMs: number; partialChars: number; heldCalls: number }

export interface ModelRetry {
  /** One model call. `start` opens the stream with the fetch it is given; it is called again for another try. */
  stream(fetchFn: typeof fetch, signal: AbortSignal | undefined, start: (fetchFn: typeof fetch) => unknown): any;
}

const firstWaitMs = (): number => { const set = Number(process.env.PANDESH_MODEL_RETRY_WAIT_MS); return Number.isFinite(set) && set > 0 ? set : FIRST_WAIT_MS; };

/** Waits, or returns at once when the call is stopped. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', end); resolve(); };
    const timer = setTimeout(end, ms);
    signal?.addEventListener('abort', end, { once: true });
  });
}

/** The same request with one more word to the model at its end. */
function withNote(body: string, note: string): string {
  try { const b = JSON.parse(body) as { messages?: unknown[] }; return Array.isArray(b.messages) ? JSON.stringify({ ...b, messages: [...b.messages, { role: 'user', content: note }] }) : body; } catch { return body; }
}

/** The text up to the end of the first copy of the block it ends with. */
function onceOnly(text: string, block: string): string {
  let end = text.length; while (end >= 2 * block.length && text.slice(end - 2 * block.length, end - block.length) === text.slice(end - block.length, end)) end -= block.length;
  return text.slice(0, end);
}

/** For one turn: failures in a row are counted over its calls, and a reply that came through sets the count back to zero. */
export function createModelRetry(options: { onRetry?: (info: ModelRetryInfo) => void; /** The model wrote the same block over and over and was stopped; `again`: it is asked once more. */ onLoop?: (info: { block: string; copies: number; again: boolean }) => void } = {}): ModelRetry {
  let failures = 0;
  let lostMs = 0;
  return {
    stream(fetchFn, signal, start) {
      let settle: (reply: ReplyLike) => void;
      let fail: (reason: unknown) => void;
      const final = new Promise<ReplyLike>((resolve, reject) => { settle = resolve; fail = reject; });
      final.catch(() => undefined); // the loop reads the failure from the iteration
      const run = async function* (): AsyncGenerator<{ type: string }> {
        let begun = false; let looped: string | null = null;
        for (;;) {
          let mayPass = false; const stop = new AbortController();
          const startedAt = Date.now();
          const watched = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            try {
              const signals = init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
              const response = await fetchFn(input, { ...init, signal: signals, ...(looped !== null && typeof init?.body === 'string' ? { body: withNote(init.body, loopNote(looped)) } : {}) });
              mayPass = response.ok || response.status >= 500 || PASSING_REFUSALS.has(response.status);
              return response;
            } catch (err) {
              mayPass = !(err instanceof ModelStalledError || err instanceof ModelSilenceError);
              throw err;
            }
          }) as typeof fetch;
          const stream = start(watched) as StreamLike;
          let last: { type: string } | undefined; let tail = ''; let part = -1; let seen = 0; let loop: ReturnType<typeof loopAtEnd> = null; let partial: ReplyLike | undefined;
          for await (const event of stream) {
            if (event.type === 'done' || event.type === 'error') { last = event; break; }
            // The loop has the message of this call already; what follows fills it anew.
            if (event.type === 'start' && begun) continue;
            begun = true;
            yield event;
            const e = event as { type: string; delta?: unknown; contentIndex?: number; partial?: ReplyLike }; partial = e.partial ?? partial;
            if ((e.type !== 'text_delta' && e.type !== 'toolcall_delta') || typeof e.delta !== 'string') continue;
            if (e.contentIndex !== part) { part = e.contentIndex ?? -1; tail = ''; seen = 0; }
            tail = (tail + e.delta).slice(-LOOP_WATCH_CHARS); seen += e.delta.length;
            if (seen < 500) continue; // not at every token
            seen = 0; loop = loopAtEnd(tail); if (loop) break;
          }
          if (loop && !signal?.aborted) {
            // The server is stopped too: a local model would write on to the end of its room.
            stop.abort(new Error('the answer repeats itself')); void stream.result().catch(() => undefined);
            const again = looped === null; options.onLoop?.({ block: loop.block.slice(0, 200), copies: loop.copies, again });
            if (again) { looped = loop.block; continue; }
            // Twice in a row: a text is taken as far as it made sense, a call that was never finished cannot be.
            const held = (partial?.content ?? []).some((p) => p.type === 'toolCall');
            const cut = { ...partial, ...(held ? { stopReason: 'error', errorMessage: 'the model began to repeat itself twice in a row while it was writing, so its answer was stopped' } : { stopReason: 'stop', content: (partial?.content ?? []).map((p) => (p.type === 'text' ? { ...p, text: onceOnly(String(p.text ?? ''), loop!.block) } : p)) }) };
            const end: { type: string; [k: string]: unknown } = held ? { type: 'error', reason: 'error', error: cut } : { type: 'done', reason: 'stop', message: cut };
            settle(cut); yield end;
            return;
          }
          let reply = await stream.result();
          // A call the server could not read is the model's mistake: the model is told (unreadableCall.ts), the request is not sent again.
          if (reply.stopReason === 'error' && !signal?.aborted && !rejectedCall(String(reply.errorMessage ?? ''))) {
            failures += 1;
            lostMs += Date.now() - startedAt;
            if (mayPass && failures < MODEL_CALL_TRIES && lostMs < MOST_LOST_MS) {
              const waitMs = firstWaitMs() * WAIT_GROWS_BY ** (failures - 1);
              const parts = reply.content ?? [];
              options.onRetry?.({
                error: String(reply.errorMessage ?? '').slice(0, 300), failedInARow: failures, waitMs,
                partialChars: parts.reduce((n, p) => n + (p.type === 'text' ? String(p.text ?? '').length : 0), 0),
                heldCalls: parts.filter((p) => p.type === 'toolCall').length,
              });
              await pause(waitMs, signal);
              if (!signal?.aborted) continue;
              reply = { ...reply, stopReason: 'aborted' };
            }
          } else if (reply.stopReason !== 'aborted') { failures = 0; lostMs = 0; }
          settle(reply);
          if (last) yield last;
          return;
        }
      };
      return {
        async *[Symbol.asyncIterator]() { try { yield* run(); } catch (err) { fail(err); throw err; } },
        result: () => final,
      };
    },
  };
}
