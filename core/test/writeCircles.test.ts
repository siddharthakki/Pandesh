import { describe, expect, it } from 'vitest';
import { WriteCircles } from '../runtime/writeCircles';

describe('writing one file again and again', () => {
  it('goes on as long as the text is a new one', () => {
    const w = new WriteCircles(); let before: Buffer | null = null;
    for (let i = 0; i < 60; i++) { expect(w.goesRound('page.html', before, `version ${i}`)).toBe(false); before = Buffer.from(`version ${i}`); }
  });

  it('stops when it comes back to the same texts, and leaves other files alone', () => {
    const w = new WriteCircles(); const went: boolean[] = []; let before: Buffer | null = Buffer.from('a');
    for (let i = 0; i < 6; i++) { const next = i % 2 ? 'a' : 'b'; went.push(w.goesRound('x.css', before, next)); before = Buffer.from(next); }
    // b is new; a, b, a are three returns; the fourth is a circle.
    expect(went).toEqual([false, false, false, false, true, true]);
    expect(w.goesRound('y.css', Buffer.from('a'), 'b')).toBe(false);
  });

  it('has an end even when every text differs', () => {
    const w = new WriteCircles(); let n = 0;
    while (!w.goesRound('log.txt', null, String(n)) && n < 1_000) n += 1;
    expect(n).toBe(200);
  });
});
