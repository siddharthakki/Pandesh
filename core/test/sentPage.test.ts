import { describe, expect, it } from 'vitest';
import { addressesIn, sentToBeRead } from '../runtime/publicPage';
import { createResearchCapabilityAdapter, createResearchEvidenceRunner } from '../runtime/researchCapability';

// The person sent only the address of a notice. Its page is empty without scripts, and the answer came from other sites.
const NOTICE = 'https://rail.example.org/notice/works'; const words = 'Trains run as planned today. Disruption is expected on 8 and 9 March. '.repeat(3);
const LIST = '<a class="result__a" href="https://news.example.com/a">Works news</a><a class="result__snippet">The line is closed for works from 7 March until 9 March, says the paper.</a>';
const net = (notice: string, list = LIST) => { const asked: string[] = []; const fetchFn = (async (u: URL | string) => { const url = String(u); asked.push(url); return new Response(url.includes('duckduckgo') ? list : url === NOTICE ? notice : `<main>${'The paper writes about the works. '.repeat(5)}</main>`, { status: 200 }); }) as typeof fetch; return { asked, fetchFn }; };

describe('an address the person sent', () => {
  it('is read as its scripts write it, comes first, and is numbered with the others', async () => {
    const n = net('<div id="app"></div>'); const opened: string[] = [];
    const r = await createResearchEvidenceRunner({ fetchFn: n.fetchFn, region: null, readPage: async (url) => { opened.push(url); return { finalUrl: url, text: words, title: 'Works notice' }; } })('rail works', [NOTICE]);
    expect(opened).toEqual([NOTICE]); const out = String(r.output);
    expect(out).toMatch(/^Answer from the page the person sent/); expect(out).toMatch(/\[S1\]\nTHE PAGE THE PERSON SENT\nTitle: Works notice\nURL: https:\/\/rail\.example\.org\/notice\/works\n[\s\S]*Disruption is expected on 8 and 9 March[\s\S]*\[S2\]\nTitle: Works news/);
    expect(r.researchProvenance!.sources.map((s) => [s.marker, s.finalUrl])).toEqual([['S1', NOTICE], ['S2', 'https://news.example.com/a']]);
  });
  it('needs no browser when the page has its text, and is enough when the search brings nothing', async () => {
    const n = net(`<main>${words.repeat(2)}</main>`, '<html></html>');
    const r = await createResearchEvidenceRunner({ fetchFn: n.fetchFn, region: null, readPage: async () => { throw new Error('not needed'); } })('rail works', [NOTICE]);
    expect(r.status).toBe('succeeded'); expect(r.output).toContain('Disruption is expected'); expect(r.researchProvenance!.sources).toHaveLength(1);
  });
  it('that cannot be read is said, not hidden behind other pages; without an address all is as before', async () => {
    const n = net('<div id="app"></div>'); const run = createResearchEvidenceRunner({ fetchFn: n.fetchFn, region: null, readPage: async () => null });
    expect((await run('rail works', [NOTICE])).output).toMatch(/^The page the person sent could not be read \(https:\/\/rail\.example\.org\/notice\/works\): say so first/);
    n.asked.length = 0; expect((await run('rail works')).output).toMatch(/^\[S1\]\nTitle: Works news/); expect(n.asked).not.toContain(NOTICE);
  });
  it('is read first by the other search tool as well, when Core names it', async () => {
    const n = net('<div id="app"></div>'); const a = createResearchCapabilityAdapter({ fetchFn: n.fetchFn, region: null, readPage: async (url) => ({ finalUrl: url, text: words, title: 'Works notice' }) });
    const ask = async (args: Record<string, unknown>) => String((await a.run({ id: '1', name: 'governed_research', arguments: args } as never, {} as never)).output);
    expect(await ask({ query: 'rail works', sent: [NOTICE] })).toMatch(/THE PAGE THE PERSON SENT[\s\S]*8 and 9 March/); expect(await ask({ query: 'rail works' })).not.toContain('THE PAGE THE PERSON SENT');
  });
  it('is not opened at the PC unless they say so', () => {
    for (const m of [NOTICE, `${NOTICE} is my train affected?`, `What does ${NOTICE} say?`, `Was steht da? ${NOTICE}`]) expect(sentToBeRead(m, NOTICE + '/'), m).toBe(true);
    for (const m of [`Open ${NOTICE}`, `show me ${NOTICE} please`, `Öffne ${NOTICE}`, `${NOTICE} in my browser`, 'Open the notice of the railway']) expect(sentToBeRead(m, NOTICE), m).toBe(false);
    expect(sentToBeRead(`${NOTICE} is my train affected?`, 'https://other.example.org/')).toBe(false);
  });
  it('is found in the message without the signs of the sentence; nothing on this network counts', () => {
    expect(addressesIn('Look (https://a.example/x?y=1). And https://b.example/z, please')).toEqual(['https://a.example/x?y=1', 'https://b.example/z']);
    expect(addressesIn('http://localhost:3000 http://192.168.1.4/x http://user:pw@a.example/ file:///C:/x https://a.example/#top https://a.example/')).toEqual(['https://a.example/']);
  });
});
