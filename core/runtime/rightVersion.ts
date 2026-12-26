/**
 * "Find my latest signed rental contract": there is a "contract 2025 SIGNED", a "contract 2026 draft" and a "contract_new_final2". Pandesh took the first
 * by its name and said nothing newer was there; the third was the one, signed a year later. A name says what somebody once called a file, not what is in it.
 */
const WHICH = /\b(?:latest|newest|most\s+recent|last|current|valid|signed|final|right|correct|original|newer|older|previous|aktuell\w*|neu(?:e?ste[nrms]?|er\w*)|letzte\w*|gültige\w*|unterschrieben\w*|unterzeichnet\w*|endgültige\w*|richtige\w*|vorige\w*)\b/i;
const PAPER = /\b(?:(?:rental\s+|work\s+|employment\s+)?contracts?|leases?|agreements?|polic(?:y|ies)|invoices?|bills?|receipts?|certificates?|letters?|quotes?|offers?|cv|resume|résumé|applications?|statements?|tax\s+(?:returns?|assessments?)|warrant(?:y|ies)|payslips?|versions?|scans?|passports?|\w*vertr(?:ag|äge)\w*|\w*rechnung\w*|bescheinigung\w*|\w*bescheid\w*|zeugnis\w*|lebenslauf|\w*police\w*|kontoausz\w+|angebote?|gehaltsabrechnung\w*)\b/i;
/** Papers that come by mail or web, or work on one that is named. */
const ELSEWHERE = /\b(?:e-?mails?|mail|gmail|inbox|posteingang|calendar|news|online|web|github|write|draft\s+(?:a|an|me)|create|make)\b|\.\w{2,5}\b/i;
export function asksForAVersion(text: string): boolean {
  const t = String(text ?? '').trim();
  return t.length > 0 && t.length <= 300 && WHICH.test(t) && PAPER.test(t) && !ELSEWHERE.test(t);
}
export const VERSION_FACT = `WHICH VERSION: a file name is what somebody once called it, not what is in it. Before you say which document is the latest, signed, valid or final one:
1. Start in the folder that is open: list it with its subfolders and search its contents; Documents, Downloads and Desktop come after it, never instead of it. Collect every candidate: by name AND by content (search_content for a word that stands in such a document, like "contract" or the address), also names such as "new", "final2", "scan" or "copy".
2. Read each candidate and compare what stands in it: signed or draft, the date in the text, the period. The date of the file only when the text has none.
3. Then name the one, with its date from the text, and in one line what the others are. If two could be it, say so. Never say "nothing newer is there" about files you did not open.`;
