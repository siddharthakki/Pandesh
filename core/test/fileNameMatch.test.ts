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
