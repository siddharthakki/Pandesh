/** What a command did to the files that were there before it. Real files, real undo records. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { afterCommand, effectInWords, keepFiles } from '../runtime/commandFiles';
import { undoOffers, undoTurnFile } from '../runtime/fileCommit';
import { undoReceipt } from '../runtime/undoReceipts';

let dir: string; let data: string;
const RULES = '{"food": ["FRESHMART"]}';
const at = (f: string) => path.join(dir, f);
const put = (f: string, text: string) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), text); };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'command-files-')); data = fs.mkdtempSync(path.join(os.tmpdir(), 'command-undo-'));
  put('rules.json', RULES); put('bank.csv', 'date;text\n'); put('app.py', 'x = 1\n'); put('package-lock.json', '{}'); put('tests/fixtures/a.json', '1');
});
afterEach(() => { for (const d of [dir, data]) fs.rmSync(d, { recursive: true, force: true }); });
const run = (command: string, doIt: () => void, own: (p: string) => boolean = () => false) => { const kept = keepFiles(dir); doIt(); return afterCommand(kept, command, own, { dataDir: data, attemptId: 'a1', conversationId: 'c1' }); };

describe('the files a command touched', () => {
  it('a run of tests that overwrote and removed the person\'s data: put back, and said', () => {
    const e = run('python -m unittest test_spend.py', () => { put('rules.json', '{"food": ["pizza"]}'); fs.rmSync(at('bank.csv')); });
    expect(e.putBack.sort()).toEqual(['bank.csv', 'rules.json']);
    expect([fs.readFileSync(at('rules.json'), 'utf8'), fs.readFileSync(at('bank.csv'), 'utf8')]).toEqual([RULES, 'date;text\n']);
    expect(effectInWords(e)).toMatch(/PUT BACK by Pandesh: this run of tests had overwritten or removed .*rules\.json/);
  });
  it.each(['npm test', 'node --test', 'node --test test/', 'npx vitest run', 'pytest -q', 'python tests.py', 'python test_spend.py', 'node shop.test.mjs'])('%s is a run of tests', (command) => {
    expect(run(command, () => put('rules.json', 'x')).putBack).toEqual(['rules.json']);
  });
  it.each(["powershell -Command \"Set-Content -Path 'rules.json' -Value @('Run with: npx vitest run')\"", 'echo npm test > rules.json'])('%s writes the file it names, whatever the text says', (command) => {
    const e = run(command, () => put('rules.json', 'x')); expect(e.putBack).toEqual([]); expect(e.changed.map((c) => c.file)).toEqual(['rules.json']);
  });
  it('a run of tests that writes its report somewhere is still held to the person\'s files', () => {
    expect(run('npx vitest run > out.txt', () => put('rules.json', 'x')).putBack).toEqual(['rules.json']);
  });
  it('another command may change a file; it is said, and can be undone', () => {
    const e = run('python convert.py rules.json', () => { put('rules.json', '{}'); fs.rmSync(at('bank.csv')); });
    expect(e).toMatchObject({ putBack: [], removed: [{ file: 'bank.csv', undoId: expect.stringMatching(/^rcpt_/) }], changed: [{ file: 'rules.json', undoId: expect.stringMatching(/^rcpt_/) }] });
    expect(effectInWords(e)).toContain(`rules.json (undo: ${e.changed[0].undoId})`);
    expect(undoReceipt(data, 'c1', e.changed[0].undoId).ok).toBe(true);
    expect(fs.readFileSync(at('rules.json'), 'utf8')).toBe(RULES);
    // The removed file comes back as well, once, and never over a new one.
    const gone = e.removed[0].undoId!; expect(undoOffers('a1', data).map((o) => path.basename(o.path))).toEqual(['bank.csv']);
    put('bank.csv', 'new'); expect(undoReceipt(data, 'c1', gone)).toMatchObject({ ok: false }); expect(fs.readFileSync(at('bank.csv'), 'utf8')).toBe('new');
    fs.rmSync(at('bank.csv')); expect(undoReceipt(data, 'c1', gone).ok).toBe(true); expect(fs.readFileSync(at('bank.csv'), 'utf8')).toBe('date;text\n');
    expect(undoReceipt(data, 'c1', gone).message).toMatch(/Already undone/); expect(undoOffers('a1', data)).toEqual([]);
  });
  it('a file in a folder that is gone too comes back, and one that was changed and then removed goes back to its first version', () => {
    put('notes/may.txt', 'one'); const first = run('python a.py', () => put('notes/may.txt', 'second'));
    const e = run('rmdir /s /q notes', () => fs.rmSync(at('notes'), { recursive: true })); expect(first.changed).toHaveLength(1);
    expect(undoTurnFile('a1', e.removed[0].undoId!, data)).toMatchObject({ ok: true, how: 'put_back' }); expect(fs.readFileSync(at('notes/may.txt'), 'utf8')).toBe('one');
  });
  it('leaves alone what tests may write: code, locks, fixtures, snapshots asked for, and what the turn made itself', () => {
    const e = run('npm test', () => { put('package-lock.json', '{"a":1}'); put('new.json', '1'); });
    expect(effectInWords(e)).toBe('');
    expect(run('npm test', () => put('tests/fixtures/a.json', '2')).putBack).toEqual([]);
    expect(run('npx vitest run -u', () => put('rules.json', '9')).putBack).toEqual([]);
    expect(effectInWords(run('npm test', () => put('bank.csv', 'mine'), (p) => p.endsWith('bank.csv')))).toBe('');
  });
  it('a run of tests that writes a file whose name ends with the person\'s is not taken for a write of it', () => {
    const e = run('npx vitest run > myrules.json', () => { put('rules.json', 'x'); put('myrules.json', 'y'); });
    expect(e.putBack).toEqual(['rules.json']);
  });
  it('the same bytes written again are no change', () => {
    expect(effectInWords(run('node app.js', () => { fs.writeFileSync(at('rules.json'), RULES); fs.utimesSync(at('rules.json'), 1, 1); }))).toBe('');
  });
});
