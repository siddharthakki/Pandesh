/** A program for a data file that nobody looked at: Core shows how the file really begins. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unreadInputsNote, type UnreadInputHost } from '../runtime/unreadInputs';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inputs-'));
  fs.writeFileSync(path.join(dir, 'bank.csv'), `date;text;amount\n${'2026-01-03;SHOP 1;-54.20\n'.repeat(50)}`);
  fs.writeFileSync(path.join(dir, 'rules.json'), '{"food": {"words": ["SHOP"]}}');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name": "x"}');
  fs.writeFileSync(path.join(dir, 'blob.txt'), Buffer.from([65, 0, 66]));
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const host = (o: Partial<UnreadInputHost> = {}): UnreadInputHost => ({ requestText: 'A tool, started with: python spend.py bank.csv', workspace: dir, known: () => false, mayRead: () => true, hide: (s) => s, ...o });
const CODE = "import json, sys\nrules = json.load(open('rules.json'))\nrows = open(sys.argv[1])\n";
const note = (o: Partial<UnreadInputHost> = {}, code = CODE, name = 'spend.py', shown = new Set<string>()) => unreadInputsNote(path.join(dir, name), code, host(o), shown);

describe('the beginning of a file the program reads', () => {
  it('is shown for a file named in the request and for one named in the program', () => {
    const text = note();
    expect(text).toContain('bank.csv begins:\ndate;text;amount\n2026-01-03;SHOP 1;-54.20\n');
    expect(text).toContain('rules.json begins:\n{"food": {"words": ["SHOP"]}}');
    expect(text.length).toBeLessThan(900);
  });
  it('once per turn, not for a file that was read or may not be read', () => {
    const shown = new Set<string>();
    expect(note({}, CODE, 'spend.py', shown)).not.toBe('');
    expect(note({}, CODE, 'parser.py', shown)).toBe('');
    expect(note({ known: (p) => p.endsWith('bank.csv') })).not.toContain('bank.csv begins');
    expect(note({ mayRead: () => false })).toBe('');
  });
  it('not for a text, a project file, a file that is not there, or one that is no text', () => {
    expect(note({}, CODE, 'report.md')).toBe('');
    expect(note({ requestText: 'make it' }, "read('package.json'); read('out.csv'); read('blob.txt')", 'a.js')).toBe('');
  });
  it('what looks like a key is taken out', () => { expect(note({ hide: (s) => s.replace(/SHOP/g, '***') })).toContain('***'); });
});
