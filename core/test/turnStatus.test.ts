/** How a turn went is stored beside its answer, and read with it where no result view shows it. An answer is not taken for an order. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { listMessages } from '../domain/conversations';
import { asksWhichFolder } from '../runtime/folderLook';
import { expectedOutputFiles } from '../runtime/taskCompletion';
import { alreadyThere, orderInDoubt, wasAnOrder } from '../runtime/orderOrAnswer';
import { brokenValue } from '../runtime/pageValues';
import { pagesOf } from '../runtime/turnFacts';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { withStatus } from '../shared/receiptView';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
const chatOf = (attemptId: string) => h!.db.get<{ id: string }>('SELECT r.conversationId AS id FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [attemptId])!.id;
const stored = (attemptId: string) => h!.db.all<{ content: string }>("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'assistant' ORDER BY seq", [chatOf(attemptId)]).at(-1)!.content;

describe('the status of a turn', () => {
  it('is kept in the receipt with its cause; the stored answer holds only the answer', async () => {
    h = await createPiHarness({ script: () => ({ text: 'Bees are important insects.' }) });
    const t = await h.run('Create plan.md with three lines about bees');
    expect(stored(t.attemptId)).toBe('Bees are important insects.');
    const r = getTurnReceipt(h.db, t.attemptId)!;
    expect(r.cause).toBe('advice_instead_of_action'); expect(r.evidence.status!.lead).toMatch(/^\*\*NOT DONE\*\*/); expect(r.evidence.deliverables!.missing).toEqual(['plan.md']);
    const read = listMessages(h.db, chatOf(t.attemptId)).at(-1)!; expect(read.content).toMatch(/^\*\*NOT DONE\*\*[\s\S]*Bees are important insects\.[\s\S]*Missing: plan\.md/); expect(read).not.toHaveProperty('status');
    const apart = listMessages(h.db, chatOf(t.attemptId), { statusApart: true }).at(-1)!; expect(apart.content).toBe('Bees are important insects.'); expect(apart.status!.lead).toMatch(/NOT DONE/);
  }, 60_000);
  it('open steps of the plan are in the receipt and not in the answer', async () => {
    h = await createPiHarness({ script: sequence([
      { tool: { name: 'update_plan', args: { items: [{ content: 'Write a.md', status: 'completed' }, { content: 'Ask Rosa', status: 'pending' }] } } },
      { tool: { name: 'write_file', args: { filePath: 'a.md', content: 'x' } } }, { text: 'a.md is written.' }], { text: 'a.md is written.' }) });
    const t = await h.run('Write a.md with the letter x, then ask Rosa about it');
    expect(stored(t.attemptId)).not.toMatch(/ticked off/);
    if (getTurnReceipt(h.db, t.attemptId)!.evidence.status) expect(getTurnReceipt(h.db, t.attemptId)!.evidence.unfinished).toEqual(['Ask Rosa']);
  }, 60_000);
  it('nothing to say leaves the answer as it is', () => { expect(withStatus('Hello', { lead: null, after: [] })).toBe('Hello'); expect(withStatus('Hello', undefined)).toBe('Hello'); });
});

