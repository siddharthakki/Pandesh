/** The words and the time a question about older chats names. */
import { describe, expect, it } from 'vitest';
import { asksOlderChats, chatWords, periodIn } from '../runtime/chatSearch';

const NOW = new Date('2026-12-30T20:00:00Z');
it('one word in its forms is one word', () => { for (const [a, b] of [['plan', 'planning'], ['planned', 'plan'], ['dogs', 'dog'], ['picture', 'image'], ['calculator', 'calculates'], ['Fahrräder', 'Fahrrädern']]) expect([...chatWords(a!)], a).toEqual([...chatWords(b!)]); });
describe('the time a question names', () => {
  it.each([['back in September', '2026-08-31', '2026-10-01'], ['im Oktober', '2026-09-30', '2026-11-01'], ['in May 2025', '2025-04-30', '2025-06-01'], ['last month', '2026-10-31', '2026-12-01'], ['three months ago', '2026-08-30', '2026-11-01'], ['vor zwei Wochen', '2026-12-10', '2026-12-22'], ['10 days ago', '2026-12-19', '2026-12-22']])('%s', (t, from, to) => {
    const p = periodIn(`What did I say ${t}?`, NOW)!; expect([p.from.slice(0, 10), p.to.slice(0, 10)]).toEqual([from, to]);
  });
  it.each(['What may I eat?', 'I may have said it', 'nothing about a time', 'in May 2031'])('"%s" names none', (t) => { expect(periodIn(t, NOW)).toBeNull(); });
  it.each(['What did I tell you in September about the boat?', 'Do you still remember my dog?', 'Which city did we plan for back in October?', 'Erinnerst du dich an mein Rad?', 'Did I ever mention a cousin?', 'Remember the kayak page?'])('"%s" asks about older chats', (t) => { expect(asksOlderChats(t, NOW)).toBe(true); });
  it.each(['Plan a trip in September', 'What is the weather in March like?', 'Remind me in 3 weeks', 'Write a poem about October', 'Remember that I like tea'])('"%s" does not', (t) => { expect(asksOlderChats(t, NOW)).toBe(false); });
});
