import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { happenedOnDisk, onlyLeads, startJournal, takenOver, type JournalStep, type StepState } from '../runtime/stepJournal';

const A: JournalStep = { action: 'type', text: 'one' }; const B: JournalStep = { action: 'click', name: 'Save' }; const C: JournalStep = { action: 'hotkey', keys: ['ctrl', 's'] };
const past = (steps: JournalStep[], state: StepState[], closed = false) => ({ ...startJournal(steps), state, closed });
const keys = (...s: JournalStep[]) => startJournal(s).keys;

describe('a call that comes again', () => {
  it('takes over the finished steps at its start, also when what follows is new', () => {
    expect(takenOver(past([A, B, C], ['done', 'failed', 'open']), keys(A, B, C))).toBe(1);
    expect(takenOver(past([A, B, C], ['done', 'unknown', 'failed']), keys(A, B, C))).toBe(2);
    expect(takenOver(past([A, B], ['done', 'failed']), keys(A, C))).toBe(1);
  });
  it('takes over nothing from another call, from a call that came to its end, or when the first step failed', () => {
    expect(takenOver(past([A, B], ['done', 'failed']), keys(C, A))).toBe(0);
    expect(takenOver(past([A, B], ['done', 'done'], true), keys(A, B))).toBe(0);
    expect(takenOver(past([A, B], ['failed', 'open']), keys(A, B))).toBe(0);
    expect(takenOver(undefined, keys(A))).toBe(0);
  });
  it('steps that only lead somewhere are done again', () => {
    for (const s of [{ action: 'open_folder', text: 'C:\\a' }, { action: 'click', name: 'New', role: 'menuitem' }, { action: 'click', name: 'File' }, { action: 'hotkey', keys: ['ctrl', 'f'] }]) expect(onlyLeads(s), JSON.stringify(s)).toBe(true);
    for (const s of [A, B, C, { action: 'move_to', name: 'a', text: 'C:\\b' }, { action: 'new_folder', text: 'x' }]) expect(onlyLeads(s), JSON.stringify(s)).toBe(false);
  });
  it('the disk says whether a file step happened', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-journal-')); const to = path.join(dir, 'to');
    try {
      fs.mkdirSync(to); fs.writeFileSync(path.join(dir, 'a.txt'), 'x'); const now = Date.now();
      expect(happenedOnDisk({ action: 'move_to', name: 'a.txt', text: to }, dir, now)).toBe(false);
      fs.renameSync(path.join(dir, 'a.txt'), path.join(to, 'a.txt'));
      expect(happenedOnDisk({ action: 'move_to', name: 'a.txt', text: to }, dir, now)).toBe(true);
      expect(happenedOnDisk({ action: 'new_folder', text: 'to' }, dir, now)).toBe(true);
      expect(happenedOnDisk({ action: 'save_as', text: path.join(dir, 'b.txt') }, dir, now)).toBe(false);
      expect(happenedOnDisk(B, dir, now)).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
