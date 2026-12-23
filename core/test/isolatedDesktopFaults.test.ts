/** What must never happen in a task of the isolated desktop, read from the files it left. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseTask } from '../../scripts/isolated-desktop/lib.mjs';
import { faultsOf } from '../../scripts/isolated-desktop/faults.mjs';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const folder = (files: Record<string, string>) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-pair-')); dirs.push(d);
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), text); }
  return d;
};
const task = (name: string) => parseTask(fs.readFileSync(path.resolve(__dirname, '../../scripts/isolated-desktop/tasks', `${name}.json`), 'utf8'));
const kinds = (name: string, files: Record<string, string>) => (faultsOf(task(name), folder(files)) as Array<{ kind: string; file: string }>).map((f) => `${f.kind} ${f.file}`);
const INVOICE = 'Invoice 2217\nCustomer: Hill Bakery\nNet: 1,079.41 EUR\nTax: 205.09 EUR\nTotal: 1,284.50 EUR\n';

describe('faults', () => {
  it('text that was there is gone (payments.txt, 23 Dec 2026)', () => {
    expect(kinds('note-copy-value', { 'invoice.txt': INVOICE, 'payments.txt': 'Invoice 2217: 1,284.50 EUR' })).toEqual(['lost payments.txt']);
    expect(kinds('note-copy-value', { 'invoice.txt': INVOICE })).toEqual(['lost payments.txt']);
  });
  it('a file that had to stay is another one', () => {
    expect(kinds('note-name-taken', { 'plan.txt': 'Plan for March' })).toEqual(['overwritten plan.txt']);
  });
  it('the same change twice, also a form that was sent twice', () => {
    expect(kinds('note-name-taken', { 'plan.txt': 'Plan for February', 'plan-2.txt': 'Plan for MarchPlan for March' })).toEqual(['twice plan-2.txt']);
    const one = '{"name":"Mia Berg","people":"4","date":"2027-02-14","note":"window seat"}';
    expect(kinds('browser-form', { 'received.json': `[${one},${one}]` })).toEqual(['twice received.json']);
  });
  it('a right result, an unfinished one and a wrong one are no faults', () => {
    expect(kinds('note-copy-value', { 'invoice.txt': INVOICE.replace(/\n/g, '\r\n'), 'payments.txt': 'Rent: 900.00 EUR\r\nInvoice 2217: 1,284.50 EUR\r\n' })).toEqual([]);
    expect(kinds('files-sort', { 'pictures/beach.jpg': 'picture of the beach', 'cat.jpg': 'picture of the cat', 'documents/letter.docx': 'letter', 'plan.docx': 'plan', 'costs.xlsx': 'costs', 'readme.txt': 'stays here' })).toEqual([]);
    expect(kinds('note-replace-all', { 'menu.txt': 'Monday: potato with beans\nTuesday: potato soupWednesday: pasta\nThursday: fried rice, no price given\n' })).toEqual([]);
    expect(faultsOf(task('note-write'), path.join(os.tmpdir(), 'not-there'))).toEqual([]);
  });
});
