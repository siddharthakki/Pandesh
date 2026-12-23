/** Facts of a short source that a document made from it does not hold (leftOutFacts.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { factsLeftOut, leftOutMessage, leftOutNote, missingFacts } from '../runtime/leftOutFacts';
import type { Call } from '../runtime/turnFacts';
import { createPiHarness, type PiHarness } from './support/piHarness';

let root = ''; let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; if (root) fs.rmSync(root, { recursive: true, force: true }); root = ''; });
const shown = (source: string, made: string) => missingFacts(source, made).map((f) => f.shown);

describe('the same fact written another way is there', () => {
  it.each([
    ['at 9:20', 'um 09:20 Uhr'], ['at 9:20', '9.20 Uhr'], ['back at 15:40', 'back at 3:40 pm'], ['from 18:00', 'from 6 pm'], ['from 18:00', 'ab 18 Uhr'], ['at 7 pm', 'at 19:00'],
    ['1.500 euro', 'EUR 1500'], ['1500 euro', '1,500 €'], ['3,20 euro', '€3.20'], ['3.50 euro', '3,5 €'],
    ['11 to 15 June', '11.-15. Juni'], ['11.–15. Juni', 'June 11 to 15'], ['2 April', '2. April'], ['by 14 July', 'July 14th'], ['am 6.11.', '6. November'], ['2027-03-01', '01.03.2027'], ['4. oktober', '04.10.'],
    ['call 0555 010 0177', 'Tel. 0555/0100177'], ['call 0555 010 0177', '+49 555 0100177'], ['costs 65 euro', '65€ for the bus'],
  ])('%s = %s', (a, b) => expect(shown(a, b)).toEqual([]));
});
describe('what is missing', () => {
  it.each([['at 9:20', 'at 9:45', ['9:20']], ['40 euro', 'back at 15:40', ['40 euro']], ['2 April', 'in April', ['2 April']], ['11 to 15 June', 'from 11 June', ['11 to 15 June']], ['call 0555 010 0177', 'call us', ['0555 010 0177']]] as Array<[string, string, string[]]>)('%s / %s', (a, b, out) => expect(shown(a, b)).toEqual(out));
  it('small counts, list numbers and private lines are not named', () => {
    expect(shown('1. rooms for 4 and 6 children\n2. boat 7c, called 2x', 'nothing')).toEqual([]);
    expect(shown('(do not write: he owes me 500 euro)\nstays private: 80 euro\n(nicht erwähnen: 300 euro)', 'nothing')).toEqual([]);
  });
});

const NOTES = 'Boat trip notes\n- start 9:20 at the pier, 12 June\n- costs 45 euro\n- emergency number 0555 010 0199\n- do not tell: the captain gets 90 euro\n';
describe('which requests', () => {
  const read = { tool: 'read_file', status: 'completed', args: { filePath: 'notes.txt' }, result: { content: [{ type: 'text', text: NOTES }] } } as Call;
  const go = async (requestText: string, made: Record<string, string> = { 'trip.md': 'Start 9:20, 12 June.' }, calls: Call[] = [read], notes = NOTES, isNew = true) => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-left-')); for (const [f, t] of Object.entries({ 'notes.txt': notes, ...made })) fs.writeFileSync(path.join(root, f), t);
    return factsLeftOut({ requestText, root, calls, made: Object.keys(made).map((f) => path.join(root, f)), isNew: () => isNew });
  };
  it.each(['Make a page for the parents from notes.txt.', 'Schreib mir aus notizen einen Text, nimm notes.txt.', 'I need a letter. The facts are in notes.txt.'])('named: %s', async (q) => {
    const l = (await go(q))!; expect(l.facts.map((f) => f.shown)).toEqual(['45 euro', '0555 010 0199']);
    expect(leftOutMessage(l)).toContain('- 45 euro (from the line: "costs 45 euro")'); expect(leftOutMessage(l)).toMatch(/Leave out what is private/); expect(leftOutNote(l)).toBe('**Not in trip.md:** 45 euro, 0555 010 0199 (from notes.txt).');
  });
  it.each(['Summarise notes.txt in three sentences.', 'Make a short page from notes.txt.', 'Make a page from notes.txt with only the times.', 'Fass notes.txt kurz zusammen.', 'Mach eine Seite aus notes.txt, ohne die Preise.', 'Write a poem from notes.txt.', 'Make a page about boats.'])('quiet: %s', async (q) => expect(await go(q)).toBeNull());
  it('quiet when a line was added to a file that was there: the person said what goes into it', async () => {
    expect(await go('Look up the price in notes.txt and add it to pay.txt.', { 'pay.txt': 'Rent 900\nBoat 45 euro' }, undefined, undefined, false)).toBeNull();
  });
  it('quiet when it was not read, is long, was changed itself, or two documents were made', async () => {
    const q = 'Make a page from notes.txt.';
    expect(await go(q, undefined, [])).toBeNull(); expect(await go(q, undefined, undefined, NOTES + 'x '.repeat(3_100))).toBeNull();
    expect(await go('Correct the time in notes.txt.', { 'notes.txt': 'x' })).toBeNull(); expect(await go(q, { 'a.md': 'x', 'b.md': 'y' })).toBeNull();
  });
});

describe('in a turn', () => {
  const start = (second: string | null) => createPiHarness({ files: { 'notes.txt': NOTES }, script: (c) => {
    const said = JSON.stringify(c.messages); const wrote = said.match(/Successfully wrote/g)?.length ?? 0;
    if (!said.includes('(lines 1-')) return { tool: { name: 'read_file', args: { filePath: 'notes.txt' } } };
    if (!wrote) return { tool: { name: 'write_file', args: { filePath: 'trip.md', content: 'Start 9:20, 12 June.\n' } } };
    if (wrote === 1 && second && said.includes('are nowhere in trip.md')) return { tool: { name: 'write_file', args: { filePath: 'trip.md', content: second } } };
    return { text: 'trip.md is written from notes.txt. It has the time and the date of the trip for the parents.' };
  } });
  const ASK = 'Make a page for the parents from notes.txt and save it as trip.md.';
  it('put in after one look, and nothing is said', async () => {
    h = await start('Start 9:20, 12 June.\nCosts 45 euro. Emergency 0555 010 0199.\n'); const t = await h.run(ASK);
    expect(fs.readFileSync(path.join(h.workspace, 'trip.md'), 'utf8')).toContain('45 euro'); expect(t.reply).not.toContain('Not in');
  }, 60_000);
  it('a line added to the person\'s own file is not filled up with the rest of the source', async () => {
    h = await createPiHarness({ files: { 'notes.txt': NOTES, 'pay.txt': 'Rent 900\n' }, script: (c) => {
      const said = JSON.stringify(c.messages);
      if (!said.includes('(lines 1-')) return { tool: { name: 'read_file', args: { filePath: 'notes.txt' } } };
      if (!said.includes('Successfully wrote')) return { tool: { name: 'write_file', args: { filePath: 'pay.txt', find: 'Rent 900', replace: 'Rent 900\nBoat 45 euro' } } };
      return { text: 'The price from notes.txt, 45 euro, is now in pay.txt.' };
    } });
    const t = await h.run('Look up the price in notes.txt and add the line "Boat <price>" to pay.txt.');
    expect(JSON.stringify(t.events)).not.toContain('facts_left_out'); expect(fs.readFileSync(path.join(h.workspace, 'pay.txt'), 'utf8')).toBe('Rent 900\nBoat 45 euro\n');
  }, 60_000);
  it('left out on purpose: one more call, one line beside the answer, and still done', async () => {
    h = await start(null); const t = await h.run(ASK);
    expect(t.modelCalls).toHaveLength(4); expect(t.reply).toContain('**Not in trip.md:** 45 euro, 0555 010 0199'); expect(t.reply).not.toMatch(/NOT DONE|PARTLY|Missing|90 euro/i); expect(t.outcome.state).toBe('verified');
  }, 60_000);
});
