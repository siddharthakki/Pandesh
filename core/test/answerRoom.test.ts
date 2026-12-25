import { describe, expect, it } from 'vitest';
import { answerRoom } from '../runtime/answerRoom';

describe('the room for one answer', () => {
  const local = { cloud: false, cloudThinks: false };
  it('a model on this PC is never cut off by a number of ours, only by its own window', () => { for (const windowTokens of [32_768, 65_536, 131_072]) expect(answerRoom({ ...local, windowTokens })).toBe(windowTokens); });
  it('a cloud model: more only when it has been seen thinking', () => { expect(answerRoom({ cloud: true, cloudThinks: true, windowTokens: 200_000 })).toBe(32_768); expect(answerRoom({ cloud: true, cloudThinks: false, windowTokens: 200_000 })).toBe(12_288); });
});
