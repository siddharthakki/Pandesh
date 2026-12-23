/** The rules behind listActs.pi.test.ts, and the two faults that need no run: scope by the person's own line, and the name of an empty reasoning channel. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ABOUT_CHECKING, withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { changedAnything, onlyAsksToGoOn, ordersAChange, realQuestionIn } from '../runtime/itemActs';
import { missingInputs } from '../runtime/missingInputs';
import { createEmptyChannelFilter, stripReasoningMarkers } from '../runtime/reasoningMarkers';
import { evaluateTurnOutcome, judgeTurn } from '../runtime/turnOutcome';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'list-acts-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('an input that is not there', () => {
  const none = (name: string) => ({ tool: 'find_files', status: 'completed', args: { pattern: name }, result: `No files match "${name}" in the folder.` });
  const ask = (requestText: string, reply: string, calls: Array<ReturnType<typeof none>> = [], listItem = true) => missingInputs({ requestText, reply, calls, resultText: (r) => String(r ?? ''), workspace: dir, listItem });
  const JOB = 'Take the names from nursery.pdf and save them in a file named plants.md.';

  it('is known by the empty search, or by what the agent says when the disk agrees', () => {
    expect(ask(JOB, '', [none('nursery.pdf')])).toEqual(['nursery.pdf']);
    expect(ask(JOB, 'I cannot find nursery.pdf in the folder.')).toEqual(['nursery.pdf']);
    fs.mkdirSync(path.join(dir, 'old')); fs.writeFileSync(path.join(dir, 'old', 'nursery.pdf'), 'x');
    expect(ask(JOB, 'I cannot find nursery.pdf in the folder.')).toEqual([]);
  });
  it('is never the output, nor the answer to a question about it', () => {
    expect(ask(JOB, 'plants.md was not found.', [none('plants.md')])).toEqual([]);
    expect(ask('Tell me whether nursery.pdf exists.', 'nursery.pdf was not found.', [none('nursery.pdf')])).toEqual([]);
    expect(ask(`${JOB} If something it needs is missing, say so.`, '', [none('nursery.pdf')])).toEqual(['nursery.pdf']);
    expect(ask('Is there a file nursery.pdf?', 'nursery.pdf was not found.', [none('nursery.pdf')], false)).toEqual([]);
  });
});

describe('asking or acting', () => {
  it.each(['Would you like me to proceed with these moves?', 'Shall I go ahead?', 'Here is my plan.\nDo you want me to start?', 'Soll ich jetzt fortfahren?', 'Let me know if I should proceed.'])('only waits for the yes: %s', (t) => { expect(onlyAsksToGoOn(t)).toBe(true); });
  it.each(['Which folder should I use?', 'Shall I proceed, or do you want another name?', 'Should I overwrite the file that is there?', 'Would you like me to search your other folders instead?', 'I moved the files.', 'Which year is meant? Shall I proceed?', 'Should I start with a download from the web?'])('does not: %s', (t) => { expect(onlyAsksToGoOn(t)).toBe(false); });
  it('finds the question for the person', () => { expect(realQuestionIn('Two lists are there. Which one is meant? Shall I proceed?')).toBe('Which one is meant?'); });

  it.each(['Sort the 9 files in the folder scans into two subfolders', 'Find out why the test fails. Repair the script so that it passes', 'Rename a.txt to b.txt', 'Benenne die Datei a.txt um', 'Read list.csv and update prices.csv'])('orders a change: %s', (t) => { expect(ordersAChange(t)).toBe(true); });
  it.each(['Read report.md and tell me what changed in the files', 'Sort the countries by population', 'Do not change the files; count them', 'Which files were moved?'])('orders none: %s', (t) => { expect(ordersAChange(t)).toBe(false); });

  it('counts a test run as looking, and a move as a change', () => {
    const rec = (toolName: string, args: object, status = 'succeeded') => [{ toolName, status, args: JSON.stringify(args) }];
    expect(changedAnything(rec('move_file', { from: 'a', to: 'b' }), dir)).toBe(true);
    expect(changedAnything(rec('move_file', { from: 'a', to: 'b' }, 'failed'), dir)).toBe(false);
    expect(changedAnything(rec('list_directory', { dirPath: '.' }), dir)).toBe(false);
    expect(changedAnything(rec('run_checks', { command: 'node test.mjs' }), dir)).toBe(false);
    expect(changedAnything(rec('run_checks', { command: 'python convert.py' }), dir)).toBe(true);
  });
});

describe('a document proves its own sentence', () => {
  const said = (s: string, outputsVerified = true) => withholdUnsupportedActionClaims(s, ['create_office_document'], { madeDocuments: ['costs.xlsx'], outputsVerified }).withheld.map((w) => w.kind);
  it('for that file only, and only that it was made', () => {
    expect(said('The file `costs.xlsx` has been created.')).toEqual([]);
    expect(said('The file `other.xlsx` has been created.')).toEqual(['file']);
    expect(said('The files costs.xlsx and other.xlsx have been created.')).toEqual(['file']);
    expect(said('The file `costs.xlsx` has been moved to the archive.')).toEqual(['file']);
    expect(said('The file `costs.xlsx` has been created and verified with the correct data.', false)).toEqual(['verified']);
  });
  it('and a claim about checking leaves the work as it is, while a claim about work does not', () => {
    const calls = [{ tool: 'create_office_document', status: 'completed' as const, args: { output: 'costs.xlsx' }, result: { content: [{ type: 'text', text: 'Saved' }] } }];
    const state = (kind: string) => judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, missingDeliverables: 0, withheldCount: 1, withheldChecking: ABOUT_CHECKING.has(kind) ? 1 : 0 }).state;
    expect(state('verified')).not.toBe('partial');
    expect(state('message')).toBe('partial');
  });
});

describe('the name of an empty reasoning channel', () => {
  const read = (chunks: string[], channel: boolean, acts = false) => { const f = createEmptyChannelFilter(channel ? 'gemma4:12b' : 'qwen4:35b'); return chunks.map((c) => f.push(c)).join('') + f.end(acts); };
  it('is dropped for the models that have such a channel', () => {
    expect(read(['thou', 'ght', '\n', 'I have started ', 'the list.'], true)).toBe('I have started the list.');
    expect(read(['thought\n'], true, true)).toBe('');
  });
  it('and reasoning that is closed goes as before', () => {
    expect(stripReasoningMarkers(read(['thought\nThey want', ' X.<channel|>Paris.'], true))).toBe('Paris.');
  });
  it('and a real word stays', () => {
    expect(read(['thought\nI have started.'], false)).toBe('thought\nI have started.');
    for (const t of ['thought\nidea\nnotion', 'thought', 'thought\n', 'thoughts\nAre free', 'Thought\nIs free', 'thought is free']) expect(read([t], true)).toBe(t);
  });
});
