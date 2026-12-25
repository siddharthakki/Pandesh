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
import { loopAtEnd, LOOP_WATCH_CHARS, onceOnly } from './replyRepetition';

const FIELDS = ['reasoning_content', 'reasoning', 'reasoning_text'] as const;
/** Characters of thought, about four to a token; Qwen4 writes some 900 in a second. */
export const FIRST_STEP_LIMIT = 24_000;
export const LATER_STEP_LIMIT = 12_000;
/** All of it: of a page planned in 24,000 characters only the last 4,000 came back, and the page was built from those (2026-12-24). Reading it costs some two seconds. */
const KEPT = FIRST_STEP_LIMIT + 2_000;
/**
 * Work that is drawn or built to be looked at is planned once, at length, before its first version is there. In thirteen rounds of 23 and 24
 * December 2026 with the same local model the other program planned 88,000 to 189,000 characters before the works that a jury liked better;
 * Pandesh was cut at 24,000, or at 12,000 when it had listed the folder first, in eleven of twelve. This is what is given for all steps up
 * to the first version together, some 80 seconds; one answer still has room for a page of 45 KB behind it.
 */
export const PLAN_LIMIT = 72_000;
/** However few characters: a slow model is not left planning. */
export const PLAN_MS = 150_000;

interface Body { stream?: boolean; messages?: Array<{ role?: string; content?: unknown }>; reasoning_effort?: string; [k: string]: unknown }

/** The limit for this request; null when it is not one that is watched. */
export function thinkingLimitFor(body: string): number | null {
  let b: Body; try { b = JSON.parse(body) as Body; } catch { return null; }
  if (b.stream !== true || !Array.isArray(b.messages) || b.reasoning_effort === 'none') return null;
  const lastUser = b.messages.map((m) => m.role).lastIndexOf('user');
  return b.messages.slice(lastUser + 1).some((m) => m.role === 'tool' || m.role === 'assistant') ? LATER_STEP_LIMIT : FIRST_STEP_LIMIT;
}

/** What it does with a finished plan: a step that only notes "in progress" was followed by a minute of planning anew (24 December 2026). */
const BUILD_NOW = 'The plan is finished. Build it NOW, completely, with your next call: the whole file with write_file, or the whole scene. No status note, no list of steps and no new plan before it.';

/** From here on it is a plan and no passing thought. */
const PLAN_FROM = 8_000;
/** What may still be thought once the plan is there. */
const WITH_PLAN_LIMIT = 6_000;
/**
 * Thoughts are not part of the next request. Ramen shop of 24 December 2026: 48,000 characters of plan, then a call that only noted the steps,
 * and with the plan gone 24,000 more to plan the same again: three minutes. So the plan is given along until the first version is there.
 */
export function withPlan(body: string, plan: string): string {
  const b = JSON.parse(body) as Body;
  return JSON.stringify({ ...b, messages: [...b.messages!, { role: 'user', content: `[Pandesh: this is the plan you made for this work a moment ago:\n${plan.trim().slice(-(PLAN_LIMIT + 2_000))}\n]\n${BUILD_NOW}` }] });
}

/** The same request, to be answered at once. */
export function actNow(body: string, thought: string, plan = false): string {
  const b = JSON.parse(body) as Body;
  const end = thought.trim().slice(-(plan ? PLAN_LIMIT + 2_000 : KEPT));
  return JSON.stringify({ ...b, reasoning_effort: 'none', messages: [...b.messages!, { role: 'user', content: `[Pandesh: you have thought about this step long enough. Your thoughts so far:\n${end}\n]\n${plan ? `${BUILD_NOW} ` : ''}Take the next step now, by what you decided there: call the tool, or give the answer. Do not explain that you were thinking.` }] });
}

export function withThinkingLimit(base: typeof fetch, options: { enabled: () => boolean; /** Characters that may still be thought about a work whose first version is not there yet; 0 for any other step. */ plan?: () => number; /** What this step used of it. */ onPlanned?: (chars: number) => void; /** The first version is still to come. */ building?: () => boolean; /** The same program failed and does not work yet: finding the cause may take as long as the first plan. */ stuck?: () => boolean; /** Nothing is cut but thoughts that go round in circles; the time of the turn and the budget of the model server are the only ends. */ uncut?: () => boolean; onCut?: (facts: { chars: number; limit: number; ms: number }) => void }): typeof fetch {
  let plan = '';
  return (async (input: any, init?: any) => {
    const step = options.enabled() && typeof init?.body === 'string' ? thinkingLimitFor(init.body) : null;
    const usual = step !== null && options.stuck?.() === true ? FIRST_STEP_LIMIT : step;
    if (usual === null) return base(input, init);
    const planned = Boolean(plan) && options.building?.() === true;
    if (planned) init = { ...init, body: withPlan(init.body, plan) };
    const uncut = options.uncut?.() === true;
    const room = planned ? 0 : options.plan?.() ?? 0; const planning = room > usual; const limit = uncut ? Infinity : planned ? WITH_PLAN_LIMIT : planning ? room : usual;
    const settle = (thought: string): void => { if (!planning) return; if (thought.length >= PLAN_FROM) plan = thought; options.onPlanned?.(thought.length); };
    const first = new AbortController(); const started = Date.now();
    const outer: AbortSignal | undefined = init.signal;
    const response = await base(input, { ...init, signal: outer ? AbortSignal.any([outer, first.signal]) : first.signal });
    if (!response.ok || !response.body) return response;
    let reader = response.body.getReader(); const decoder = new TextDecoder(); let pending = ''; let thought = ''; let checkedAt = 0; let watching = true;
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
          if ((typeof delta.content === 'string' && delta.content.trim()) || (Array.isArray(delta.tool_calls) && delta.tool_calls.length)) { watching = false; settle(thought); break; }
          thought += FIELDS.map((f) => delta![f]).find((v): v is string => typeof v === 'string') ?? '';
        }
        controller.enqueue(value);
        // Not at every token.
        const loop = watching && (planning || uncut) && thought.length - checkedAt >= 500 ? (checkedAt = thought.length, loopAtEnd(thought.slice(-LOOP_WATCH_CHARS))) : null;
        if (!watching || (thought.length < limit && !loop && !(planning && !uncut && Date.now() - started > PLAN_MS))) return;
        watching = false; const chars = thought.length;
        // Thoughts that go round in circles are given back up to where they began to.
        if (loop) thought = onceOnly(thought, loop.block);
        if (planning) { if (thought.length >= PLAN_FROM) plan = thought; options.onPlanned?.(chars); }
        options.onCut?.({ chars: thought.length, limit, ms: Date.now() - started });
        await reader.cancel('thought long enough').catch(() => undefined); first.abort(new Error('thought long enough'));
        const next = await base(input, { ...init, body: actNow(init.body, thought, planning), signal: outer });
        if (!next.ok || !next.body) { controller.error(new Error(`the model server answered HTTP ${next.status} when it was asked to go on`)); return; }
        // A line of the first answer may have been cut in two: an empty line ends it.
        controller.enqueue(new TextEncoder().encode('\n\n')); reader = next.body.getReader();
      },
      cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  }) as typeof fetch;
}
