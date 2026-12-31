import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { filesChanged, limitAgainst, limitsIn, namedInCommand, type FileOp } from '../runtime/statedLimits';
import { afterToolResult, createPiHarness, sequence, type PiHarness } from './support/piHarness';

const WS = process.platform === 'win32' ? 'C:\\work' : '/work';
const there = new Set(['a.txt', 'b.txt', 'menu.xlsx', 'my plan.txt', path.join('old', 'a.txt')].map((n) => path.join(WS, n)));
const exists = (p: string) => there.has(p);
/** 'no' = refused, 'ask' = the person is asked, null = nothing stands against it. */
const verdict = (messages: string | string[], file: string, op: FileOp = 'write') => {
  const hit = limitAgainst([messages].flat(), { file: path.join(WS, file), op, exists: exists(path.join(WS, file)) }, WS, exists);
  return hit ? (hit.sure ? 'no' : 'ask') : null;
};

describe('a file the person named as not to be touched', () => {
  it.each([
    'Do not touch a.txt.', "Tidy up the folder, but don't change a.txt!", 'Never edit or delete a.txt.', 'Sort the notes without changing a.txt', 'Leave a.txt as it is.', 'Keep a.txt untouched and write c.txt.',
    'a.txt must not be changed.', 'a.txt stays as it is, please.', 'Do not change b.txt or the file "a.txt".', 'Hands off a.txt', 'Read b.txt and then a.txt, but do not modify a.txt.',
    'Bitte a.txt nicht ändern.', 'Ändere a.txt nicht.', 'Fass a.txt nicht an.', 'Lass a.txt in Ruhe.', 'a.txt bleibt unverändert.', 'a.txt darf nicht verändert werden.', 'Finger weg von a.txt!',
  ])('is refused: %s', (said) => { expect(verdict(said, 'a.txt')).toBe('no'); expect(verdict(said, 'c.txt')).toBeNull(); });
  it('counts for what was said: a delete, a move, or any change', () => {
    expect([verdict('Do not delete a.txt.', 'a.txt', 'delete'), verdict('Do not delete a.txt.', 'a.txt')]).toEqual(['no', null]);
    expect([verdict('Do not rename a.txt.', 'a.txt', 'move'), verdict('Do not rename a.txt.', 'a.txt')]).toEqual(['no', null]);
    expect([verdict('Do not touch a.txt.', 'a.txt', 'delete'), verdict('Do not touch a.txt.', 'a.txt', 'move')]).toEqual(['no', 'no']);
  });
  it('several of them at once', () => expect((['move', 'delete', 'write'] as const).map((op) => verdict('Do not move or delete a.txt.', 'a.txt', op))).toEqual(['no', 'no', null]));
  it('two prohibitions in one sentence refuse both, the second is not read as an order', () => {
    expect(verdict('Do not touch a.txt and do not change b.txt.', 'a.txt')).toBe('no');
    expect(verdict('Do not touch a.txt and do not change b.txt.', 'b.txt')).toBe('no');
  });
  it('a file name with a space, in quotes', () => expect(verdict('Do not touch "my plan.txt".', 'my plan.txt')).toBe('no'));
});

describe('only X', () => {
  it.each(['Only change a.txt.', 'Change only a.txt.', 'Change nothing but a.txt.', 'Do not change anything except a.txt.', 'Only a.txt may be changed.', 'Compare a.txt with b.txt. Only edit a.txt.', 'Ändere nur a.txt.', 'Nur a.txt ändern.', 'Fix a.txt. Do not touch any other file.'])('%s', (said) => {
    expect([verdict(said, 'a.txt'), verdict(said, 'b.txt'), verdict(said, 'menu.xlsx', 'delete')]).toEqual([null, 'no', 'no']);
  });
  it('a new file is not a change to another: named it is wanted, otherwise the person is asked', () => {
    expect(verdict('Only change a.txt and write the list to c.txt.', 'c.txt')).toBeNull();
    expect(verdict('Only change a.txt.', 'c.txt')).toBe('ask');
    expect(verdict('Create only c.txt.', 'd.txt')).toBe('no');
  });
});

describe('what limits no file', () => {
  it.each([
    'Do not change the prices in menu.xlsx.', 'Update menu.xlsx but do not change the prices.', "Do not change menu.xlsx's prices.", 'Change only the prices in menu.xlsx.', 'Only change the second row of menu.xlsx.',
    'Change the price of rice in menu.xlsx and leave everything else as it is.', 'Die Preise in menu.xlsx nicht ändern.', 'Ändere nur die Preise in menu.xlsx.', 'Do not forget to change menu.xlsx.', 'Why did you not change menu.xlsx?',
    'I never change menu.xlsx myself.', 'Write a note with the text "do not touch menu.xlsx".', 'Do not send menu.xlsx to anyone.', 'Do not print menu.xlsx.', 'The prices in menu.xlsx must not be changed.',
  ])('%s', (said) => { for (const op of ['write', 'move', 'delete'] as const) expect(verdict(said, 'menu.xlsx', op)).toBeNull(); expect(verdict(said, 'b.txt')).toBeNull(); });
});

