// Loads the runtime events of the last N hours through Core's existing read route
// (GET /v1/runtime-events?after=<sequence>&limit=<n>, ascending by sequence, no time filter).
// It never reads the whole log: it finds the newest sequence by doubling, then the first event inside the
// time window by binary search, then pages forward. Read-only; a few dozen small local requests at most.
import type { RuntimeEventLike } from './officeFeed';

/** One call of the existing route: events with sequence > after, ascending, at most `limit`. */
export type ListRuntimeEvents = (after: number, limit: number) => Promise<RuntimeEventLike[]>;

export const MAX_REPLAY_EVENTS = 5000;
const PAGE = 200;

/** The sequence just before the first event created at or after `sinceMs` (0 when the log starts inside the window). */
export async function sequenceBefore(list: ListRuntimeEvents, sinceMs: number): Promise<number> {
  const at = async (after: number) => (await list(after, 1))[0];
  // newest sequence: grow `hi` until nothing comes after it
  let lo = 0;
  let hi = 1024;
  for (let i = 0; i < 40 && (await at(hi)); i++) { lo = hi; hi *= 2; }
  const first = await at(0);
  if (!first || Date.parse(first.createdAt) >= sinceMs) return 0;
  // invariant: the event after `lo` is older than the window; the event after `hi` is inside it (or there is none)
  lo = 0;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const e = await at(mid);
    if (!e || Date.parse(e.createdAt) >= sinceMs) hi = mid; else lo = mid;
  }
  return hi;
}

/** Runtime events created in the last `hours` hours (oldest first), capped at MAX_REPLAY_EVENTS. */
export async function loadRecentRuntimeEvents(list: ListRuntimeEvents, hours: number, now = Date.now()): Promise<RuntimeEventLike[]> {
  const sinceMs = now - Math.max(0.1, Math.min(hours, 24 * 7)) * 3600_000;
  let after = await sequenceBefore(list, sinceMs);
  const out: RuntimeEventLike[] = [];
  for (;;) {
    const page = await list(after, PAGE);
    if (!page.length) break;
    for (const e of page) if (Date.parse(e.createdAt) >= sinceMs) out.push(e);
    after = page[page.length - 1].sequence;
    if (out.length >= MAX_REPLAY_EVENTS || page.length < PAGE) break;
  }
  return out.slice(-MAX_REPLAY_EVENTS);
}
