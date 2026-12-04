import { describe, expect, it } from 'vitest';
import { speechChunks } from '../renderer-v2/src/speechChunks';

describe('Build 262: a reply is spoken in pieces, the first one short', () => {
  it('starts with the first sentence alone, then groups the rest', () => {
    const reply = 'The meeting is at 3 pm tomorrow. It is in the small room on the second floor. Bring the budget sheet. I also added a reminder for 2:45 so you have time to get there.';
    const chunks = speechChunks(reply);
    expect(chunks[0]).toBe('The meeting is at 3 pm tomorrow.');
    expect(chunks.join(' ')).toBe(reply);
    expect(chunks.every((c) => c.length <= 260)).toBe(true);
  });

  it('cuts a long first sentence at a comma, and joins a tiny opener with the next sentence', () => {
    const long = 'I checked every file in the folder, compared the totals against last month, and found three invoices that are missing from the summary sheet you shared.';
    const [first] = speechChunks(long);
    expect(first.length).toBeLessThanOrEqual(140);
    expect(first.endsWith(',')).toBe(true);
    expect(speechChunks('Sure. Here is the plan for today.')[0]).toBe('Sure. Here is the plan for today.');
  });

  it('keeps every word and handles text without punctuation or empty text', () => {
    expect(speechChunks('')).toEqual([]);
    expect(speechChunks('no punctuation here')).toEqual(['no punctuation here']);
    const text = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    expect(speechChunks(text).join(' ')).toBe(text);
  });
});
