import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getProof, listProofs, parseNumber, proveClaims, recheckProof, validateClaims } from '../runtime/proofVision';

// Proof Vision (Phase 2, directive Room #405 feature 9): figures proved against source lines and CSV cells by Core itself;
// a changed input makes only the dependent claims stale; no fake "verified".

let root: string; let data: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'proofs-'));
  data = path.join(root, 'data');
  fs.writeFileSync(path.join(root, 'expenses.csv'), 'item,category,amount\nTrain Munich,travel,"89,90"\nHotel Munich,travel,420.00\nLunch,food,23.50\nFlight Rome,travel,"1.240,00"\n');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'Trip notes\nBudget: 2,000 EUR\nNights: 3\n');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Proof Vision', () => {
  it('parses European and English number formats', () => {
    expect([parseNumber('89,90'), parseNumber('1.240,00'), parseNumber('2,000 EUR'), parseNumber('EUR 1,240.50'), parseNumber('(12)'), parseNumber('n/a')]).toEqual([89.9, 1240, 2000, 1240.5, -12, null]);
  });

  it('verifies figures from cells and lines, catches a wrong figure, and makes only dependent claims stale after a change', () => {
    const v = validateClaims([
      { text: 'Travel costs 1,749.90 EUR in total', value: 1749.9, unit: 'EUR', op: 'sum', sources: [{ kind: 'cell', file: 'expenses.csv', row: 1, column: 'amount' }, { kind: 'cell', file: 'expenses.csv', row: 2, column: 'amount' }, { kind: 'cell', file: 'expenses.csv', row: 4, column: 'amount' }] },
      { text: 'The budget is 2,000 EUR', value: 2000, unit: 'EUR', sources: [{ kind: 'line', file: 'notes.txt', line: 2 }] },
      { text: 'Hotel per night is 150 EUR', value: 150, unit: 'EUR', op: 'div', sources: [{ kind: 'cell', file: 'expenses.csv', row: 2, column: 'amount' }, { kind: 'line', file: 'notes.txt', line: 3 }] },
      { text: 'Left over: 250.10 EUR', value: 250.1, op: 'sub', sources: [{ kind: 'line', file: 'notes.txt', line: 2 }, { kind: 'cell', file: 'expenses.csv', row: 1, column: 'amount' }] },
      { text: 'Outside', value: 1, sources: [{ kind: 'line', file: '../secret.txt', line: 1 }] },
    ]);
    if (!v.ok) throw new Error(v.errors.join('; '));
    const p = proveClaims(data, root, 'Trip budget', v.claims);
    expect(p.claims.map((c) => c.status)).toEqual(['verified', 'verified', 'mismatch', 'mismatch', 'unreadable']);
    expect(p.claims[2]!.detail).toBe('the sources give 140, not 150');
    expect(p.claims[0]!.sources.map((s) => s.display)).toEqual(['expenses.csv, row 1, column amount', 'expenses.csv, row 2, column amount', 'expenses.csv, row 4, column amount']);
    expect(p.claims[4]!.detail).toMatch(/outside the selected folder/);
    expect(listProofs(data)[0]!.counts).toEqual({ verified: 2, mismatch: 2, unreadable: 1, stale: 0 });
    // Change only the CSV: the budget claim (notes.txt only) stays verified, the CSV claims go stale.
    fs.writeFileSync(path.join(root, 'expenses.csv'), fs.readFileSync(path.join(root, 'expenses.csv'), 'utf8').replace('420.00', '460.00'));
    const r = recheckProof(data, p.id)!;
    expect(r.claims.map((c) => c.status)).toEqual(['stale', 'verified', 'stale', 'stale', 'unreadable']);
    expect(r.claims[0]!.detail).toBe('changed since it was checked: expenses.csv');
    expect(getProof(data, p.id)!.claims[1]!.status).toBe('verified');
  });

  it('refuses malformed claims', () => {
    const v = validateClaims([{ text: 'x', value: 'ten', sources: [{ kind: 'url', file: 'a' }] }]);
    expect(v.ok).toBe(false);
  });
});
