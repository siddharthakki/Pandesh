/** Pages that list offers: read although they are long, with place and price, and with the address of each offer. */
import { describe, expect, it } from 'vitest';
import { createResearchEvidenceRunner } from '../runtime/researchCapability';
import { boundedText, extractReadableText, offerLinks } from '../runtime/researchRunner';

const ad = (n: number) => `<article class="flex" data-overflow="hidden"><a href="/s-ad/lamp-number-${n}/${1000 + n}"><img alt="x"></a>
  <div class="overflow-hidden text-hidden"><span>1234${n % 10} Sampletown</span></div><h2><a class="t" href="/s-ad/lamp-number-${n}/${1000 + n}">Reading lamp number ${n}, brass</a></h2><p>${20 + n} € VB</p></article>`;
const PAGE = `<html><head><script>var big = 1;</script></head><body><nav><a href="/s-menu/one/two">A menu entry with a long name</a></nav>
<ul>${[1, 2, 3].map((n) => `<li><a href="/s-filter/lamps/${n}">Only lamps of kind number ${n}</a></li>`).join('')}</ul>${Array.from({ length: 12 }, (_, i) => ad(i + 1)).join('\n')}</body></html>`;

describe('pages that list offers', () => {
  it('keeps the place: "hidden" inside a class name or another value hides nothing, hidden elements stay out', () => {
    expect(extractReadableText(PAGE)).toMatch(/12341 Sampletown Reading lamp number 1, brass 21 € VB/);
    const secret = (tag: string) => extractReadableText(`<p>before</p>${tag}secret</p><p>after</p>`);
    for (const t of ['<p hidden>', '<p class="a" hidden="">', '<p aria-hidden="true">', '<p class="hidden">', '<p style="display: none">', '<p data-x="a > b" hidden>']) expect(secret(t), t).toBe('before after');
    expect(secret('<p class="hidden md:block">')).toBe('before secret after');
  });

  it('gives the address of each offer, not the menu or the filters; nothing for a page without prices', () => {
    const links = offerLinks(PAGE, 'https://shop.example/s-lamps/k0', extractReadableText(PAGE));
    expect(links).toHaveLength(12);
    expect(links[0]).toBe('Reading lamp number 1, brass: https://shop.example/s-ad/lamp-number-1/1001');
    expect(offerLinks(PAGE.replace(/€/g, ''), 'https://shop.example/s-lamps/k0', extractReadableText(PAGE.replace(/€/g, '')))).toEqual([]);
  });

  it('a page over the limit is cut, not thrown away, and the cut leaves no script text behind', async () => {
    const long = `${PAGE.replace('</body></html>', '')}<script>${'secretCode();'.repeat(200_000)}</script>`;
    const text = extractReadableText(await boundedText(new Response(long)));
    expect(text).toContain('Reading lamp number 12, brass');
    expect(text).not.toContain('secretCode');
  });

  it('the search hands on the offers with their addresses, and says why another page was not read', async () => {
    const hit = (url: string, title: string, snippet: string) => `<div><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}">${title}</a></h2><a class="result__snippet" href="#">${snippet}</a></div>`;
    const listing = hit('https://shop.example/s-lamps/k0', 'Lamps', 'Many lamps for sale') + hit('https://closed.example/lamps', 'More lamps', 'Lamps from 10 € in our closed shop, all brass');
    const fetchFn = (async (input: RequestInfo | URL) => { const u = String(input); return u.includes('duckduckgo') ? new Response(listing) : u.includes('closed') ? new Response('no', { status: 403 }) : new Response(PAGE + ' '.repeat(600 * 1024)); }) as typeof fetch;
    const out = String((await createResearchEvidenceRunner({ providerUrl: undefined, fetchFn })('brass lamps')).output);
    expect(out).toContain('- Reading lamp number 3, brass: https://shop.example/s-ad/lamp-number-3/1003');
    expect(out).toMatch(/the page itself was not read \(the site answered with 403\)/);
  });
});
