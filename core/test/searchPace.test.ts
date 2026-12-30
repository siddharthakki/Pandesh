/** Searches of the public service: one after the other, one slow second try after a refusal, then silence. No clock runs, no network. */
import { describe, expect, it } from 'vitest';
import { SearchPace } from '../runtime/searchPace';
import { SEARCH_PROVIDER_BLOCKED } from '../runtime/searchBlocked';
import { createResearchEvidenceRunner } from '../runtime/researchCapability';

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; }, pass: (ms: number) => { t += ms; } }; };
const paced = () => { const c = clock(); return { c, pace: new SearchPace({ gapMs: 4_000, restMs: 25_000, quietMs: 180_000 }, c.now, c.sleep) }; };
const refused = () => Promise.reject(new Error(SEARCH_PROVIDER_BLOCKED));

describe('the pace of web searches', () => {
  it('leaves a gap between searches that come together, and the first one does not wait', async () => {
    const { c, pace } = paced(); const at: number[] = [];
    await Promise.all([1, 2, 3].map(() => pace.run(async () => { at.push(c.now()); })));
    expect(at).toEqual([0, 4_000, 8_000]);
  });
  it('waits after a refusal and asks once more', async () => {
    const { c, pace } = paced(); let n = 0;
    expect(await pace.run(async () => (++n === 1 ? refused() : 'found'))).toBe('found');
    expect([n, c.now()]).toEqual([2, 25_000]);
  });
  it('refused twice it sends nothing for a while, a hundred calls included, then asks again', async () => {
    const { c, pace } = paced(); let n = 0;
    await expect(pace.run(async () => { n += 1; return refused(); })).rejects.toThrow(SEARCH_PROVIDER_BLOCKED);
    for (let i = 0; i < 100; i += 1) await expect(pace.run(async () => { n += 1; })).rejects.toThrow(SEARCH_PROVIDER_BLOCKED);
    expect(n).toBe(2);
    c.pass(180_001); await pace.run(async () => { n += 1; }); expect(n).toBe(3);
  });
  it('another mistake is no refusal: it is told at once, and the next search goes on', async () => {
    const { pace } = paced(); let n = 0;
    await expect(pace.run(async () => { n += 1; throw new Error('duckduckgo_http_500'); })).rejects.toThrow('duckduckgo_http_500');
    expect(await pace.run(async () => 'ok')).toBe('ok'); expect(n).toBe(1);
  });
  it('the search tool answers after one refusal', async () => {
    const { pace } = paced(); let searches = 0;
    const page = `<html><body><p>${'The opening hours of the museum are ten to six every day of the week. '.repeat(4)}</p></body></html>`;
    const fetchFn = (async (u: URL | string) => { if (!String(u).includes('duckduckgo')) return new Response(page, { status: 200, headers: { 'content-type': 'text/html' } }); searches += 1; return searches === 1 ? new Response('', { status: 202 }) : new Response('<div class="result"><a class="result__a" href="https://museum.example.org/hours">Hours</a></div>', { status: 200 }); }) as typeof fetch;
    const r = await createResearchEvidenceRunner({ fetchFn, pace, region: null })('museum hours');
    expect(searches).toBe(2); expect(r.status).toBe('succeeded'); expect(r.output).toContain('ten to six');
  });
});
