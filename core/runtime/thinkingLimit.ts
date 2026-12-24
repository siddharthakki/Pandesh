/**
 * A local model that thinks and thinks is told to act on what it has.
 *
 * Measured on 23 December 2026 (Qwen4 on Strata, match and test calls): "low" for the amount of thinking changes nothing there, only "none"
 * switches it off. In a list of twelve small file jobs three steps were thought about for fifty seconds each; every other step took
 * one to five. Switched off for good, planning gets worse. So the model thinks freely up to a limit. Then the answer is stopped and the
 * same request sent once more, without thinking and with its own thoughts. The program that reads the answer sees one stream.
 *
 * The first step of a turn, where the plan is made, may think longer than the later ones. Not used when the person asked for thinking.
 */
const FIELDS = ['reasoning_content', 'reasoning', 'reasoning_text'] as const;
/** Characters of thought, about four to a token; Qwen4 writes some 900 in a second. */
export const FIRST_STEP_LIMIT = 24_000;
export const LATER_STEP_LIMIT = 12_000;
/** All of it: of a page planned in 24,000 characters only the last 4,000 came back, and the page was built from those (2026-12-24). Reading it costs some two seconds. */
const KEPT = FIRST_STEP_LIMIT + 2_000;

interface Body { stream?: boolean; messages?: Array<{ role?: string; content?: unknown }>; reasoning_effort?: string; [k: string]: unknown }

/** The limit for this request; null when it is not one that is watched. */
export function thinkingLimitFor(body: string): number | null {
  let b: Body; try { b = JSON.parse(body) as Body; } catch { return null; }
  if (b.stream !== true || !Array.isArray(b.messages) || b.reasoning_effort === 'none') return null;
  const lastUser = b.messages.map((m) => m.role).lastIndexOf('user');
  return b.messages.slice(lastUser + 1).some((m) => m.role === 'tool' || m.role === 'assistant') ? LATER_STEP_LIMIT : FIRST_STEP_LIMIT;
}

/** The same request, to be answered at once. */
export function actNow(body: string, thought: string): string {
  const b = JSON.parse(body) as Body;
  const end = thought.trim().slice(-KEPT);
  return JSON.stringify({ ...b, reasoning_effort: 'none', messages: [...b.messages!, { role: 'user', content: `[Pandesh: you have thought about this step long enough. Your thoughts so far:\n${end}\n]\nTake the next step now, by what you decided there: call the tool, or give the answer. Do not explain that you were thinking.` }] });
}

export function withThinkingLimit(base: typeof fetch, options: { enabled: () => boolean; onCut?: (facts: { chars: number; limit: number; ms: number }) => void }): typeof fetch {
  return (async (input: any, init?: any) => {
    const limit = options.enabled() && typeof init?.body === 'string' ? thinkingLimitFor(init.body) : null;
    if (limit === null) return base(input, init);
    const first = new AbortController(); const started = Date.now();
    const outer: AbortSignal | undefined = init.signal;
    const response = await base(input, { ...init, signal: outer ? AbortSignal.any([outer, first.signal]) : first.signal });
    if (!response.ok || !response.body) return response;
    let reader = response.body.getReader(); const decoder = new TextDecoder(); let pending = ''; let thought = ''; let watching = true;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        if (!watching) { controller.enqueue(value); return; }
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split('\n'); pending = lines.pop()!;
        for (const line of lines) {
          const data = /^data:\s*(\{.*)$/.exec(line.trim())?.[1]; if (!data) continue;
          let delta: Record<string, unknown> | undefined; try { delta = JSON.parse(data)?.choices?.[0]?.delta; } catch { continue; }
          if (!delta) continue;
          // Once it says or calls something, it is acting.
          if ((typeof delta.content === 'string' && delta.content.trim()) || (Array.isArray(delta.tool_calls) && delta.tool_calls.length)) { watching = false; break; }
          thought += FIELDS.map((f) => delta![f]).find((v): v is string => typeof v === 'string') ?? '';
        }
        controller.enqueue(value);
        if (!watching || thought.length < limit) return;
        watching = false;
        options.onCut?.({ chars: thought.length, limit, ms: Date.now() - started });
        await reader.cancel('thought long enough').catch(() => undefined); first.abort(new Error('thought long enough'));
        const next = await base(input, { ...init, body: actNow(init.body, thought), signal: outer });
        if (!next.ok || !next.body) { controller.error(new Error(`the model server answered HTTP ${next.status} when it was asked to go on`)); return; }
        // A line of the first answer may have been cut in two: an empty line ends it.
        controller.enqueue(new TextEncoder().encode('\n\n')); reader = next.body.getReader();
      },
      cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  }) as typeof fetch;
}
