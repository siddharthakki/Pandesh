import { describe, expect, it } from 'vitest';
import { crawled, crawlNote } from '../runtime/modelCrawl';

describe('a model that crawls', () => {
  it('is told by its own numbers: the two calls measured on 30 December 2026', () => {
    expect(crawled({ totalMs: 865_080, status: 200, promptTokens: 4_244, outputTokens: 80 })).toBe(865_080);
    expect(crawled({ totalMs: 1_363_879, status: 200, promptTokens: 6_067, outputTokens: 900 })).toBe(1_363_879);
  });
  it('is not one that writes long, reads much, or runs on a small PC', () => {
    expect(crawled({ totalMs: 88_000, status: 200, promptTokens: 7_241, outputTokens: 67 })).toBeNull();
    expect(crawled({ totalMs: 420_000, status: 200, promptTokens: 9_000, outputTokens: 24_000 })).toBeNull();
    expect(crawled({ totalMs: 260_000, status: 200, promptTokens: 60_000, outputTokens: 500 })).toBeNull();
    expect(crawled({ totalMs: 300_000, status: 'ok', promptTokens: 5_000, outputTokens: 900 })).toBeNull(); // a processor alone: 60 in, 5 out
  });
  it('nothing is said without numbers, or about a call that failed', () => {
    expect(crawled({ totalMs: 900_000, status: 200 })).toBeNull();
    expect(crawled({ totalMs: 900_000, status: 502, promptTokens: 10, outputTokens: 0 })).toBeNull();
    expect(crawled({ totalMs: 900_000, status: 'error', promptTokens: 10, outputTokens: 0 })).toBeNull();
  });
  it('says what was measured and what helps', () => {
    expect(crawlNote(865_080, { totalVramMb: 24_576, freeVramMb: 520 })).toMatch(/14 minutes for one step\. The graphics card is full \(0\.5 GB of 24\.0 GB free\)/);
    for (const card of [null, { totalVramMb: 24_576, freeVramMb: 9_000 }]) expect(crawlNote(200_000, card)).not.toMatch(/card is full/);
  });
});
