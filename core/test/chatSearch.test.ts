/** Questions about what was said months ago. Everything here is invented. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createPiHarness, type PiHarness, type ScriptedModelCall } from './support/piHarness';
import { appendMessage, createConversation } from '../domain/conversations';
import { findInChats, olderChatsFact, searchChatsTool } from '../runtime/chatSearch';

const NOW = new Date('2026-12-30T20:00:00Z');
let h: PiHarness; const last = (c: ScriptedModelCall) => (c.messages as Array<{ role: string; content?: unknown }>).at(-1)!;
function chat(at: string, ...said: string[]): string {
  const id = createConversation(h.db, { mode: 'baat_kar', actor: 'user' }).id; said.forEach((content, i) => appendMessage(h.db, id, { role: i % 2 ? 'assistant' : 'user', content, actor: i % 2 ? 'pi' : 'user' }));
  h.db.run('UPDATE conversations SET createdAt = ? WHERE id = ?', [at, id]); h.db.run('UPDATE conversation_messages SET createdAt = ? WHERE conversationId = ?', [at, id]); return id;
}
beforeEach(async () => { h = await createPiHarness({ script: (c) => ({ text: last(c).role === 'tool' ? 'I found it.' : 'It was the kayak.' }) }); }, 60_000);
afterEach(async () => { await h.close(); });
const old = () => {
  chat('2026-09-12T10:00:00Z', 'Add a dark mode to the kayak rental page, and keep the prices as they are.', 'The kayak page has a dark mode now.');
  chat('2026-09-20T10:00:00Z', 'Draw a green teapot on a chair.', 'I cannot draw here.');
  chat('2026-10-05T10:00:00Z', 'I am planning a weekend in Ghent.', 'Ghent is lovely: the castle, the canals.');
  for (let i = 0; i < 60; i++) chat('2026-10-10T10:00:00Z', `Which screws fit plank number ${i}?`, 'The short ones.');
  chat('2026-12-01T10:00:00Z', 'What did I want for the kayak page in September?', 'I have no record of a kayak page.');
};

it('finds the chat of the time that is named, before a later question about it, and lists a time with few chats', () => {
  old(); const f = olderChatsFact(h.db, 'In September I wanted something for a kayak page. What was it?', null, NOW)!;
  expect(f).toMatch(/2 chats of September 2026/); expect(f).toMatch(/Add a dark mode to the kayak rental page/); expect(f).toMatch(/green teapot/); expect(f).not.toMatch(/no record of a kayak/);
  const all = findInChats(h.db, 'kayak page'); expect(all.hits[0]!.asked).toMatch(/dark mode/);
  expect(olderChatsFact(h.db, 'What was the first picture I asked for in September?', null, NOW)).toMatch(/green teapot/);
  expect(olderChatsFact(h.db, 'Which city did I plan a weekend in, back in October?', null, NOW)).toMatch(/weekend in Ghent[\s\S]*No chat of that time holds: city\./);
});
it('says what it searched when nothing fits, and nothing at all to an ordinary message', () => {
  old(); expect(olderChatsFact(h.db, 'Did I ever tell you about my submarine?', null, NOW)).toMatch(/searched all their 64 other chats[\s\S]*found none of them/); expect(olderChatsFact(h.db, 'Write a poem about kayaks', null, NOW)).toBeNull();
});
it('the tool finds words, lists a time and opens a chat', async () => {
  old(); const t = searchChatsTool({ db: h.db, conversationId: null, room: () => 6_000 }); const run = async (a: object) => String((await t.execute('x', a)).content[0].text);
  const hit = await run({ query: 'kayak' }); expect(hit).toMatch(/dark mode/); const id = /chat (conv_[\w-]+)/.exec(hit)![1];
  expect(await run({ chat: id })).toMatch(/They wrote: Add a dark mode[\s\S]*You answered: The kayak page has/); expect(await run({ from: '2026-09', to: '2026-09' })).toMatch(/^2 chats of that time/);
  expect(await run({ query: 'submarine' })).toMatch(/Nothing in 64 chats since 2026-09-12/); expect(await run({})).toMatch(/Say what to look for/); expect(await run({ from: 'soon' })).toMatch(/YYYY-MM-DD/);
});
it('thousands of chats are searched in a moment', () => {
  h.db.transaction(() => { for (let i = 0; i < 1_500; i++) chat('2026-11-10T10:00:00Z', `Note ${i}: ${'the shelf in the cellar holds jam and tins '.repeat(8)}`, 'Noted. '.repeat(60)); }); old();
  const at = Date.now(); expect(findInChats(h.db, 'green teapot').hits[0]!.asked).toMatch(/teapot/); expect(Date.now() - at).toBeLessThan(5_000);
}, 60_000);
it('reaches the model with the question, and the tool is there', async () => {
  const month = new Date(Date.now() - 75 * 86_400_000); chat(month.toISOString(), 'Add a dark mode to the kayak rental page.', 'Done.');
  const t = await h.run(`Do you remember what I wanted for the kayak page?`); const c = t.modelCalls[0]!;
  expect(JSON.stringify(c.messages)).toMatch(/OLDER CHATS[\s\S]*Add a dark mode to the kayak rental page/); expect(c.tools).toContain('search_chats');
}, 60_000);
