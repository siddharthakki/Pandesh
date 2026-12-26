import { describe, expect, it } from 'vitest';
import { learntAs } from '../runtime/skillTurn';

describe('what a turn says about the skills it used', () => {
  it('figures nobody compared are no success; a real check is, and a failure stays one', () => {
    const r = (state: string, notCompared?: string) => learntAs({ state, dimensions: { correctness: { result: 'confirmed', checks: [], ...(notCompared ? { notCompared } : {}) } } } as never);
    expect([r('VERIFIED'), r('VERIFIED', 'whether the figures are right'), r('FAILED', 'x')]).toEqual(['VERIFIED', 'UNVERIFIED', 'FAILED']);
  });
});
