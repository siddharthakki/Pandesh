/**
 * The next message of a chat starts at once.
 *
 * A local engine keeps what it has read of a chat, up to the end of the last request. The last user message of a request carries the
 * facts of that moment (time, folder, tools: turnState.ts), and the next request sends the same message without them. So what the
 * engine kept never fitted, and it read the whole chat again: 1.5 s for a small one, 5 to 7 s for one with all tools (28 Dec 2026).
 *
 * After an answer the chat is sent once more as the next request will have it, up to the user's message, with room for one token. The
 * engine then holds that point (4,811 tokens: 4,080 kept; 18,316 tokens: 17,199 kept, 0.5 s in place of 5 to 7). What the model gets
 * to read in a turn does not change by this, and what comes back is thrown away.
 *
 * Bounded: one request after a turn, never two at a time, never while another turn runs, only for a model that is loaded, never a
 * second try. A turn in another chat ends it.
 */

type Part = { type?: string; text?: string };
type Message = { role?: string; content?: string | Part[] | null; tool_calls?: unknown };
export interface ChatBody { model?: string; messages?: Message[]; tools?: Array<{ type?: string; function?: { name?: string } }>; [key: string]: unknown }

/** Below this a chat is read faster than the engine can keep it (it keeps none under 1,024 tokens). */
export const MIN_BOOKMARK_CHARS = 6_000;
export const BOOKMARK_TIMEOUT_MS = 30_000;

/**
 * The first request of a turn as the start of the next turn's request; null when it cannot be one (a picture, a side question, a
 * chat too short to matter). `stateMark` is how the block of facts begins. `later`: tools the next turn will have besides these.
 */
export function bookmarkBody(first: ChatBody | null, stateMark: string, later: NonNullable<ChatBody['tools']> = []): ChatBody | null {
  const messages = first?.messages;
  if (!first || !Array.isArray(messages) || messages.length < 2 || first.response_format) return null;
  const last = messages[messages.length - 1];
  if (last.role !== 'user' || !Array.isArray(last.content) || last.content.some((p) => p.type !== 'text')) return null;
  const own = last.content.filter((p) => !String(p.text ?? '').startsWith(stateMark));
  if (own.length !== last.content.length - 1 || !own.length) return null;
  const tools = Array.isArray(first.tools) ? first.tools : [];
  const has = new Set(tools.map((t) => t.function?.name));
  const next: ChatBody = { ...first, messages: [...messages.slice(0, -1), { ...last, content: own }], stream: false };
  if (tools.length) next.tools = [...tools, ...later.filter((t) => !has.has(t.function?.name))];
  delete next.stream_options; delete next.max_tokens; next.max_completion_tokens = 1;
  return JSON.stringify(next.messages).length + JSON.stringify(next.tools ?? []).length >= MIN_BOOKMARK_CHARS ? next : null;
}

/** Keeps the first request of one turn. A side question of the turn (no block of facts) is not taken for it. */
export class FirstRequest {
  body: ChatBody | null = null;
  constructor(private readonly stateMark: string) {}
  /** A fetch that looks at what is sent and passes it on untouched. */
  through(inner: typeof fetch): typeof fetch {
    return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (!this.body && typeof init?.body === 'string' && init.body.includes(this.stateMark.slice(0, 40))) {
        try { const body = JSON.parse(init.body) as ChatBody; if (bookmarkBody(body, this.stateMark)) this.body = body; } catch { /* not a chat request */ }
      }
      return inner(input, init);
    }) as typeof fetch;
  }
}

let running: { conversationId: string; stop: AbortController } | null = null;

/** A turn begins. In another chat it does not wait for the bookmark; in the same chat the bookmark is what it needs. */
export function turnBegins(conversationId: string | null | undefined): void {
  if (running && running.conversationId !== conversationId) running.stop.abort();
}

export interface BookmarkResult { ms: number; promptTokens: number | null; kept: number | null }

/** Sends the bookmark. Null when there was nothing to do, another one runs, a turn runs, the model is not loaded, or it failed. */
export async function setBookmark(input: {
  conversationId: string; baseUrl: string; body: ChatBody | null; busy: () => boolean; loaded: () => Promise<boolean>; fetchFn?: typeof fetch;
}): Promise<BookmarkResult | null> {
  if (!input.body || running || input.busy()) return null;
  const mine = { conversationId: input.conversationId, stop: new AbortController() };
  running = mine;
  const began = Date.now();
  try {
    if (!(await input.loaded()) || input.busy()) return null;
    const res = await (input.fetchFn ?? fetch)(`${input.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input.body), redirect: 'error',
      signal: AbortSignal.any([mine.stop.signal, AbortSignal.timeout(BOOKMARK_TIMEOUT_MS)]),
    });
    if (!res.ok) { await res.body?.cancel().catch(() => undefined); return null; }
    const usage = ((await res.json()) as { usage?: { prompt_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } }).usage;
    return { ms: Date.now() - began, promptTokens: usage?.prompt_tokens ?? null, kept: usage?.prompt_tokens_details?.cached_tokens ?? null };
  } catch { return null; } finally { if (running === mine) running = null; }
}
