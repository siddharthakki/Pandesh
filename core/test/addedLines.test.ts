/** Lines added to a register that several jobs fill. */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { linesAnAdditionLoses, realLineBreaks, sameKeyLine, withAdded } from '../runtime/addedLines';
import { reconcileFileWrite } from '../runtime/replayGuard';

const TABLE = 'plant;water\nfern;daily\n';
describe('adding lines', () => {
  it('keeps what is there and puts the new text on a line of its own', () => {
    expect(withAdded('r.csv', TABLE, 'moss;never')).toBe('plant;water\nfern;daily\nmoss;never\n');
    expect(withAdded('r.csv', 'plant;water\r\nfern;daily', '\nmoss;never\n')).toBe('plant;water\r\nfern;daily\r\nmoss;never\r\n');
    expect(withAdded('log.txt', '', 'first')).toBe('first\n');
    expect(withAdded('log.txt', 'again\n', 'again')).toBe('again\nagain\n');
  });
  it('adds no line to a table twice', () => {
    expect(withAdded('r.csv', TABLE, 'fern;daily')).toBeNull();
    expect(withAdded('r.csv', TABLE, 'fern;daily\nmoss;never')).toBe(`${TABLE}moss;never\n`);
  });
  it('reads a written \\n in a table as a line break, in no other file', () => {
    expect(realLineBreaks('r.csv', 'a;b\\nc;d')).toBe('a;b\nc;d');
    expect(realLineBreaks('a.js', "x = 'a\\nb'")).toBe("x = 'a\\nb'");
  });
  it('knows one new line from a real rewrite', () => {
    expect(linesAnAdditionLoses('r.csv', TABLE, 'moss;never')).toBe(2);
    expect(linesAnAdditionLoses('r.csv', TABLE, 'plant;water\nmoss;never')).toBe(0);
    expect(linesAnAdditionLoses('r.csv', TABLE, 'a;b\nc;d\ne;f\ng;h')).toBe(0);
    expect(linesAnAdditionLoses('notes.md', 'one\ntwo', 'three')).toBe(0);
  });
  it('finds the line a table has for the same key, and takes no date for a key', () => {
    const two = `${TABLE}moss;never\n`;
    expect(sameKeyLine('r.csv', two, 'moss;daily')).toBe('moss;never');
    expect(sameKeyLine('r.csv', two, 'ivy;daily')).toBeNull();
    expect(sameKeyLine('r.csv', `${two}moss;daily\n`, 'moss;weekly')).toBeNull();
    expect(sameKeyLine('r.csv', 'day;what\n2027-01-02;rain\n', '2027-01-02;sun')).toBeNull();
  });
  it('after a restart knows whether the line was added', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'added-'));
    try {
      fs.writeFileSync(path.join(dir, 'r.csv'), TABLE);
      const write = (content: string) => reconcileFileWrite({ filePath: 'r.csv', content, append: true }, dir);
      expect(write('fern;daily')).toBe('in_place'); expect(write('moss;never')).toBe('differs');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
