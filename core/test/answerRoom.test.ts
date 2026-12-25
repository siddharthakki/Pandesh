import { describe, expect, it } from 'vitest';
import { answerRoom } from '../runtime/answerRoom';

describe('the room for one answer', () => {
  const local = { cloud: false, cloudThinks: false };
  it('a drawn work on a large local window is never cut off by a number of ours', () => { expect(answerRoom({ ...local, windowTokens: 131_072, drawn: true })).toBe(131_072); });
  it('other work on a large local window', () => { expect(answerRoom({ ...local, windowTokens: 131_072, drawn: false })).toBe(32_768); });
  it('a small window keeps room for the prompt, drawn or not', () => { for (const drawn of [true, false]) expect(answerRoom({ ...local, windowTokens: 32_768, drawn })).toBe(12_288); });
  it('a cloud model: more only when it has been seen thinking', () => { expect(answerRoom({ cloud: true, cloudThinks: true, windowTokens: 200_000, drawn: false })).toBe(32_768); expect(answerRoom({ cloud: true, cloudThinks: false, windowTokens: 200_000, drawn: false })).toBe(12_288); });
});
