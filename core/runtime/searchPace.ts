/**
 * Web searches one after the other, with a breath between them. Two of the scheduled reports of the last days had no answer because the second search
 * went out two or three seconds after the first and the search service refused it (27 and 30 December 2026). A refusal is respected: Pandesh waits
 * once and asks once more, slowly. Refused again, it leaves the service alone for a while. It never tries to look like somebody else, and a check
 * for people is never answered.
 */
import { SEARCH_PROVIDER_BLOCKED } from './searchBlocked';

export interface PaceTimes { /** From the start of one search to the start of the next. */ gapMs: number; /** After the first refusal, before the one more try. */ restMs: number; /** After the second: nothing is sent at all. */ quietMs: number }
const TIMES: PaceTimes = { gapMs: 4_000, restMs: 25_000, quietMs: 3 * 60_000 };
const isRefusal = (e: unknown) => e instanceof Error && e.message === SEARCH_PROVIDER_BLOCKED;

export class SearchPace {
  private last = Promise.resolve(); private free = 0; private quietUntil = 0;
  constructor(private readonly times: PaceTimes = TIMES, private readonly now: () => number = Date.now, private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => { setTimeout(r, ms); })) {}

  async run<T>(search: () => Promise<T>): Promise<T> {
    const before = this.last; let done!: () => void; this.last = new Promise((r) => { done = r; });
    await before;
    try {
      if (this.now() < this.quietUntil) throw new Error(SEARCH_PROVIDER_BLOCKED);
      await this.wait();
      try { return await search(); } catch (e) { if (!isRefusal(e)) throw e; }
      this.free = this.now() + this.times.restMs; await this.wait();
      try { return await search(); } catch (e) { if (isRefusal(e)) this.quietUntil = this.now() + this.times.quietMs; throw e; }
    } finally { done(); }
  }
  private async wait(): Promise<void> { const ms = this.free - this.now(); if (ms > 0) await this.sleep(ms); this.free = this.now() + this.times.gapMs; }
}

/** All searches of this Pandesh share it: the service sees one asker. */
export const sharedPace = new SearchPace();
