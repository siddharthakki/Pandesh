import { afterEach, describe, expect, it } from 'vitest';
import { needsPriceSearch, quotesPriceFromNowhere } from '../runtime/priceSearchNeed';
import { createPiHarness, type PiHarness } from './support/piHarness';

/**
 * Core threw a finished answer away and had the model answer "based only on" a web search because of one word in the message
 * (Build 343 with Strata and Gemma, 22 Dec 2026: 7 of 7 such turns got worse).
 */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const NOTE = 'Shopping note\n- Oat cream, dairy-free\n- Lemon, to brighten the dish\n- Check the label for milk traces';
const PAINT = 'That depends on the wall area. Multiply length and height of each wall, take off doors and windows, and divide by 10 for litres per coat. How large is the room?';

describe('a good answer is not replaced by a web search', () => {
  it.each([
    ['Give me a short shopping note.', NOTE],
    ['I need to buy paint for my room. How much?', PAINT],
    ['What should I check before buying anything?', 'Check what really slows the PC down first: open the Task Manager and see whether memory or the disk is full.'],
    ['Write a product description for a wooden chair', 'A solid oak chair with a curved back.'],
    ['Explain how an offer and a contract differ', 'An offer is a proposal; the contract exists once it is accepted.'],
  ])('%s', async (question, answer) => {
    h = await createPiHarness({ answer: 'reject', script: () => ({ text: answer }) });
    const t = await h.run(question);
    expect(t.events.map((e) => e.eventType)).not.toContain('web_research_fallback_invoked');
    expect(t.approvals).toEqual([]);
    expect(t.reply).toBe(answer);
  }, 60_000);
});

describe('prices are still never taken from memory', () => {
  it.each([
    ['find me the cheapest deal for AOC cu34g4zca Monitor', 'Amazon and Newegg usually have it.'], // the report of 17 Nov 2026
    ['I need to buy paint for my room. How much?', 'Paint costs about €25 per litre, so plan €300.'],
  ])('%s', async (question, answer) => {
    h = await createPiHarness({ answer: 'reject', script: () => ({ text: answer }) });
    const t = await h.run(question);
    expect(t.events.map((e) => e.eventType)).toContain('web_research_fallback_invoked');
  }, 60_000);

  it('asks for the market: a search, whatever the reply says', () => {
    for (const q of ['Where can I buy a kneading machine in Ulm?', 'What is the current price of the RTX 5090?', 'Any good deals on headphones?', 'How much does a new dishwasher cost?', 'Recommend a laptop under €800', 'Find a kneading machine for 300 euros', 'Compare the prices of these two phones online'])
      expect(needsPriceSearch(q, 'Here you go.', [q]), q).toBe(true);
  });
  it('a word alone is not that question', () => {
    for (const q of ['What is the price difference?', 'Now I care most about price.', 'Give me a short shopping note.', 'Which product did we discuss?', 'Can I offer them tea?', 'What is a good price strategy for my bakery?', 'Is it a big deal?'])
      expect(needsPriceSearch(q, 'An answer without any amount.', [q]), q).toBe(false);
  });
  it('an amount the person or a tool gave is no invention; any other one is', () => {
    expect(quotesPriceFromNowhere('B costs €650, A costs 800 €.', ['A is €800 and B is €650'])).toBe(false);
    expect(quotesPriceFromNowhere('It is 389,00 EUR there.', ['price 389,00 EUR including VAT'])).toBe(false);
    expect(quotesPriceFromNowhere('It is about $49.99.', ['a mouse'])).toBe(true);
    expect(quotesPriceFromNowhere('Take 2 litres for 40 square metres.', ['paint'])).toBe(false);
  });
});
