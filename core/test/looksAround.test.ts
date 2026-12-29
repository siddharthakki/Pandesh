/** Before it says that it has nothing: the names in the open folder, the earlier chat, and files whose name fits (folderGlance.ts, talkedAbout.ts). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection'; import { openCoreDatabase } from '../db/openCore';
import { appendMessage, createConversation } from '../domain/conversations'; import { createRequest } from '../domain/requests';
import { selectChatTools } from '../runtime/chatToolSelection';
import { folderGlanceFact, namesThatFit, sameNameElsewhere, spokenOf } from '../runtime/folderGlance'; import { earlierChatFact } from '../runtime/talkedAbout';
import { createPiHarness, type PiHarness } from './support/piHarness';

let dir: string; let db: CoreDatabase; let h: PiHarness | null = null;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'looks-around-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(async () => { await h?.close(); h = null; db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
const put = (name: string, text = 'x') => { const f = path.join(dir, 'f', name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; }; const root = () => path.join(dir, 'f');

describe('the open folder at a glance', () => {
  it('names what is there, leaves out what nobody put there, and tells a large one by its folders', () => {
    put('bank/konto-2026.csv'); put('internet/offer-a.txt'); put('node_modules/a/index.js'); put('.git/HEAD'); put('desktop.ini');
    const fact = folderGlanceFact(root())!; expect(fact).toContain('): bank/konto-2026.csv; internet/offer-a.txt\n'); expect(fact).not.toMatch(/node_modules|HEAD|desktop\.ini|not all/);
    for (let i = 0; i < 60; i++) put(`photos/p${i}.jpg`); put('readme.txt'); const large = folderGlanceFact(root())!; expect(large).toContain('not all of them'); expect(large).toContain('readme.txt'); expect(large).toContain('photos/ (60 files)'); expect(large.length).toBeLessThan(900);
  });
  it('nothing for an empty folder or one that is gone; a name cannot bring in a line of its own', () => {
    fs.mkdirSync(root()); expect(folderGlanceFact(root())).toBeNull(); expect(folderGlanceFact(path.join(dir, 'gone'))).toBeNull(); expect(folderGlanceFact((put('a.txt'), root()))!.split('\n')).toHaveLength(2);
  });
  it('a file asked for in the wrong folder: where it is', () => {
    put('home/receipt.txt'); put('a/x.txt'); put('b/x.txt'); expect(sameNameElsewhere(root(), path.join(root(), 'receipt.txt'))).toContain('It is at home/receipt.txt'); expect(sameNameElsewhere(root(), 'x.txt')).toContain('a/x.txt; b/x.txt'); expect(sameNameElsewhere(root(), 'no.txt')).toBe(''); expect(sameNameElsewhere(null, 'x.txt')).toBe('');
  });
  it('a word of the question that is in a name', () => {
    put('party/guests.txt'); put('letters/draft-insurance.txt'); put('budget.csv');
    expect(spokenOf(root(), 'What about the party?')).toEqual(['party/guests.txt']); expect(spokenOf(root(), 'Do the thing with the insurance.')).toEqual(['letters/draft-insurance.txt']); expect(spokenOf(root(), 'Why is the sky blue?')).toEqual([]); expect(spokenOf(null, 'party')).toEqual([]);
    expect(folderGlanceFact(root(), 'What about the party?')).toContain('is in the name of: party/guests.txt'); expect(folderGlanceFact(root(), 'Hello')).not.toContain('in the name of');
  });
  it('files whose name holds one of the words searched for', () => {
    const a = put('internet/offer-a.txt'); put('notes/todo.txt'); expect(namesThatFit([root()], 'internet|DSL|offer')).toEqual([a]); expect(namesThatFit([root()], 'abc')).toEqual([]);
  });
});

describe('the earlier chat', () => {
  const chat = (...lines: Array<[string, string]>) => { const id = createConversation(db, { mode: 'saath_kar', actor: 'user' }).id; for (const [ask, answer] of lines) { appendMessage(db, id, { role: 'user', content: ask, actor: 'user' }); createRequest(db, { clientId: 'desktop', conversationId: id, currentMessage: ask, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c-${Math.random()}`, workspaceRoot: null } as never); appendMessage(db, id, { role: 'assistant', content: answer, actor: 'assistant' }); } return id; };
  const Q = 'Which internet offer was the cheaper one again, and by how much?';
  it('comes with question and answer when somebody refers back', () => {
    chat(['I have two offers for internet. Which one is cheaper over two years?', 'LokalFaser is cheaper: 1007.52 EUR against 1059.75 EUR.']); chat(['How long do lentils boil?', '20 minutes.']); const here = chat();
    const fact = earlierChatFact(db, Q, here)!; expect(fact).toContain('two offers for internet'); expect(fact).toContain('1007.52 EUR'); expect(fact).not.toContain('lentils');
    expect(earlierChatFact(db, 'Wie war das mit dem Internet und den Offers noch mal?', here)).toContain('LokalFaser');
  });
  it('the second word may stand in the answer', () => {
    chat(['How much electricity did we use, and which of the two tariffs is cheaper for us?', 'From the power meter: 2,420 kWh. Tariff B is cheaper by 7.72 EUR.']); const here = chat();
    expect(earlierChatFact(db, 'Which of the two power tariffs was better for us again, and by how much?', here)).toContain('7.72 EUR');
  });
  it('not for a question that does not refer back, not when nothing is close, and not when it was said in this very chat', () => {
    const id = chat(['I have two offers for internet. Which one is cheaper over two years?', 'LokalFaser.']); const here = chat();
    expect(earlierChatFact(db, 'Which internet provider is the best?', here)).toBeNull(); expect(earlierChatFact(db, 'What was the capital of Norway again?', here)).toBeNull(); expect(earlierChatFact(db, Q, id)).toBeNull();
  });
});

it('a question about one\'s own payments has the tools to read the open folder; a plain one stays small', () => {
  const all = ['read_file', 'list_directory', 'write_file', 'memory_recall', 'request_tools', 'calculate']; const tools = (requestText: string, folderOpen: boolean) => selectChatTools(all, { requestText, folderOpen } as never).offered;
  for (const q of ['Which things do I pay for again and again, and did any of them get more expensive?', 'Wofür zahle ich jeden Monat?']) { expect(tools(q, true).has('read_file'), q).toBe(true); }
  expect(selectChatTools(all, { requestText: 'What about the party?', folderOpen: true, inFolder: true } as never).offered.has('read_file')).toBe(true);
  expect(tools('Why is the sky blue but the sunset red?', true).has('read_file')).toBe(false);
});

it('in a whole turn the model gets the names, and a search for one word of several finds the text and the name', async () => {
  let sent = ''; let last = ''; let n = 0;
  h = await createPiHarness({ answer: 'approve', files: { 'internet/offer-a.txt': 'SpeedNet Home 250', 'bank/konto.csv': 'FilmBox;12.99' }, script: (call) => {
    if (!call.tools.length) return { text: 'GOOD' };
    const all = JSON.stringify(call.messages); n += 1; if (n === 1) sent = all; last = all;
    return n === 1 ? { tool: { name: 'search_content', args: { pattern: 'netflix|filmbox' } } } : n === 2 ? { tool: { name: 'search_content', args: { pattern: 'internet|tariff' } } } : { text: 'FilmBox, 12.99.' };
  } });
  const turn = await h.run('Which things do I pay for again and again in my files?');
  expect(turn.status).toBe('completed'); expect(sent).toContain('bank/konto.csv; internet/offer-a.txt'); expect(last).toContain('FilmBox;12.99'); expect(last).toMatch(/the name of this file fits.*offer-a\.txt|offer-a\.txt.*the name of this file fits/);
}, 60_000);
