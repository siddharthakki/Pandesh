import { describe, expect, it } from 'vitest';
import { factorNote, wrongFactor } from '../runtime/scaleFactor';

const CHILI = 'Chili für 2\n300 g Hackfleisch\n1 Dose Tomaten\n250 g Bohnen\n1 Zwiebel';
const ASK = 'Ich koche am Samstag Chili für 5 Leute, chili.txt ist für 2. Was muss ich einkaufen, wenn ich noch 400 g Bohnen habe?';
describe('amounts for another number of people', () => {
  it('finds the wrong factor, whether it is written as a factor, as "x 1.5" or not at all', () => {
    expect(wrongFactor('Menge auf 5 hochgerechnet (Faktor 1,5):\n- 450 g Hackfleisch (300 g × 1,5)', ASK, CHILI)).toEqual({ used: 1.5, right: 2.5, from: 2, to: 5 });
    expect(wrongFactor('- 450 g Hackfleisch (300 g × 1,5)\n- 2 Zwiebeln (1 × 1,5)', ASK, CHILI)?.used).toBe(1.5);
    expect(wrongFactor('Einkaufen:\n- **450 g** Hackfleisch\n- 375 g Bohnen, du hast 400 g', ASK, CHILI)).toEqual({ used: 1.5, right: 2.5, from: 2, to: 5 });
    expect(factorNote({ used: 1.5, right: 2.5, from: 2, to: 5 })).toMatch(/scales by 1.5, but from 2 to 5 it is 2.5/);
  });
  it('is silent about a right one, in any form, and when it cannot know', () => {
    for (const ok of ['Faktor 2,5: 750 g Hackfleisch', '5/2 = 2.5, so 750 g', '- 750 g Hackfleisch\n- 625 g Bohnen (225 g fehlen)\n- 3 Zwiebeln', 'Du brauchst 3 Dosen und 3 Zwiebeln.']) expect(wrongFactor(ok, ASK, CHILI)).toBeNull();
    expect(wrongFactor('Factor 1.75: 437.5 g flour, 875 ml milk', 'I want to make the pancakes from recipe.txt for 7 people.', 'Pancakes for 4\n250 g flour\n500 ml milk')).toBeNull();
    expect(wrongFactor('Factor 1.5: 375 g flour', 'I want to make the pancakes from recipe.txt for 7 people.', 'Pancakes for 4\n250 g flour\n500 ml milk')?.right).toBe(1.75);
    expect(wrongFactor('Factor 1.5', 'Make it for 6 people.', 'A list of 20 recipes for 2, for 4, for 8 people')).toBeNull(); // which of them?
    expect(wrongFactor('Total 14 × 2 = 28 and 9 × 2 = 18', 'What do two tickets cost for 3 days?', 'Ticket 14, 9')).toBeNull();
    expect(wrongFactor('It takes 45 min, 2 × 20 min and 2 × 5 min.', 'How long is the pizza in the oven for 4 people?', 'Pizza for 2: 20 min')?.used ?? null).not.toBe(20);
  });
});
