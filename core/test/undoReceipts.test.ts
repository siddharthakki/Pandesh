import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { recordReceipt, undoReceipt } from '../runtime/undoReceipts';
import { undoesTheWholeStep, undoForModel, undoWholeTurn } from '../runtime/fileCommit';

let root: string;
let data: string;
const CONV = 'conv-1';
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-rcpt-'));
  data = path.join(root, 'data');
  fs.mkdirSync(path.join(root, 'work'), { recursive: true });
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const w = (...p: string[]) => path.join(root, 'work', ...p);
const rec = (kind: 'created' | 'copied' | 'moved', to: string, from?: string) => recordReceipt(data, { attemptId: 'a1', conversationId: CONV, kind, to, from })!;

describe('"undo that" after a turn that moved several files', () => {
  const later = (requestText: string) => ({ dataDir: data, attemptId: 'a2', conversationId: CONV, requestText });
  const three = () => { fs.mkdirSync(w('bills')); for (const n of ['1.txt', '2.txt', '3.txt']) { fs.writeFileSync(w('bills', n), n); rec('moved', w('bills', n), w(n)); } };
  it('puts all of them back, and says it', () => {
    three(); const r = undoWholeTurn(later('undo that'));
    expect(r.ok).toBe(true); expect(r.message).toMatch(/^3 of 3 changes/); for (const n of ['1.txt', '2.txt', '3.txt']) { expect(fs.existsSync(w(n)), n).toBe(true); expect(fs.existsSync(w('bills', n)), n).toBe(false); }
  });
  it('a file that was changed since stays, and is named', () => {
    three(); fs.writeFileSync(w('bills', '2.txt'), 'changed by the person'); const r = undoWholeTurn(later('undo that'));
    expect(r.message).toMatch(/^2 of 3 changes/); expect(r.message).toMatch(/NOT UNDONE .*2\.txt/); expect(fs.readFileSync(w('bills', '2.txt'), 'utf8')).toBe('changed by the person'); expect(fs.existsSync(w('1.txt'))).toBe(true);
  });
  it('one that names a file undoes one', () => {
    for (const all of ['undo that', 'Undo it please', 'no, undo everything', 'Mach das rückgängig', 'put them back']) expect(undoesTheWholeStep(all), all).toBe(true);
    for (const one of ['undo the move of 2.txt', 'undo the last two', 'how do I undo in Word?', 'undo that but keep the first']) expect(undoesTheWholeStep(one), one).toBe(false);
    three(); expect(undoForModel(later('undo the last one')).ok).toBe(true); expect(fs.readdirSync(w('bills'))).toHaveLength(2);
    expect(undoWholeTurn({ ...later('undo that'), conversationId: 'another chat' }).ok).toBe(false);
  });
});
describe('undo receipts', () => {
  it('create -> undo removes the new file', () => {
    fs.writeFileSync(w('notes.md'), 'hello');
    const r = rec('created', w('notes.md'));
    expect(r.id).toMatch(/^rcpt_/);
    expect(r.sha256).toHaveLength(64);
    const u = undoReceipt(data, CONV);
    expect(u.ok).toBe(true);
    expect(fs.existsSync(w('notes.md'))).toBe(false);
  });

  it('copy -> undo removes only the copy', () => {
    fs.writeFileSync(w('a.txt'), 'abc');
    fs.writeFileSync(w('b.txt'), 'abc');
    const r = rec('copied', w('b.txt'), w('a.txt'));
    expect(undoReceipt(data, CONV, r.id).ok).toBe(true);
    expect(fs.existsSync(w('b.txt'))).toBe(false);
    expect(fs.readFileSync(w('a.txt'), 'utf8')).toBe('abc');
  });

  it('move -> undo moves it back', () => {
    fs.writeFileSync(w('old.txt'), 'x');
    fs.renameSync(w('old.txt'), w('new.txt'));
    const r = rec('moved', w('new.txt'), w('old.txt'));
    expect(undoReceipt(data, CONV, r.id).ok).toBe(true);
    expect(fs.readFileSync(w('old.txt'), 'utf8')).toBe('x');
    expect(fs.existsSync(w('new.txt'))).toBe(false);
  });

  it('refuses when the file was modified after creation', () => {
    fs.writeFileSync(w('n.md'), 'one');
    const r = rec('created', w('n.md'));
    fs.writeFileSync(w('n.md'), 'one plus edit');
    const u = undoReceipt(data, CONV, r.id);
    expect(u.ok).toBe(false);
    expect(u.message).toMatch(/changed since/);
    expect(fs.readFileSync(w('n.md'), 'utf8')).toBe('one plus edit');
  });

  it('a second undo is a no-op', () => {
    fs.writeFileSync(w('n.md'), 'one');
    const r = rec('created', w('n.md'));
    expect(undoReceipt(data, CONV, r.id).ok).toBe(true);
    fs.writeFileSync(w('n.md'), 'a different file now');
    const again = undoReceipt(data, CONV, r.id);
    expect(again.ok).toBe(true);
    expect(again.message).toMatch(/Already undone/);
    expect(fs.readFileSync(w('n.md'), 'utf8')).toBe('a different file now');
  });

  it('move-back refuses when the source path is taken, and never overwrites', () => {
    fs.writeFileSync(w('old.txt'), 'x');
    fs.renameSync(w('old.txt'), w('new.txt'));
    const r = rec('moved', w('new.txt'), w('old.txt'));
    fs.writeFileSync(w('old.txt'), 'someone else');
    const u = undoReceipt(data, CONV, r.id);
    expect(u.ok).toBe(false);
    expect(fs.readFileSync(w('old.txt'), 'utf8')).toBe('someone else');
    expect(fs.readFileSync(w('new.txt'), 'utf8')).toBe('x');
  });

  it('default undoes the latest receipt of this conversation only', () => {
    fs.writeFileSync(w('1.txt'), '1');
    fs.writeFileSync(w('2.txt'), '2');
    rec('created', w('1.txt'));
    recordReceipt(data, { attemptId: 'a2', conversationId: 'other', kind: 'created', to: w('2.txt') });
    expect(undoReceipt(data, CONV).ok).toBe(true);
    expect(fs.existsSync(w('1.txt'))).toBe(false);
    expect(fs.existsSync(w('2.txt'))).toBe(true);
    expect(undoReceipt(data, CONV).ok).toBe(false);
  });
});
