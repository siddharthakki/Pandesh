/** An order stays an order, however politely it is put; a question stays a question (23 Dec 2026: a program was written into the chat, into no file, and called "an answer, not a task"). */
import { afterEach, describe, expect, it } from 'vitest';
import { classifyRequestKind, ordersWork } from '../runtime/makeIntent';
import { TALKING, TWO_SENTENCES, UNSEEN_TALK } from './support/makingWordings';
import { createPiHarness, type PiHarness } from './support/piHarness';

const kind = (t: string, aboutFiles = false) => classifyRequestKind(t, { aboutFiles });
describe('what the person is going to do, and a question about it', () => {
  it.each(['I want to make the pancakes from recipe.txt for 7 people. How much of everything?', 'We are going to build the bed in bed.md twice. How many screws do we need?', 'Ich möchte die Waffeln aus rezept.txt für 6 machen, wie viel Mehl brauche ich?', "I'd like to write to the landlord about lease.txt. What should I watch out for?"])('is a question: %s', (t) => { expect(kind(t, true)).toBe('answer'); });
  it.each(['I want you to make list.txt from recipe.txt. Ok?', 'Make list.txt from recipe.txt, will you?', 'I want to bake on Sunday. Can you write the amounts from recipe.txt into list.txt?', 'I need to send this today. Please fix the date in letter.txt?', 'Rename the photos in the folder pics, ok?'])('stays an order: %s', (t) => { expect(kind(t, true)).toBe('action'); });
});

describe('orders', () => {
  it.each(['Can you make me a game with falling leaves?', 'Could you please build us a little website for the choir?', 'Would you turn these photos into a slideshow video?', 'I would love a page for our street party.', 'Can you make the export in tool.py use semicolons?', 'Could you make the report print the week number when I add --week?',
    'Can you take out the last column in list.xlsx? Please remove the second sheet as well.', 'Kannst du mir eine Seite für den Chor machen?', 'Mach bitte, dass rechnung.py auch Cent anzeigt.', 'Kannst du in logo.svg die Schrift größer machen?'])('without any context: %s', (t) => expect(kind(t)).toBe('action'));
  it.each(['Can you make it nicer?', 'Make this nicer.', 'Could you change the number on both pages?', 'Can you make the list show the oldest first?', 'Kannst du das schöner machen?', 'Ändere bitte die Farbe auf beiden Seiten.'])('about the files of the folder: %s', (t) => { expect(kind(t, true)).toBe('action'); });
  it.each(TWO_SENTENCES.map((w) => w.text))('said in two sentences: %s', (t) => expect(kind(t, true)).toBe('action'));
});
describe('questions and texts for the chat', () => {
  it.each(['Can you explain how the page works?', 'How do I make a website?', 'Could you make sense of this error in app.js?', 'Would you tell me what the script does?', 'What would make this page nicer?', 'Is it possible to change the number on both pages?', 'What is 2+3? Use the calculator.', 'Add one and one, again and again.', 'Can you make me a poem about spring?',
    'Can you make me a list of ideas?', 'Can you make a table comparing tea and coffee?', 'Make this nicer: Dear team, see you.', 'Kannst du mir erklären, wie die Seite funktioniert?', 'Wie mache ich eine Webseite?', ...TALKING, ...UNSEEN_TALK])('%s', (t) => { expect(ordersWork(t)).toBe(false); expect(ordersWork(t, { aboutFiles: true })).toBe(false); expect(kind(t)).toBe('answer'); });
  it('"make it shorter" is about the last answer when no files are in play', () => expect(kind('Can you make it shorter?')).toBe('answer'));
});
describe('whole turns', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const CODE = 'Here is the new code:\n\n```js\nconsole.log(1)\n```\nIt now shows the week.';
  const unfinished = (t: { events: Array<{ eventType: string; metadata: unknown }> }) => t.events.filter((e) => e.eventType === 'turn_unfinished').map((e) => (typeof e.metadata === 'string' ? JSON.parse(e.metadata) : e.metadata as { reason: string }).reason);
  it('code in the chat and in no file, asked for with "Can you ...?": not done, and handed on', async () => {
    h = await createPiHarness({ files: { 'tool.js': 'console.log(0)\n' }, script: () => ({ text: CODE }) });
    const t = await h.run('Can you make tool.js print the week number?'); expect(unfinished(t)).toEqual(['nothing_built']); expect(t.reply).toMatch(/^\*\*NOT DONE\*\*/);
  }, 90_000);
  it('a poem and then "can you make it shorter?": the shorter poem is the answer', async () => {
    h = await createPiHarness({ script: () => ({ text: 'Leaves fall.' }) }); const c = await h.run('Write a poem about autumn.');
    const id = h.db.get<{ id: string }>('SELECT r.conversationId AS id FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [c.attemptId])!.id;
    const t = await h.run('Can you make it shorter?', { conversationId: id }); expect(unfinished(t)).toEqual([]); expect(t.reply).toBe('Leaves fall.');
  }, 90_000);
});
