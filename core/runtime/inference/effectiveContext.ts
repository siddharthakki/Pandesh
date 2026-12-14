/**
 * DR-13: the context a llama.cpp-style model really runs with. llama-server (behind llama-swap) answers `/props` with the
 * loaded slot's `n_ctx` (older builds: `default_generation_settings.n_ctx`). The figure is recorded through model awareness
 * (recordEffectiveContext), so the number the UI shows is the real one; a difference from the configured context is a note,
 * never a refusal.
 *
 * Cheap and off the hot path: one bounded GET per model reference, then cached for CACHE_MS; a failed read is remembered for
 * a short time too, so a model without /props is not asked on every turn. Callers do not await it on the turn path.
 */
import { effectiveContextOf, recordEffectiveContext, type EffectiveContext } from '../modelAwareness';

export const EFFECTIVE_CONTEXT_CACHE_MS = 10 * 60_000;
export const EFFECTIVE_CONTEXT_FAILURE_CACHE_MS = 60_000;
const failedAt = new Map<string, number>();

/** n_ctx from a /props body, or undefined when it says none. */
export function nCtxFromProps(body: unknown): number | undefined {
  const b = (body ?? {}) as { n_ctx?: unknown; default_generation_settings?: { n_ctx?: unknown } };
  const v = Number(b.n_ctx ?? b.default_generation_settings?.n_ctx);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
}

/**
 * Reads and records the effective context of `ref` (e.g. `llama-swap#key`) on an engine at `baseUrl`. llama-swap proxies a
 * model's own routes under /upstream/<key>/, so that is tried first, then the bare /props of a plain llama-server.
 */
export async function recordEngineEffectiveContext(input: {
  ref: string; baseUrl: string; model: string; configuredCtx?: number;
  fetchFn?: typeof fetch; now?: () => number; timeoutMs?: number;
}): Promise<EffectiveContext | undefined> {
  const now = (input.now ?? Date.now)();
  const known = effectiveContextOf(input.ref);
  if (known && now - known.at < EFFECTIVE_CONTEXT_CACHE_MS) return known;
  const failed = failedAt.get(input.ref);
  if (failed != null && now - failed < EFFECTIVE_CONTEXT_FAILURE_CACHE_MS) return undefined;
  const base = input.baseUrl.replace(/\/+$/, '');
  const f = input.fetchFn ?? fetch;
  for (const url of [`${base}/upstream/${encodeURIComponent(input.model)}/props`, `${base}/props`]) {
    try {
      const res = await f(url, { signal: AbortSignal.timeout(input.timeoutMs ?? 2_000) });
      if (!res.ok) continue;
      const n = nCtxFromProps(await res.json());
      if (n) { failedAt.delete(input.ref); return recordEffectiveContext(input.ref, n, input.configuredCtx, now); }
    } catch { /* try the next route */ }
  }
  failedAt.set(input.ref, now);
  return undefined;
}

export function clearEffectiveContextFailuresForTests(): void { failedAt.clear(); }