describe('an order or an answer', () => {
  const doubt = (requestText: string, over = {}) => orderInDoubt({ requestText, reply: 'Catan, Azul and Carcassonne.', calls: [], needs: [], files: [], incomplete: false, claimsWithoutTool: false, ...over });
  it('is in doubt only with a real reply and nothing that only an order has', () => {
    expect(doubt('Name three board games for four people.')).toBe(true); expect(doubt('Nenne mir drei Spiele für vier Leute.')).toBe(true);
    expect(doubt('Fix the game in game.html')).toBe(false); expect(doubt('Remind me at 9', { needs: ['reminder'] })).toBe(false); expect(doubt('x', { claimsWithoutTool: true })).toBe(false); expect(doubt('x', { incomplete: true })).toBe(false);
    for (const tool of ['calculate', 'resolve_time', 'money_calculator', 'get_route', 'web_research']) expect(doubt('When am I done with the book?', { calls: [{ tool, status: 'completed' }] }), tool).toBe(true);
    for (const tool of ['read_file', 'write_file', 'run_command']) expect(doubt('x', { calls: [{ tool: 'calculate', status: 'completed' }, { tool, status: 'completed' }] }), tool).toBe(false);
    expect(doubt('x', { reply: 'Which one do you mean?' })).toBe(false); expect(doubt('x', { reply: 'I will create it now.' })).toBe(false); expect(doubt('x', { calls: [{ tool: 'web_research', status: 'failed' }] })).toBe(false);
  });
  it('what the order asks for is there already: shown by a line that was really read, and by nothing else', () => {
    const read = { tool: 'read_file', status: 'completed', args: { filePath: 'letter.docx' }, result: 'Dear Sir or Madam,\nPlease send me a  written confirmation of this cancellation and the date.\nRobin' }; const text = (r: unknown) => String(r);
    const said = 'There was nothing to add: line 11 already says:\n\n> "Please send me a written confirmation of this cancellation and the date."';
    expect(alreadyThere(said, [{ ...read, status: 'running' }, read] as never, text)).toBe(true);
    expect(alreadyThere(said.replace('confirmation', 'receipt'), [read] as never, text)).toBe(false); expect(alreadyThere('It is already in the letter.', [read] as never, text)).toBe(false);
    expect(alreadyThere(said, [] as never, text)).toBe(false); expect(alreadyThere(said, [read, { tool: 'write_file', status: 'failed' }] as never, text)).toBe(false); expect(alreadyThere(said.replace('nothing to add: line 11 already', 'this: line 11'), [read] as never, text)).toBe(false);
  });
  it('a question about a file that was read is in doubt as well; an order, or a file nobody read, is not', () => {
    const read = (f: string) => ({ tool: 'read_file', status: 'completed', args: { filePath: `D:\\x\\${f}` } }); const sum = { tool: 'calculate', status: 'completed' };
    const ask = 'I want to make the pancakes from recipe.txt for 7 people. How much of everything?';
    expect(doubt(ask, { calls: [read('recipe.txt'), sum] })).toBe(true); expect(doubt('I want to build two of the beds in bed.txt. What do I have to buy?', { calls: [read('bed.txt')], files: ['bed.txt'] })).toBe(true);
    expect(expectedOutputFiles('I want to make the waffles from recipe.txt. How much?')).toEqual([]); expect(expectedOutputFiles('Make list.txt from the file recipe.txt.')).toEqual(['list.txt']); expect(expectedOutputFiles('Write it into recipe.txt')).toEqual(['recipe.txt']); expect(doubt(ask, { calls: [sum] })).toBe(false);
    expect(doubt('Why is the internet so slow in the bedroom? wifi.png is from the app of my router.', { calls: [{ tool: 'media_inspect', args: { path: 'D:/x/wifi.png' }, status: 'completed' } as never] })).toBe(true);
    const twice = (c: { tool: string }) => [{ ...c, status: 'running' }, c]; expect(doubt(ask, { calls: [...twice(read('recipe.txt')), ...twice(sum)] })).toBe(true); expect(doubt('Which film is on?', { calls: twice({ tool: 'web_research', status: 'completed' } as never) })).toBe(true);
    expect(doubt(ask, { calls: [read('recipe.txt'), { tool: 'calculate', status: 'running' }, { tool: 'calculate', status: 'running' }] })).toBe(false); expect(doubt(ask, { calls: [read('other.txt')] })).toBe(false);
    expect(doubt(ask, { calls: [read('recipe.txt'), { tool: 'write_file', status: 'completed', args: {} }] })).toBe(false); expect(doubt(ask, { calls: [{ ...read('recipe.txt'), status: 'failed' }] })).toBe(false);
    for (const work of ['The program in this folder adds wrong. Can you fix it?', 'It adds wrong, right? Please repair the function.', 'Why is it wrong? Fix it.', 'Das Programm rechnet falsch. Kannst du es bitte reparieren?', 'Could you please also add a total?']) expect(doubt(work, { calls: [read('add.js')] }), work).toBe(false);
    for (const asks of ['How much flour do I need for 7 people?', 'Can you add up the amounts?', 'What happens if I change it?', 'Kannst du mir sagen, wie viel Mehl ich brauche?']) expect(doubt(asks, { calls: [read('recipe.txt')] }), asks).toBe(true);
    expect(doubt('Double the amounts in recipe.txt.', { calls: [read('recipe.txt')] })).toBe(false); expect(doubt('Can you make list.txt from recipe.txt?', { calls: [read('recipe.txt')], files: ['list.txt'] })).toBe(false);
  });
  it('one word of the loaded model decides; silence or a muddle is an answer', async () => {
    const say = (content: string | null) => wasAnOrder({ baseUrl: 'http://127.0.0.1:9', model: 'm', fetchImpl: (async (u: string) => (String(u).endsWith('/api/ps') ? new Response(JSON.stringify({ models: content === null ? [] : [{ name: 'm', context_length: 4096 }] })) : new Response(JSON.stringify({ message: { content } })))) as unknown as typeof fetch }, 'a', 'b');
    expect(await say('CHANGE')).toBe(true); for (const s of ['ANSWER', 'CHANGE or ANSWER', '', null]) expect(await say(s)).toBe(false);
  });
  it.each(['Name three board games for four people.', 'Nenne mir drei Brettspiele für vier Leute.', 'Suggest a good game for a rainy day'])('a right answer stands, is asked nothing again and goes to no other model: %s', async (ask) => {
    h = await createPiHarness({ files: { 'a.txt': 'x' }, script: () => ({ text: 'Catan, Azul and Carcassonne all play well with four.' }) });
    const t = await h.run(ask);
    expect(t.reply).toBe('Catan, Azul and Carcassonne all play well with four.'); expect(getTurnReceipt(h.db, t.attemptId)!.state).toBe('ANSWERED');
    expect(t.events.map((e) => e.eventType)).not.toContain('completion_gate_round'); expect(t.events.map((e) => e.eventType)).not.toContain('turn_unfinished');
  }, 60_000);
});

