/**
 * A local model thinks as long as it wants. Only thoughts that go round in circles are ended.
 *
 * From 23 to 25 December 2026 thoughts were cut at 24,000 characters in the first step of a turn, at 12,000 in the later ones, and at 72,000
 * for the plan of a drawn work, because three small steps of twelve had been thought about for fifty seconds. The same tasks and the same
 * model with and without that: harder work came out better and faster without it, and in six small file jobs it had never been needed. The
 * rule of the owner: first the whole power of the model, then what Pandesh adds.
 *
 * When the same words come again and again, the answer is stopped and the same request sent once more, without thinking and with the
 * thoughts up to where the circle began. The program that reads the answer sees one stream. Not used when the person asked for thinking.
 */
import { loopAtEnd, LOOP_WATCH_CHARS, onceOnly } from './replyRepetition';

const FIELDS = ['reasoning_content', 'reasoning', 'reasoning_text'] as const;

interface Body { stream?: boolean; messages?: Array<{ role?: string; content?: unknown }>; reasoning_effort?: string; [k: string]: unknown }

/** Whether this request is one whose thoughts are watched. */
export function isWatched(body: string): boolean {
  let b: Body; try { b = JSON.parse(body) as Body; } catch { return false; }
  return b.stream === true && Array.isArray(b.messages) && b.reasoning_effort !== 'none';
}

/** What it does with a finished plan: a step that only notes "in progress" was followed by a minute of planning anew (24 December 2026). */
const BUILD_NOW = 'The plan is finished. Build it NOW, completely, with your next call: the whole file with write_file, or the whole scene. No status note, no list of steps and no new plan before it.';

/** From here on it is a plan and no passing thought. */
const PLAN_FROM = 8_000;
/**
 * Thoughts are not part of the next request. Ramen shop of 24 December 2026: 48,000 characters of plan, then a call that only noted the steps,
 * and with the plan gone 24,000 more to plan the same again: three minutes. So the plan is given along until the first version is there.
 */
export function withPlan(body: string, plan: string): string {
  const b = JSON.parse(body) as Body;
  return JSON.stringify({ ...b, messages: [...b.messages!, { role: 'user', content: `[Pandesh: this is the plan you made for this work a moment ago:\n${plan.trim()}\n]\n${BUILD_NOW}` }] });
}

/** The same request, to be answered at once. */
export function actNow(body: string, thought: string, plan = false): string {
  const b = JSON.parse(body) as Body;
  return JSON.stringify({ ...b, reasoning_effort: 'none', messages: [...b.messages!, { role: 'user', content: `[Pandesh: your thoughts on this step had begun to repeat themselves. Your thoughts up to there:\n${thought.trim()}\n]\n${plan ? `${BUILD_NOW} ` : ''}Take the next step now, by what you decided there: call the tool, or give the answer. Do not explain that you were thinking.` }] });
}

/**
 * Thought it through and then fell silent: no word and no call. A sushi bar of 27 December 2026: 135,000 characters of thought, six minutes, then the
 * end of the answer; the thoughts were gone with it, the next request began to think anew, and after ten minutes there was no file.
 */
export function sayItNow(body: string, thought: string, plan = false): string {
  const b = JSON.parse(body) as Body;
  return JSON.stringify({ ...b, reasoning_effort: 'none', messages: [...b.messages!, { role: 'user', content: `[Pandesh: you thought this step through and then ended without a word and without a call. Nobody has seen your thoughts:\n${thought.trim()}\n]\n${plan ? `${BUILD_NOW} ` : ''}Do now what you decided there: call the tool, with everything you worked out, or give the answer.` }] });
}
/** Shorter than this it was no thinking through. */
const THOUGHT_FROM = 200;

export interface CircleGuard {
  enabled: () => boolean;
  /** A drawn or built work whose first version is still to come: a long thought is its plan and stays on the table until then. */
  building?: () => boolean;
  onCircle?: (facts: { chars: number; ms: number }) => void;
  /** The thoughts ended in silence and were given back. */
  onSilence?: (facts: { chars: number; ms: number }) => void;
}

