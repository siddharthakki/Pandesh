/** What the person said early in a long chat is still known, by size and not by a number of turns; what does not fit is looked up, never denied. */
import { afterEach, describe, expect, it } from 'vitest';
import { appendMessage } from '../domain/conversations';
import { ANSWER_LEFT_OUT, boundConversationContext, correctNeverTold, findInConversation } from '../domain/conversationRelevance';
import { createPiHarness, type PiHarness } from './support/piHarness';

const chat = (n: number, long = 0) => Array.from({ length: n }, (_, i) => [{ role: 'user', content: i === 1 ? 'My bike is called Moritz and stands in cellar 12.' : `Question ${i}` }, { role: 'assistant', content: `Answer ${i}${' word'.repeat(long)}` }]).flat();
const size = (l: Array<{ content: string }>) => l.reduce((s, t) => s + t.content.length, 0);

describe('by size', () => {
  it('sixty short turns fit and nothing is cut', () => { const b = boundConversationContext(chat(30), 40_000); expect(b.turns).toHaveLength(60); expect(b.omitted).toBe(0); expect(b.left).toEqual([]); });
  it('the oldest answers go first; every message of the person stays while there is room', () => {
    const all = chat(40, 100); const b = boundConversationContext(all, 12_000);
    expect(size(b.turns)).toBeLessThanOrEqual(12_000); expect(b.turns.filter((t) => t.role === 'user')).toEqual(all.filter((t) => t.role === 'user'));
    expect(b.turns[1].content).toBe(ANSWER_LEFT_OUT); expect(b.turns.slice(-2)).toEqual(all.slice(-2)); expect(b.left[0].content).toMatch(/^Answer 0/); expect(b.left).toHaveLength(b.omitted);
    b.turns.forEach((t, i) => expect(t.role).toBe(i % 2 ? 'assistant' : 'user'));
  });
  it('then the oldest messages of the person, never the last exchange', () => { const all = chat(400); const b = boundConversationContext(all, 5_000); expect(size(b.turns)).toBeLessThanOrEqual(5_000); expect(b.left.some((t) => /Moritz/.test(t.content))).toBe(true); expect(b.turns.slice(-2)).toEqual(all.slice(-2)); expect(boundConversationContext(all, 1).turns).toEqual(all.slice(-2)); });
  it('the cut stays where it is for some turns, so the model need not read all again', () => { const first = (n: number) => boundConversationContext(chat(n, 100), 12_000).turns.findIndex((t) => t.role === 'assistant' && t.content !== ANSWER_LEFT_OUT); expect(new Set([40, 41, 42, 43].map(first)).size).toBeLessThanOrEqual(2); });
});
describe('what is not shown is looked up', () => {
  const left = chat(5);
  it('finds it by its words, also in German', () => {
    expect(findInConversation(left, 'What was my bike called?')[0].text).toContain('Moritz'); expect(findInConversation(left, 'Which cellar?')[0].text).toContain('12'); expect(findInConversation(left, 'What is the weather?')).toEqual([]); expect(findInConversation(left, 'what did you say?')).toEqual([]);
    expect(findInConversation([{ role: 'user', content: 'Mein Schlüssel hängt bei Frau Öztürk.' }], 'Wo hängen meine Schlüssel?')[0].text).toContain('Öztürk');
  });
  it('"you never told me" is not said about a chat that was not seen whole', () => {
    const q = 'What is my bike called?'; const no = 'You have not told me the name of your bike.';
    expect(correctNeverTold(no, left, 3, q, false)).toMatch(/Earlier in this long chat you wrote:[\s\S]*Moritz/); expect(correctNeverTold(no, left, 0, q, false)).toBeNull(); expect(correctNeverTold(no, left, 3, q, true)).toBeNull();
    expect(correctNeverTold('There is no mention of a bike in our conversation. Shall I note it?', left.slice(4), 3, 'What colour is my boat?', false)).toMatch(/no longer see the beginning .* Shall I note it\?$/);
    expect(correctNeverTold('Du hast mir den Namen nicht gesagt.', left, 3, 'Wie heißt mein bike?', false)).toMatch(/^Weiter oben .*[\s\S]*Moritz/);
    for (const fine of ['Your bike is called Moritz.', 'You told me that in the beginning.', 'It is not in the folder.', 'I cannot open files in this chat.']) expect(correctNeverTold(fine, left, 3, q, false), fine).toBeNull();
  });
});
describe('whole turns', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const start = async (turns: number, long: number, reply: (seen: string) => string) => {
    let seen = ''; h = await createPiHarness({ script: (call) => { seen = JSON.stringify(call.messages); return { text: reply(seen) }; } }); const s = h.start('Hello, I plan a tour.'); await s.running;
    for (const m of chat(turns, long)) appendMessage(h.db, s.conversationId, { role: m.role as 'user', content: m.content, actor: 'user' });
    const t = await h.run('What is my bike called?', { conversationId: s.conversationId }); return { t, seen };
  };
  it('58 turns later the model still sees it', async () => { const { seen, t } = await start(58, 0, (s) => (/Moritz/.test(s) ? 'Moritz.' : 'You never told me.')); expect(seen).not.toContain('not shown here'); expect(t.reply).toBe('Moritz.'); }, 90_000);
  it('more than 500 messages: the newest are the ones it sees', async () => { const { seen } = await start(300, 0, () => 'ok'); expect(seen).toContain('Answer 299'); }, 90_000);
  it('a chat too long for the window: Core finds the message, and a denial is put right', async () => { const { seen, t } = await start(200, 60, () => 'You never told me that.'); expect(seen).toContain('not shown here'); expect(seen).toContain('Moritz'); expect(t.reply).toMatch(/Earlier in this long chat[\s\S]*Moritz/); }, 90_000);
});
