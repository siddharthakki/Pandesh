import { describe, expect, it } from 'vitest';
import { asksForAVersion } from '../runtime/rightVersion';
describe('which version of a paper', () => {
  it('is asked in everyday words', () => { for (const q of ['find my latest signed rental contract, what is the rent?', 'open the current car insurance policy', 'where is the final version of my cv', 'Wo ist mein aktueller Mietvertrag?', 'zeig mir den letzten Steuerbescheid', 'find the newest invoice from the garden shop']) expect(asksForAVersion(q), q).toBe(true); });
  it('is not asked of mails, new papers or other things', () => { for (const q of ['summarise my last email about the contract', 'write a final offer letter', 'what is the latest news', 'open contract.pdf', 'what is a rental contract?', 'play the last song', '']) expect(asksForAVersion(q), q).toBe(false); });
});
