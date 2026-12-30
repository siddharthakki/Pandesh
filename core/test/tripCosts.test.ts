import { describe, expect, it } from 'vitest';
import { asksForTripCosts, changesTripCosts } from '../runtime/tripCosts';

describe('a trip with a budget', () => {
  it('is known in everyday words', () => {
    for (const q of ['Plan 3 days in Vienna for four friends, budget 900 euro', 'How much would a weekend trip to Prague cost for two?', 'Suggest a cheap day trip from Munich', 'Plane 2 Tage in Hamburg für 300 Euro', 'Was kostet ein Städtetrip nach Rom, schlag was vor, Vorschlag bitte', 'plan a holiday in Greece under $2000', 'can we afford four days in Oslo?'])
      expect(asksForTripCosts(q), q).toBe(true);
  });
  it('is known when no trip and no plan is named', () => {
    for (const q of ['Give us three weekend ideas by car, 400 euro at most', 'Where could we go for a weekend by train with 250 euros?', 'Any options for a getaway in May under €500?', 'Gib mir zwei Ideen für ein Wochenende an der See, höchstens 300 Euro', 'Wohin mit dem Zug? Wochenendtrip für zwei, 200 €']) expect(asksForTripCosts(q), q).toBe(true);
    for (const q of ['Give me two options for a laptop under 600 euros', 'Give me ideas for the weekend', 'Which options do I have to pay 300 euros back?', 'Give me two ideas for a present, 50 euros']) expect(asksForTripCosts(q), q).toBe(false);
  });
  it('goes on when the next message only changes it', () => {
    const before = 'Give us three weekend ideas by car, 400 euro at most';
    for (const q of ['One night more', 'And with 300 euros?', 'We are four people now', 'Lieber eine Woche später im März', 'Make it cheaper']) expect(changesTripCosts(q, before), q).toBe(true);
    for (const q of ['Thanks!', 'Put it into trip.md', 'What is the capital of Peru?']) expect(changesTripCosts(q, before), q).toBe(false);
    expect(changesTripCosts('One night more', 'Remind me to call Tom')).toBe(false);
  });
  it('is not a plan without money, work, a story or a bill', () => {
    for (const q of ['Plan 3 days in Vienna', 'Plan the rest of my day', 'Write a story about a trip that cost 100 euro', 'Add up my travel expenses in trip.csv, budget 500 euro', 'What is my budget?', 'Plan the sprint, 3 days in review, cost 5 points', 'How much is 17 times 23?', '']) expect(asksForTripCosts(q), q).toBe(false);
  });
});
