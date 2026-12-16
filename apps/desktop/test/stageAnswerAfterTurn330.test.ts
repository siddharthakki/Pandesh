import { describe, expect, it } from 'vitest';
import { answerAfterTurn } from '../renderer-v2/src/stage/live/liveModel';

// Scene 04 (2026-12-16): the declined turn's long "NOT DONE" answer stayed in the Stage's answer panel beside the next
// turn's short "Done" (typed in the Chat panel, so the Stage's own send never cleared it).
describe('Build 330: the answer panel follows the newest reply', () => {
  it('a short reply closes the panel instead of leaving the previous answer on screen', () => {
    expect(answerAfterTurn('att_2', 'Done — order-note.txt is now created.')).toBeNull();
    expect(answerAfterTurn('att_2', '')).toBeNull();
  });
  it('a long or structured reply opens in the panel, for its own attempt', () => {
    const long = 'NOT DONE: the requested work did not happen.\n\n- approve the card\n- or save it elsewhere';
    expect(answerAfterTurn('att_1', long)).toEqual({ id: 'att_1', text: long });
  });
});