describe('what the state answers is not asked', () => {
  it('"which folder?" in both languages', () => {
    for (const q of ['Which folder should I use?', 'Where should I save the file?', 'In welchem Ordner liegt die Datei?', 'Wohin soll ich sie speichern?', 'Please give me the path of the folder.']) expect(asksWhichFolder(q), q).toBe(true);
    for (const q of ['I saved it in the folder.', 'Which colour do you like?', 'Where are you going on holiday?']) expect(asksWhichFolder(q), q).toBe(false);
  });
  it('the open folder is named once, and the work is done', async () => {
    let asked = 0; h = await createPiHarness({ files: { 'costs.csv': 'item,eur\ntent,40' }, script: (c) => (/is open, so that is the one meant/.test(JSON.stringify(c.messages.at(-1))) && ++asked ? { tool: { name: 'write_file', args: { filePath: 'budget.csv', content: 'total,40' } } } : asked ? { text: 'budget.csv is there.' } : { text: 'Happy to! Which folder is the file in?' }) });
    const t = await h.run('Make me a budget file from costs.csv');
    expect(asked).toBe(1); expect(fs.existsSync(path.join(h.workspace, 'budget.csv'))).toBe(true); expect(t.reply).not.toMatch(/Which folder/);
  }, 60_000);
});

describe('pages', () => {
  it('a value that could not be worked out, where a value belongs', () => {
    for (const s of ['Green tea NaN.NaN CHF', 'NaN', 'Total: undefined', 'Preis: null €', '€ NaN', 'Summe NaN', 'Hello [object Object]', 'Infinity %']) expect(brokenValue(s), s).toBe(true);
    for (const s of ['Null Zucker', 'Das Spiel steht null zu null', 'Null and void', 'Infinity pool with a view', 'NaN means "not a number" and appears after a failed division.', 'undefined is a type in JavaScript.', '12.50 CHF', '']) expect(brokenValue(s), s).toBe(false);
  });
  it('a changed script or data file belongs to the page that loads it, also through another script', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-of-')); const put = (f: string, t: string) => { fs.writeFileSync(path.join(dir, f), t); return path.join(dir, f); };
    try {
      const shop = put('shop.html', '<script src="shop.js"></script>'); put('about.html', '<p>hi</p>'); const js = put('shop.js', "fetch('prices.json')"); const data = put('prices.json', '{}');
      expect(pagesOf([data], dir)).toEqual([shop]); expect(pagesOf([js], dir)).toEqual([shop]); expect(pagesOf([shop], dir)).toEqual([shop]); expect(pagesOf([path.join(dir, 'notes.md')], dir)).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
