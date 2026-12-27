import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { isMemorySaveIntent } from '../runtime/piAgentEngine';
import { requiresWholeFolder } from '../runtime/folderCompleteness';
import { asksWhatWasSaid, talkedAboutFact } from '../runtime/talkedAbout';
import { feetInchesFact } from '../shared/feetInches';
import { ungroundedValues } from '../runtime/outputChecks';
import { amountsWithoutSource, stepsOf } from '../runtime/amountsInAnswer';
import { parseNumber, proveClaims } from '../runtime/proofVision';
import { placeholdersIn } from '../runtime/placeholderContent';
import { inOneLanguage, slidIntoEnglish, strayScript } from '../runtime/oneLanguage';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-day-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const NOW = new Date('2026-11-18T18:00:00Z');
function said(message: string, at: string, conversationId?: string, clientId = 'desktop'): string {
  const id = conversationId ?? createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' }).id;
  const { request } = submitRequest(db, { clientId, currentMessage: message, requestedMode: 'saath_kar', conversationId: id, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
  db.run('UPDATE requests SET createdAt = ? WHERE id = ?', [at, request.id]); return id;
}

describe('faults of one ordinary day in the packaged app', () => {
  it('what was talked about comes from the chats: that day, without this chat and without background work', () => {
    const a = said('How long do lentils boil?', '2026-11-18T08:10:00Z'); said('and red ones?', '2026-11-18T08:12:00Z', a);
    said('Rename my photos', '2026-11-18T09:30:00Z'); said('Ideas for a gift', '2026-11-17T10:00:00Z'); said('nightly check', '2026-11-18T03:00:00Z', undefined, 'core:schedule');
    const here = said('What did we talk about earlier today?', '2026-11-18T18:00:00Z');
    const fact = talkedAboutFact(db, 'What did we talk about earlier today?', here, NOW, 'UTC')!;
    expect(fact).toMatch(/- 08:10: "How long do lentils boil\?", then "and red ones\?"\n- 09:30: "Rename my photos"$/);
    expect(fact).not.toMatch(/gift|nightly|earlier today\?"/);
    expect(talkedAboutFact(db, 'what did we discuss yesterday?', here, NOW, 'UTC')).toMatch(/yesterday[\s\S]*Ideas for a gift/);
    expect(talkedAboutFact(db, 'Worüber haben wir gestern gesprochen?', here, NOW, 'UTC')).toMatch(/Ideas for a gift/);
    expect(talkedAboutFact(db, 'What is the time?', here, NOW, 'UTC')).toBeNull();
  });
  it('asks for the chats only when it is about talking', () => {
    for (const q of ['What did I ask you this morning?', 'what have we talked about so far today']) expect(asksWhatWasSaid(q), q).toBe(true);
    for (const q of ['What did I do yesterday?', 'What do people talk about in France?', 'What did we decide about the car?']) expect(asksWhatWasSaid(q), q).toBe(false);
  });
  it('feet and inches are added up right', () => {
    expect(feetInchesFact('Convert 5 foot 11 into centimetres')).toContain('71 inches = 180.34 cm');
    expect(feetInchesFact(`I'm 6'2" tall`)).toContain('74 inches = 187.96 cm');
    expect(feetInchesFact('5 ft 4 in or 6 feet and 1 inch')).toMatch(/64 inches = 162\.56 cm; 6 ft 1 in = 73 inches = 185\.42 cm/);
    for (const q of ['a 6 foot 20 kg pole', 'It is 5 feet wide', 'the 3 feet, 40 people']) expect(feetInchesFact(q), q).toBeNull();
  });
  it('asking for the names of the files reads none of them; a question across them reads all', () => {
    for (const q of ['Which files are in this folder?', 'What is in this folder?', 'list all the files in my downloads folder', 'how many files are in the folder']) expect(requiresWholeFolder(q), q).toBe(false);
    for (const q of ['Which of the price lists in this folder is cheapest?', 'Which files in this folder mention the lease?', 'Summarize all files in this folder']) expect(requiresWholeFolder(q), q).toBe(true);
  });
  it('a film title is not something to remember', () => {
    expect(isMemorySaveIntent('Remember the Titans, is that a good film for kids?')).toBe(false);
    for (const q of ['Remember that my dentist is Dr Rao', 'remember my bike is green, ok?', 'Remember this: the code word is lentil']) expect(isMemorySaveIntent(q), q).toBe(true);
  });
});

describe('an answer stays in one language', () => {
  const ASK = 'Was koche ich heute mit Linsen und Reis?';
  const REPLY = ['Ein schnelles Gericht ist der Linsentopf mit Reis:', '', '- 200 g Linsen', '', '1. Die Linsen waschen und den Reis nach der Packung kochen.', '2. While the rice cooks, fry the onion in the oil for 5 minutes.', '3. Add the lentils to the pan and mix it with the rice.', '', 'Das ist in einer halben Stunde fertig, und es schmeckt auch kalt.'].join('\n');
  const deps = (lines: string[]) => ({ baseUrl: 'http://x', model: 'm', fetchImpl: (async (url: string) => new Response(JSON.stringify(String(url).endsWith('/api/ps') ? { models: [{ name: 'm', context_length: 8192 }] } : { message: { content: JSON.stringify({ lines }) } }))) as unknown as typeof fetch });
  it('finds the lines that slid, and none where English is wanted, quoted or the whole answer', () => {
    expect(slidIntoEnglish(ASK, REPLY)).toEqual([5, 6]);
    expect(slidIntoEnglish('Wie sagt man das auf Englisch?', REPLY)).toEqual([]);
    expect(slidIntoEnglish('What do I cook with lentils?', REPLY)).toEqual([]);
    expect(slidIntoEnglish(ASK, REPLY.replace('While the rice', '"While the rice').replace('Add the lentils to the pan and mix it with the rice', '> Add the lentils to the pan and mix it'))).toEqual([]);
  });
  it('a few letters of another script are put right, unless they were asked for', async () => {
    const reply = '- **Woche 1–3:**最长是 3 Minuten am Stück\n- Woche 4: 20 Minuten';
    expect(strayScript('Wann laufe ich 5 Minuten?', reply)).toEqual([0]);
    expect(strayScript('Was heißt das auf Chinesisch?', reply)).toEqual([]);
    expect((await inOneLanguage(deps(['- **Woche 1–3:** höchstens 3 Minuten am Stück']), 'Wann laufe ich 5 Minuten?', reply)).text).toBe('- **Woche 1–3:** höchstens 3 Minuten am Stück\n- Woche 4: 20 Minuten');
    expect((await inOneLanguage(deps(['- **Woche 1–3:**最 3 Minuten']), 'Wann laufe ich 5 Minuten?', reply)).text).toBe(reply);
  });
  it('days of a calendar in a written plan are no unverified decimals', () => {
    expect(ungroundedValues('Woche 1: 29.12.–02.01., Woche 2 ab 05.01.2027', 'nothing')).toEqual([]);
    expect(ungroundedValues('Der Preis ist 29.12 Euro', 'nothing')).toEqual(['29.12']);
  });
  it('puts them into German when every line keeps its figures; a line that does not stays', async () => {
    const good = ['2. Während der Reis kocht, die Zwiebel 5 Minuten im Öl braten.', '3. Die Linsen in die Pfanne geben und mit dem Reis mischen.'];
    const r = await inOneLanguage(deps(good), ASK, REPLY);
    expect(r.lines).toBe(2); expect(r.text.split('\n')[5]).toBe(good[0]);
    expect((await inOneLanguage(deps([good[0].replace('5', '8'), good[1]]), ASK, REPLY)).lines).toBe(1);
    expect((await inOneLanguage(deps([good[0]]), ASK, REPLY)).text).toBe(REPLY);
  });
});

describe('checks that called right things wrong', () => {
  it('a value on the way of a calculation was calculated', () => {
    expect(stepsOf('(420 + 11 * 52 + 60) * 1.19').map((n) => Math.round(n * 100) / 100)).toEqual([572, 992, 1052, 1251.88]);
    expect(stepsOf('rm -rf (1')).toEqual([]);
    const tools = 'material 420 EUR, 11 hours at 52 EUR, disposal 60 EUR plus 19 percent\n(420 + 11 * 52 + 60) * 1.19 = 1251.88 (no unit)\nPrice 1,290 EUR';
    expect(amountsWithoutSource('Net 1,052 €, tax 199.88 €, all in 1,251.88 €.', { tools, other: '' })).toEqual([]);
    expect(amountsWithoutSource('It costs 1,077.35 €.', { tools, other: '' })).toEqual(['1,077.35 €']);
  });
  it('a figure in a line with several numbers is found', () => {
    expect(parseNumber('Unit 14, 9 square metres')).toBe(14); expect(parseNumber('1 234,50 €')).toBe(1234.5); expect(parseNumber('EUR 1,240.00')).toBe(1240);
    fs.writeFileSync(path.join(dir, 'lease.txt'), 'LEASE\nUnit 14, 9 square metres. Monthly fee 74.50 EUR, due on the 3rd.\n');
    const prove = (value: number) => proveClaims(path.join(dir, 'data'), dir, 't', [{ text: 'fee', value, unit: 'EUR', op: 'value', sources: [{ kind: 'line', file: 'lease.txt', line: 2 }] }]).claims[0].status;
    expect(prove(74.5)).toBe('verified'); expect(prove(75)).toBe('mismatch');
  });
  it('a letter keeps the gaps that only the person can fill; a scaffold goes back', () => {
    const letter = `[Your name]\n[Your address]\n[City]\n\nDear Sir or Madam,\n${'I hereby end the agreement for the storage unit with four weeks notice to the end of the month. '.repeat(3)}\nYours sincerely,\n[Your name]`;
    expect(placeholdersIn(letter, 'write the cancellation letter')).toEqual([]);
    expect(placeholdersIn('Dear Sir,\n[insert reason here]\n[Your name]', 'write the cancellation letter')).toEqual(['[insert reason here]', '[Your name]']);
  });
});
