import { describe, expect, it } from 'vitest';
import { asksForTripCosts } from '../runtime/tripCosts';

describe('a trip with a budget', () => {
  it('is known in everyday words', () => {
    for (const q of ['Plan 3 days in Vienna for four friends, budget 900 euro', 'How much would a weekend trip to Prague cost for two?', 'Suggest a cheap day trip from Munich', 'Plane 2 Tage in Hamburg für 300 Euro', 'Was kostet ein Städtetrip nach Rom, schlag was vor, Vorschlag bitte', 'plan a holiday in Greece under $2000', 'can we afford four days in Oslo?'])
      expect(asksForTripCosts(q), q).toBe(true);
  });
  it('is not a plan without money, work, a story or a bill', () => {
    for (const q of ['Plan 3 days in Vienna', 'Plan the rest of my day', 'Write a story about a trip that cost 100 euro', 'Add up my travel expenses in trip.csv, budget 500 euro', 'What is my budget?', 'Plan the sprint, 3 days in review, cost 5 points', 'How much is 17 times 23?', '']) expect(asksForTripCosts(q), q).toBe(false);
  });
});