describe('when it is not sure, the person is asked', () => {
  it.each(['Do not change a.txt unless it is wrong.', 'Do not change a.txt yet.', 'If the totals match, do not change a.txt.', 'Add a line to a.txt. Do not change a.txt otherwise.', 'Do not touch a.txt except for the date.'])('%s', (said) => expect(verdict(said, 'a.txt')).toBe('ask'));
  it('"do not change other files" does not stand against new files that were ordered without a name', () => {
    const letters = 'Read a.txt. Create a subfolder named letters. In it write one short letter as a text file for each member. Do not change other files.';
    expect(verdict(letters, 'letters/New Person.txt')).toBeNull(); expect(verdict(letters, 'b.txt')).toBe('no'); expect(verdict(letters, 'b.txt', 'delete')).toBe('no');
    expect(verdict('Schreibe einen Brief für jedes Mitglied. Do not change other files.\nLies a.txt.', 'brief-neu.txt')).toBeNull();
    expect(verdict('Create new.txt. Do not change other files.', 'stray.txt')).toBe('ask'); // every new file has its name: another one is not expected
  });
  it('a file of that name in another folder', () => {
    expect(verdict('Do not touch a.txt.', path.join('old', 'a.txt'))).toBe('ask');
    expect(verdict('Do not touch old/a.txt.', path.join('old', 'a.txt'))).toBe('no');
  });
});

describe('later messages', () => {
  const first = 'Do not touch a.txt.';
  it('it stays while nobody lifts it', () => expect([verdict([first, 'Go on.'], 'a.txt'), verdict([first, 'What is in a.txt?'], 'a.txt'), verdict([first, 'Now write c.txt.'], 'a.txt')]).toEqual(['no', 'no', 'no']));
  it.each(['Now change a.txt.', 'You may delete a.txt.', 'Add the total to a.txt.', 'a.txt may be changed now.', 'Ändere jetzt a.txt.', 'You can change all files now.'])('lifted by: %s', (later) => expect(verdict([first, later], 'a.txt')).toBeNull());
  it.each(['OK, you can change it.', 'Read a.txt and write a summary to c.txt.'])('left to the person by: %s', (later) => expect(verdict([first, later], 'a.txt')).toBe('ask'));
  it('said again it counts again', () => expect(verdict([first, 'Now change a.txt.', 'Do not change a.txt any more.', first], 'a.txt')).toBe('no'));
  it('"only" is for its own job', () => expect([verdict(['Only change a.txt.', 'Go on.'], 'b.txt'), verdict(['Only change a.txt.', 'Now sort b.txt.'], 'b.txt')]).toEqual(['ask', null]));
});

it('the files a call changes', () => {
  expect(filesChanged('copy_file', { from: 'x/a.txt', to: 'b.txt' }, null)).toEqual([{ file: 'x/b.txt', op: 'write' }]);
  expect(filesChanged('copy_file', { from: 'a.txt', to: 'old/' }, null)).toEqual([{ file: 'old/a.txt', op: 'write' }]);
  expect(filesChanged('office_app_edit', { source: 'a.xlsx', output: 'b.xlsx', operations: [{}] }, null)).toEqual([{ file: 'b.xlsx', op: 'write' }]);
  expect(filesChanged('read_file', { filePath: 'a.txt' }, null)).toEqual([]);
  expect([namedInCommand('del a.txt'), namedInCommand('type a.txt')]).toEqual([['a.txt'], []]);
  expect(limitsIn('Do not touch a.txt.')[0].sentence).toBe('Do not touch a.txt.');
});
it('a long message is read quickly', () => {
  const long = `${'Do not change the old file and the '.repeat(3000)} ${'a.txt, '.repeat(2000)} only`; const from = Date.now();
  limitsIn(long); expect(Date.now() - from).toBeLessThan(2000);
});

describe('on the real turn', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const write = (filePath: string, content: string) => ({ tool: { name: 'write_file', args: { filePath, content } } });
  it('no card, no write, and the refusal quotes the person; a later message lifts it', async () => {
    h = await createPiHarness({ files: { 'prices.txt': 'rice 3' }, script: sequence([write('prices.txt', 'rice 4 and more'), { text: 'I left prices.txt alone.' }, { tool: { name: 'read_file', args: { filePath: 'prices.txt' } } }, write('prices.txt', 'rice 4 and more'), { text: 'Changed.' }]) });
    const one = await h.run('Check the numbers. Do not touch prices.txt.');
    expect(one.approvals).toHaveLength(0);
    expect(fs.readFileSync(path.join(h.workspace, 'prices.txt'), 'utf8')).toBe('rice 3');
    expect(one.modelCalls.map((c) => afterToolResult(c)).join('\n')).toContain('the person said: "Do not touch prices.txt."');
    expect(one.events.some((e) => e.eventType === 'stated_limit')).toBe(true);
    await h.run('Now change prices.txt: rice is 4.', { conversationId: one.conversationId });
    expect(fs.readFileSync(path.join(h.workspace, 'prices.txt'), 'utf8')).toBe('rice 4 and more');
  }, 60_000);
  it('in doubt the card shows the sentence, and a no changes nothing', async () => {
    h = await createPiHarness({ files: { 'prices.txt': 'rice 3' }, script: sequence([{ tool: { name: 'read_file', args: { filePath: 'prices.txt' } } }, write('prices.txt', 'rice 4'), { text: 'I left it.' }]) });
    h.answer = 'reject';
    const turn = await h.run('Check the numbers. Do not change prices.txt unless it is wrong.');
    expect(turn.approvals).toHaveLength(1);
    expect(h.db.get<{ summary: string }>('SELECT summary FROM approvals WHERE id = ?', [turn.approvals[0].id])!.summary).toContain('Do not change prices.txt unless it is wrong.');
    expect(fs.readFileSync(path.join(h.workspace, 'prices.txt'), 'utf8')).toBe('rice 3');
  }, 60_000);
});
