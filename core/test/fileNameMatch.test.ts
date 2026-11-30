import { describe, expect, it } from 'vitest';
import { fileNameMatches } from '../runtime/fileNameMatch';

describe('search_files name matching', () => {
  it('treats space, underscore, dot and hyphen as the same separator', () => {
    expect(fileNameMatches('bank_export_nov.csv', 'bank export')).toBe(true);
    expect(fileNameMatches('symptom-log.txt', 'symptom log')).toBe(true);
    expect(fileNameMatches('Invoice 77.PDF', 'invoice_77')).toBe(true);
  });
  it('keeps the plain substring match and ignores unrelated names', () => {
    expect(fileNameMatches('report_final.docx', 'report')).toBe(true);
    expect(fileNameMatches('bank_statement.csv', 'bank export')).toBe(false);
    expect(fileNameMatches('notes.txt', 'zzz')).toBe(false);
    expect(fileNameMatches('notes.txt', '')).toBe(false);
  });
});

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { didYouMean, suggestExistingPath } from '../runtime/fileNameMatch';

describe('a mistyped path suggests the one real path it means', () => {
  it('fixes a swapped, case-changed or slipped name and refuses ambiguous or far ones', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dym-'));
    try {
      fs.mkdirSync(path.join(d, 'inbox')); fs.writeFileSync(path.join(d, 'inbox', 'todo.txt'), 'x');
      fs.mkdirSync(path.join(d, 'folderA')); fs.mkdirSync(path.join(d, 'folderB'));
      expect(suggestExistingPath(path.join(d, 'inbxo', 'todo.txt'))).toBe(path.join(d, 'inbox', 'todo.txt'));
      expect(suggestExistingPath(path.join(d, 'inbox', 'todo.tx'))).toBe(path.join(d, 'inbox', 'todo.txt'));
      expect(suggestExistingPath(path.join(d, 'folderC'))).toBeNull();   // two equally near siblings
      expect(suggestExistingPath(path.join(d, 'archive'))).toBeNull();
      expect(suggestExistingPath(path.join(d, 'inbox', 'todo.txt'))).toBeNull(); // exists: nothing to suggest
      expect(didYouMean(path.join(d, 'inbxo'))).toContain('inbox');
      expect(didYouMean(path.join(d, 'archive'))).toBe('');
    } finally { fs.rmSync(d, { recursive: true, force: true }); }
  });
});
