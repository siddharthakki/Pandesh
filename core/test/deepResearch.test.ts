import { describe, expect, it } from 'vitest';
import { asksForSeveralFacts, fitPrompt, goOnNote, misfitNote, readMisfit, researchFact, searchesPerTurn, stoppedEarly } from '../domain/deepResearch';
import { PAGE_RULE, asksForPage } from '../domain/pageLook';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

describe('looking something up until it is complete', () => {
  it('a large window has room for more searches', () => { expect([searchesPerTurn(131_072), searchesPerTurn(32_768)]).toEqual([12, 3]); });
  it.each(['Which are the three largest pumped-storage plants in Norway, with a source for each?', 'Compare the two best e-readers', 'Welche drei EU-Länder haben den höchsten Mehrwertsteuersatz? Bitte mit Quelle.', 'Make a table of the longest rivers in Europe', 'Recherchiere alle Anbieter in der Stadt'])('several facts: %s', (t) => { expect(asksForSeveralFacts(t)).toBe(true); });
  it.each(['How high is the Zugspitze?', 'Is it raining tomorrow?', 'Write a mail to Tom', 'What did I pay for the three tickets?'])('not: %s', (t) => { expect(asksForSeveralFacts(t)).toBe(false); });
  it.each(['The river is not stated in the sources consulted.', 'My research queries ran out before I could check.', 'I could not confirm the year.', 'Want me to run one more search to fill in the river?', 'Das Jahr ist nicht belegt.', 'Soll ich noch einmal nach dem Jahr suchen?'])('stopped early: %s', (t) => { expect(stoppedEarly(t)).toBe(true); });
  it.each(['1. Gotthard, 57.1 km, 2016.', 'Want me to open it?', 'The plant was opened in 2017 after a delay.'])('complete: %s', (t) => { expect(stoppedEarly(t)).toBe(false); });
  it('the look at the answer is read safely', () => {
    expect(readMisfit('x {"wrong":[{"thing":"Plant C","why":"no pumps"},{"thing":3}],"missing":"no"} y')).toEqual({ wrong: [{ thing: 'Plant C', why: 'no pumps' }], missing: [] });
    expect(readMisfit('all right')).toBeNull(); expect(readMisfit('{"wrong":[')).toBeNull();
    expect(misfitNote({ wrong: [{ thing: 'Plant C', why: 'no pumps' }], missing: [] }, 5)).toContain('- Plant C: no pumps');
    expect(goOnNote(4)).toContain('4 searches'); expect(researchFact(12)).toContain('12 searches'); expect(fitPrompt('q', 'a', 'x'.repeat(70_000)).length).toBeLessThan(63_000);
  });
  it('a Word file or PDF that the tool read back may be called verified', () => {
    const said = 'The Word file is saved and has been verified: plants.docx.';
    expect(withholdUnsupportedActionClaims(said, ['create_office_document']).text).toBe(said); expect(withholdUnsupportedActionClaims(said, ['calculate']).withheld).toHaveLength(1);
  });
});

describe('a page to use', () => {
  it.each(['Make me a page for planning our meals of the week', 'Build a small web app to track my water', 'I need a tip calculator', 'Bau mir eine Seite für unsere Einkaufsliste', 'Ich brauche einen Haushaltsrechner', 'Create countdown.html for our wedding'])('%s', (t) => { expect(asksForPage(t)).toBe(true); });
  it.each(['Put all of it on one page as a PDF', 'Write a two-page letter', 'Which app is good for hiking?', 'todo-app.html loses everything when I close it, fix it', 'Open the page', 'Build me an Android app', 'Nice. Now in dark.'])('not: %s', (t) => { expect(asksForPage(t)).toBe(false); });
  it('the rule is short enough for every such turn', () => { expect(PAGE_RULE.length).toBeLessThan(3_200); expect(PAGE_RULE).toContain('seven columns or seven rows'); });
});
