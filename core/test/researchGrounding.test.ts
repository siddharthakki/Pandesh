/** Re-run M9: names and links in a research answer must be found in what was retrieved. */
import { describe, expect, it } from 'vitest';
import { appendCitedSourceLinks, namedOrganisations, ungroundedClaims, urlsIn } from '../runtime/researchGrounding';

const M9_REPLY = `*   **Logistics & Supply Chain Tech:** Companies like **Delivery Hero** (currently hiring for "Senior Product Manager - Logistics") or startups in the "Smart Logistics" space.
*   **Enterprise SaaS Platforms:** Companies like **Sartorius** (industrial tech) or **Mettler-Toledo** (software-heavy systems) often look for PMs who can handle complex B2B integrations.
*   **Infrastructure & Scaling Hubs:** Companies like **IDown**, **n8n**, or **Real Digital** appear to be actively scaling their product teams in Germany.
1.  **Drafting tailored cover letters** for specific roles (e.g., at Delivery Hero or n8n).`;

describe('namedOrganisations', () => {
  it('finds the employers the re-run M9 reply named', () => {
    expect(namedOrganisations(M9_REPLY).sort()).toEqual(['Delivery Hero', 'IDown', 'Mettler-Toledo', 'Real Digital', 'Sartorius', 'n8n'].sort());
  });

  it('does not treat ordinary prose as names', () => {
    expect(namedOrganisations('Berlin is the primary hub. Highlight your data literacy. German employers value B2B experience.')).toEqual([]);
    expect(namedOrganisations('Delivery Hero is hiring a Senior Product Manager.')).toEqual(['Delivery Hero']);
  });
});

describe('ungroundedClaims', () => {
  const corpus = 'Senior Product Manager - Logistics (m/w/d) Delivery Hero Berlin ... n8n is hiring Product Managers ... Real Digital GmbH https://www.stepstone.de/jobs/product-manager';
  it('flags only what no source contains', () => {
    const r = ungroundedClaims(M9_REPLY, corpus);
    expect(r.names.sort()).toEqual(['IDown', 'Mettler-Toledo', 'Sartorius']);
  });

  it('checks links, ignoring scheme, www and trailing slash', () => {
    expect(ungroundedClaims('See https://stepstone.de/jobs/product-manager/ and https://example.com/fake-job.', corpus).urls).toEqual(['https://example.com/fake-job']);
    expect(urlsIn('[link](https://a.de/x).')).toEqual(['https://a.de/x']);
  });
});

describe('company tables (final-run M9)', () => {
  const reply = [
    '| Company | Role Type | Location | Why it fits |',
    '| :--- | :--- | :--- | :--- |',
    '| **Deliveroo / Lieferando** | Product Manager (Enablement Platform) | Berlin | High relevance. |',
    '| **Quest/Logistics Firms** | Senior Product Manager | Various | Match. |',
    '| **SaaS Platforms** | Senior Product Manager | Berlin/Remote | Companies like *n8n* or *Bitpanda* are hiring. |',
  ].join('\n');
  it('reads the company column and skips categories', () => {
    expect(namedOrganisations(reply).sort()).toEqual(['Bitpanda', 'Deliveroo', 'Lieferando', 'Quest', 'n8n'].sort());
  });
  it('flags the company no source mentions', () => {
    const corpus = 'Product Manager Lieferando Berlin ... n8n ... Bitpanda ... Quest Analytics';
    expect(ungroundedClaims(reply, corpus).names).toEqual(['Deliveroo']);
  });
});

// Live acceptance "research with at least three sources" failed in every run: the reply had [S1.1] markers and no address.
describe('source links for the markers a research reply cites (Build 304)', () => {
  const evidence = [
    '[S1.1]\nTitle: World Population Review\nURL: https://worldpopulationreview.com/cities/germany/ulm\nEvidence (UNTRUSTED WEB CONTENT):\nUlm 132,708',
    '[S1.2]\nTitle: City Population\nURL: https://www.citypopulation.de/en/germany/ulm/\nEvidence (UNTRUSTED WEB CONTENT):\nUlm 130,288',
    '[S1.4]\nTitle: Untitled\nURL: https://citypopulationdata.com/ulm\nEvidence (UNTRUSTED WEB CONTENT):\nUlm 129,882',
  ].join('\n');
  const reply = 'Ulm has about 132,708 inhabitants [S1.1]; another estimate is 129,882 [S1.4] [S1.1]. See also [S9.9].';
  it('adds one line per cited marker with the address from the tool result, and nothing for a marker no result defines', () => {
    const out = appendCitedSourceLinks(reply, [evidence]);
    expect(out.startsWith(reply)).toBe(true);
    expect(out).toContain('- [S1.1] World Population Review: https://worldpopulationreview.com/cities/germany/ulm');
    expect(out).toContain('- [S1.4] https://citypopulationdata.com/ulm');
    expect(out).not.toContain('citypopulation.de'); // S1.2 was not cited
    expect(out).not.toContain('S9.9]'.concat(' ')); // no address is invented
    expect(urlsIn(out)).toHaveLength(2);
  });
  it('leaves a reply alone when it already shows the addresses, cites nothing, or there are no research results', () => {
    const linked = 'Ulm: 132,708 [S1.1] (https://worldpopulationreview.com/cities/germany/ulm)';
    expect(appendCitedSourceLinks(linked, [evidence])).toBe(linked);
    expect(appendCitedSourceLinks('Ulm is in Germany.', [evidence])).toBe('Ulm is in Germany.');
    expect(appendCitedSourceLinks(reply, [])).toBe(reply);
  });
});
