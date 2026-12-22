import { afterEach, describe, expect, it } from 'vitest';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const ask = async (question: string, reply: string) => { h = await createPiHarness({ script: () => ({ text: reply }) }); return h.run(question); };

it('details to keep in mind for this chat: the person gets an answer, not two notices (22 Dec 2026)', async () => {
  const t = await ask('For a hypothetical trip to Vienna, I want to go by train on Saturday. Keep these details in mind.', 'I have updated your preferences for the hypothetical trip to Vienna: you want to travel by train on Saturday.');
  expect(t.reply).toBe('I have this in our conversation; I did not save it to memory.');
  expect(t.outcome.state).not.toBe('failed');
}, 60_000);

it('a real request to remember that no tool carried out is never reported as kept', async () => {
  const t = await ask('Remember that my dentist is on the second floor and also update my address, please.', 'I have updated your preferences.');
  expect(t.reply).not.toContain('I have this in our conversation');
}, 60_000);

describe('a claim of a memory change nobody asked for (Build 343, evaluation journey MS-21, 22 Dec 2026)', () => {
  const claim = 'I have updated your preferences for the trip to Vienna: train, on Saturday.';
  it('is put right in a few words, once, and the rest of the reply stays', () => {
    const r = withholdUnsupportedActionClaims(`${claim} I have saved it to your profile. Do you need a hotel?`, [], { memoryOperationInScope: false });
    expect(r.withheld.map((w) => w.putRight)).toEqual([true, true]); // reported, but not counted as something that failed
    expect(r.text).toBe('I have this in our conversation; I did not save it to memory. Do you need a hotel?');
  });
  it('is still NOT DONE when a save was asked for, or when something was said to be deleted', () => {
    expect(withholdUnsupportedActionClaims(claim, [], { memoryOperationInScope: true }).text).toContain('Not performed');
    expect(withholdUnsupportedActionClaims(claim, []).text).toContain('Not performed');
    expect(withholdUnsupportedActionClaims('I have deleted your preferences from memory.', [], { memoryOperationInScope: false }).text).toContain('Not performed');
  });
});