export function withCircleGuard(base: typeof fetch, options: CircleGuard): typeof fetch {
  let plan = '';
  return (async (input: any, init?: any) => {
    if (!options.enabled() || typeof init?.body !== 'string' || !isWatched(init.body)) return base(input, init);
    const building = options.building?.() === true; const planning = building && !plan;
    if (building && plan) init = { ...init, body: withPlan(init.body, plan) };
    const settle = (thought: string): void => { if (planning && thought.length >= PLAN_FROM) plan = thought; };
    const first = new AbortController(); const started = Date.now();
    const outer: AbortSignal | undefined = init.signal;
    const response = await base(input, { ...init, signal: outer ? AbortSignal.any([outer, first.signal]) : first.signal });
    if (!response.ok || !response.body) return response;
    let reader = response.body.getReader(); const decoder = new TextDecoder(); let pending = ''; let thought = ''; let checkedAt = 0; let watching = true;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) { if (pending) controller.enqueue(encoder.encode(pending)); pending = ''; controller.close(); return; }
        if (!watching) { controller.enqueue(value); return; }
        // Passed on in whole lines: where the answer is given up in the middle, no half line is left for the reader.
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split('\n'); pending = lines.pop()!; let silentFrom = -1;
        for (const [at, line] of lines.entries()) {
          const data = /^data:\s*(\{.*)$/.exec(line.trim())?.[1]; if (!data) continue;
          let delta: Record<string, unknown> | undefined; let end: unknown; try { const c = JSON.parse(data)?.choices?.[0]; delta = c?.delta; end = c?.finish_reason; } catch { continue; }
          if (end === 'stop' && thought.trim().length >= THOUGHT_FROM && !(typeof delta?.content === 'string' && delta.content.trim()) && !(Array.isArray(delta?.tool_calls) && delta.tool_calls.length)) { silentFrom = at; break; }
          if (!delta) continue;
          // Once it says or calls something, it is acting.
          if ((typeof delta.content === 'string' && delta.content.trim()) || (Array.isArray(delta.tool_calls) && delta.tool_calls.length)) { watching = false; settle(thought); break; }
          thought += FIELDS.map((f) => delta![f]).find((v): v is string => typeof v === 'string') ?? '';
        }
        const told = silentFrom < 0 ? lines : lines.slice(0, silentFrom);
        if (told.length || (!watching && pending)) controller.enqueue(encoder.encode(`${told.map((l) => `${l}\n`).join('')}${watching ? '' : pending}`));
        if (!watching) { pending = ''; return; }
        if (silentFrom >= 0) {
          watching = false; pending = ''; settle(thought); options.onSilence?.({ chars: thought.length, ms: Date.now() - started });
          await reader.cancel('thoughts ended in silence').catch(() => undefined);
          const next = await base(input, { ...init, body: sayItNow(init.body, thought, planning), signal: outer });
          if (!next.ok || !next.body) { controller.error(new Error(`the model server answered HTTP ${next.status} when it was asked to go on`)); return; }
          controller.enqueue(encoder.encode('\n')); reader = next.body.getReader(); return;
        }
        // Pull is not asked again while nothing was given: a part without a whole line gives an empty one.
        if (!told.length) controller.enqueue(encoder.encode(''));
        // Not at every token.
        if (thought.length - checkedAt < 500) return;
        checkedAt = thought.length; const loop = loopAtEnd(thought.slice(-LOOP_WATCH_CHARS)); if (!loop) return;
        watching = false; pending = '';
        // Given back up to where the circle began.
        thought = onceOnly(thought, loop.block); settle(thought);
        options.onCircle?.({ chars: thought.length, ms: Date.now() - started });
        await reader.cancel('thoughts in circles').catch(() => undefined); first.abort(new Error('thoughts in circles'));
        const next = await base(input, { ...init, body: actNow(init.body, thought, planning), signal: outer });
        if (!next.ok || !next.body) { controller.error(new Error(`the model server answered HTTP ${next.status} when it was asked to go on`)); return; }
        controller.enqueue(encoder.encode('\n')); reader = next.body.getReader();
      },
      cancel(reason) { return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  }) as typeof fetch;
}
