/**
 * Owner decision 2026-12-01 (Build 240): "Note: …" is an actual note (Everyday Notes, saved at once), "Remember: …" and
 * "Remember that …" are persistent memory (Core, behind the memory Allow card). An explicit prefix decides; the wording
 * after it does not.
 */
import { describe, expect, it } from 'vitest';
import { parseEverydayIntent } from '../src/host/everydayToolsIntent';

describe('"Note:" is a note, "Remember:" / "Remember that" is memory', () => {
  it.each([
    ['Note: the rice supplier delivers on Wednesdays', 'the rice supplier delivers on Wednesdays'],
    ['note: buy oat milk', 'buy oat milk'],
    ['Note : gate code is in the blue folder', 'gate code is in the blue folder'],
    ['Please note: the plumber comes on Tuesday', 'the plumber comes on Tuesday'],
    // A fact about the person is still a note when the person says "Note:".
    ["Note: I don't like coffee", "I don't like coffee"],
    ['Note: my home is Ulm', 'my home is Ulm'],
  ])('"%s" is saved as a note', (text, body) => {
    expect(parseEverydayIntent(text)).toEqual({ kind: 'remember_note', body });
  });

  it.each([
    "Remember: I don't like coffee",
    'Remember: the invoice is due on Friday',
    'remember: gate code 4711',
    'Remember that the invoice is due on Friday',
    'Remember that I need to buy milk',
    'Please remember that the plumber comes on Tuesday',
    "Remember that I don't like coffee",
  ])('"%s" goes to Core memory', (text) => {
    expect(parseEverydayIntent(text)).toBeNull();
  });

  it.each([
    'Remember to call Anna tomorrow',
    'remember the gate code 4711',
  ])('other "remember …" jottings are unchanged (quick note): %s', (text) => {
    expect(parseEverydayIntent(text)).toMatchObject({ kind: 'remember_note' });
  });

  it('a sentence that only mentions a note is not a note command', () => {
    expect(parseEverydayIntent('What did I note about the printer?')).toMatchObject({ kind: 'find_notes' });
    expect(parseEverydayIntent('Notes from the meeting are in my inbox')).toBeNull();
  });

  it('a "Note:" message that also asks for something else goes to Core whole', () => {
    expect(parseEverydayIntent('Note: the plumber comes on Tuesday. Remind me on Monday to tidy the bathroom.')).toBeNull();
  });
});
