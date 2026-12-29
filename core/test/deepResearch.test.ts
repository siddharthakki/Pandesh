import { describe, expect, it } from 'vitest';
import { asksForSeveralFacts, goOnNote, judgeProof, misfitNote, plainQuery, proofPrompt, readPages, researchFact, searchesPerTurn, stoppedEarly } from '../domain/deepResearch';
import { PAGE_RULE, asksForPage } from '../domain/pageLook';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

describe('looking something up until it is complete', () => {
  it('a large window has room for more searches', () => { expect([searchesPerTurn(131_072), searchesPerTurn(32_768)]).toEqual([12, 3]); });
  it.each(['Which are the three largest pumped-storage plants in Norway, with a source for each?', 'Compare the two best e-readers', 'Welche drei EU-Länder haben den höchsten Mehrwertsteuersatz? Bitte mit Quelle.', 'Make a table of the longest rivers in Europe', 'Recherchiere alle Anbieter in der Stadt'])('several facts: %s', (t) => { expect(asksForSeveralFacts(t)).toBe(true); });
  it.each(['How high is the Zugspitze?', 'Is it raining tomorrow?', 'Write a mail to Tom', 'What did I pay for the three tickets?'])('not: %s', (t) => { expect(asksForSeveralFacts(t)).toBe(false); });
  it.each(['The river is not stated in the sources consulted.', 'My research queries ran out before I could check.', 'I could not confirm the year.', 'Want me to run one more search to fill in the river?', 'Das Jahr ist nicht belegt.', 'Soll ich noch einmal nach dem Jahr suchen?'])('stopped early: %s', (t) => { expect(stoppedEarly(t)).toBe(true); });
  it.each(['1. Gotthard, 57.1 km, 2016.', 'Want me to open it?', 'The plant was opened in 2017 after a delay.'])('complete: %s', (t) => { expect(stoppedEarly(t)).toBe(false); });
  it('signs of a far script leave a query, unless the person writes them', () => {
    expect(plainQuery('storage能力 capacity', 'three plants')).toBe('storage capacity'); expect(plainQuery('東京 weather', 'weather in 東京')).toBe('東京 weather'); expect(plainQuery('東京', 'weather')).toBe('東京');
  });
  it('the notes say what to do', () => {
    expect(misfitNote({ wrong: [{ thing: 'Plant C', why: 'no pumps' }], missing: [] }, 5)).toContain('- Plant C: no pumps'); expect(goOnNote(4)).toContain('4 searches'); expect(researchFact(12)).toContain('12 searches');
    expect(proofPrompt('q', 'a', 'x'.repeat(200_000)).length).toBeLessThan(93_000);
  });
  it('a Word file or PDF that the tool read back may be called verified', () => {
    const said = 'The Word file is saved and has been verified: plants.docx.';
    expect(withholdUnsupportedActionClaims(said, ['create_office_document']).text).toBe(said); expect(withholdUnsupportedActionClaims(said, ['calculate']).withheld).toHaveLength(1);
  });
});

describe('proof in place of an opinion', () => {
  const evidence = ['[S1.1]', 'Title: Storage plants of Norland', 'URL: https://a.example/list', 'Evidence: Alta Dam pumped-storage 880 MW. Berg pumped-storage 780 MW. Cora Dam pumped-storage 630 MW. Dale pumped-storage 336 MW.', '', '[S2.1]', 'Title: Alta plant - maker', 'URL: https://b.example/alta', 'Evidence: Alta is a pumped storage plant with four units.', '', '[S3.1]', 'Title: Cora Hydro Plant - owner', 'URL: https://c.example/cora', 'Evidence: Cora started operating in 1992. Installed power 630 MW.'].join('\n');
  const pages = readPages(evidence); const reply = (o: object) => 'Here: ' + JSON.stringify({ kind: 'pumped-storage plant', words: ['pumped', 'pump-turbine'], ...o });
  it('pages are read with their name and address', () => { expect(pages.map((p) => [p.marker, p.title, p.url])).toEqual([['S1.1', 'Storage plants of Norland', 'https://a.example/list'], ['S2.1', 'Alta plant - maker', 'https://b.example/alta'], ['S3.1', 'Cora Hydro Plant - owner', 'https://c.example/cora']]); });
  it('a thing whose own page is silent, a made-up sentence and a thing left out are named', () => {
    const r = judgeProof(reply({ things: [{ thing: 'Alta Dam', quote: 'Alta is a pumped storage plant with four units.' }, { thing: 'Dale', quote: 'Dale pumped-storage 336 MW.' }, { thing: 'Cora Dam', quote: 'Cora Dam pumped-storage 630 MW.' }], others: [{ thing: 'Berg', quote: 'Berg pumped-storage 780 MW.', figure: '780 MW' }, { thing: 'Alta', quote: 'Alta Dam pumped-storage 880 MW.' }, { thing: 'Eden', quote: 'Eden pumped-storage 900 MW.' }] }), pages)!;
    expect(r.wrong.map((w) => w.thing)).toEqual(['Cora Dam']); expect(r.wrong[0].why).toContain('https://c.example/cora'); expect(r.missing.map((m) => m.thing)).toEqual(['Berg']);
    expect(judgeProof(reply({ things: [{ thing: 'Alta', quote: 'Alta is a pumped storage plant with four units.' }, { thing: 'Dale', quote: 'Dale pumped-storage 336 MW.' }, { thing: 'Eden', quote: 'Eden is a pumped-storage plant in the north.' }] }), pages)!.wrong.map((w) => w.thing)).toEqual(['Eden']);
  });
  it('says nothing when the question was not about a kind, or the reply cannot be read', () => {
    expect(judgeProof(reply({ things: [{ thing: 'Hungary 27 %', quote: '' }, { thing: 'Finland 25.5 %', quote: '' }] }), pages)).toEqual({ wrong: [], missing: [] });
    expect(judgeProof('no', pages)).toBeNull(); expect(judgeProof('{"kind":', pages)).toBeNull(); expect(judgeProof(reply({ things: [] }), [])).toBeNull(); expect(judgeProof('{"kind":"x","words":[],"things":[]}', pages)).toBeNull();
  });
});

describe('a page to use', () => {
  it.each(['Make me a page for planning our meals of the week', 'Build a small web app to track my water', 'I need a tip calculator', 'Bau mir eine Seite für unsere Einkaufsliste', 'Ich brauche einen Haushaltsrechner', 'Create countdown.html for our wedding'])('%s', (t) => { expect(asksForPage(t)).toBe(true); });
  it.each(['Put all of it on one page as a PDF', 'Write a two-page letter', 'Which app is good for hiking?', 'todo-app.html loses everything when I close it, fix it', 'Open the page', 'Build me an Android app', 'Nice. Now in dark.'])('not: %s', (t) => { expect(asksForPage(t)).toBe(false); });
  it('the rule is short enough for every such turn', () => { expect(PAGE_RULE.length).toBeLessThan(3_200); expect(PAGE_RULE).toContain('seven columns or seven rows'); });
});
