import { describe, expect, it } from 'vitest';
import { ageText, isOld, shortReason } from '../renderer-v2/src/boardModel';

const now = Date.parse('2026-12-04T18:00:00Z');

describe('Build 263: short Work cards', () => {
  it('keeps the first sentence of a long reason and says there is more', () => {
    const r = shortReason('The worker made no changes and explained why. `git status --porcelain` is empty, confirming no changes were made.');
    expect(r).toEqual({ short: 'The worker made no changes and explained why.', more: true });
    expect(shortReason('Paused.')).toEqual({ short: 'Paused.', more: false });
    expect(shortReason('')).toEqual({ short: '', more: false });
    expect(shortReason('x'.repeat(400)).short.length).toBeLessThanOrEqual(140);
  });

  it('says ages in plain words and moves week-old worker tasks out of "needs you"', () => {
    expect(ageText('2026-12-04T17:59:30Z', now)).toBe('just now');
    expect(ageText('2026-12-04T17:48:00Z', now)).toBe('12 min ago');
    expect(ageText('2026-11-24T13:58:00Z', now)).toBe('10 days ago');
    expect(isOld('2026-11-24T13:58:00Z', now)).toBe(true);
    expect(isOld('2026-12-01T13:58:00Z', now)).toBe(false);
    expect(isOld(null, now)).toBe(false);
  });
});
