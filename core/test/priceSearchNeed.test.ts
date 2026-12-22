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
    for (const q of ['What is the price difference?', 'Now I care most about price.', 'Give me a short shopping note.', 'Which product did we discuss?', 'Can I offer them tea?', 'What is a good price strategy for my bakery?', 'Is it a big deal?', 'What is a good deal breaker question?'])
      expect(needsPriceSearch(q, 'An answer without any amount.', [q]), q).toBe(false);
  });
  it('a number is not a budget: recipes, plans, gifts, code, travel', () => {
    for (const q of ['Suggest a dinner for 4 people', 'Show me a training plan for 2 weeks', 'Recommend three books for 10 year old kids', 'Find a good name for 3 kittens', 'Suggest a gift for 5 year olds', 'Show me how to write an if statement for 3 cases',
      'Suggest a route through Vienna for 2 days', 'Recommend exercises for 15 minutes a day', 'Show me a loop that runs up to 10 times', 'Find a recipe for 12 muffins', 'Suggest a hike under 10 km', 'Recommend a password policy for 50 employees',
      'Find the bug for case 3', 'Show me a regex for 5 digit numbers', 'Suggest a game for 6 players', 'Suggest an item for 3 agenda points', 'Which device runs for 10 hours?', 'Plan a trip for 4 to Rome', 'Show a meal plan below 1800 calories',
      'Recommend a film for 2 on Friday', 'What does this hardware cost in power for 8 hours a day?', 'Suggest a shopping list for 3 days', 'Write a thank you note for 20 guests', 'How do I offer help politely?'])
      expect(needsPriceSearch(q, 'An answer without any amount.', [q]), q).toBe(false);
    for (const q of ['Suggest a gift for 50 euros', 'Recommend headphones under $100', 'Find a tent up to 200 €', 'Show me monitors below EUR 300', 'A kitchen machine for 250 euro', 'Suggest a hotel under £120 a night', 'Any good offers for bikes?'])
      expect(needsPriceSearch(q, 'Here you go.', [q]), q).toBe(true);
  });
  it('compares whole amounts, however they are written', () => {
    expect(quotesPriceFromNowhere('It costs €25.', ['In 2025 I bought one, article 125, 25.5 kg'])).toBe(true);
    expect(quotesPriceFromNowhere('It costs €1.', ['€1,299'])).toBe(true);
    for (const [said, given] of [['€1,299', '1299 euro'], ['1.299,00 €', '$1,299.00'], ['€12.50', '12,50 EUR'], ['€12.5', '12.50 €'], ['€800', 'A costs 800, B 650'], ['€300', 'total: 300.']])
      expect(quotesPriceFromNowhere(`It is ${said}.`, [given!]), `${said} / ${given}`).toBe(false);
  });
  it('an amount the person or a tool gave is no invention; any other one is', () => {
    expect(quotesPriceFromNowhere('B costs €650, A costs 800 €.', ['A is €800 and B is €650'])).toBe(false);
    expect(quotesPriceFromNowhere('It is 389,00 EUR there.', ['price 389,00 EUR including VAT'])).toBe(false);
    expect(quotesPriceFromNowhere('It is about $49.99.', ['a mouse'])).toBe(true);
    expect(quotesPriceFromNowhere('Take 2 litres for 40 square metres.', ['paint'])).toBe(false);
  });
});
