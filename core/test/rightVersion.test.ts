import { describe, expect, it } from 'vitest';
import { asksForAVersion, kindToSort } from '../runtime/rightVersion';
describe('only the kind that was named', () => {
  it('is found in the request, and "the files" is no kind', () => {
    for (const [q, kind] of [['put the bills in the folder "in" into a new folder bills', 'bills'], ['Move my old invoices to archive', 'old invoices'], ['delete the screenshots in Downloads', 'screenshots'], ['Verschieb die Rechnungen nach Archiv', 'rechnungen']] as const) expect(kindToSort(q), q).toBe(kind);
    for (const q of ['move all files into old', 'move the files to backup', 'move report.pdf to old', 'what is in this folder?', 'put it into the folder', 'delete everything in tmp']) expect(kindToSort(q), q).toBeNull();
  });
});
describe('which version of a paper', () => {
  it('is asked in everyday words', () => { for (const q of ['find my latest signed rental contract, what is the rent?', 'open the current car insurance policy', 'where is the final version of my cv', 'Wo ist mein aktueller Mietvertrag?', 'zeig mir den letzten Steuerbescheid', 'find the newest invoice from the garden shop']) expect(asksForAVersion(q), q).toBe(true); });
  it('is not asked of mails, new papers or other things', () => { for (const q of ['summarise my last email about the contract', 'write a final offer letter', 'what is the latest news', 'open contract.pdf', 'what is a rental contract?', 'play the last song', '']) expect(asksForAVersion(q), q).toBe(false); });
});
