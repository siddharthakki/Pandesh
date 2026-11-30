/**
 * search_files name matching: "bank export" finds bank_export_nov.csv and "symptom log" finds symptom-log.txt.
 * A plain substring match is tried first; otherwise every word of the query must appear in the name, with spaces,
 * underscores, dots and hyphens counting as the same separator. Names only; never file contents.
 */
const SEPARATORS = /[\s_.\-]+/g;
export function fileNameMatches(fileName: string, query: string): boolean {
  const name = fileName.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (name.includes(q)) return true;
  const words = q.split(SEPARATORS).filter((w) => w.length >= 2);
  if (words.length < 2) return false;
  const normalised = ` ${name.split(SEPARATORS).join(' ')} `;
  return words.every((w) => normalised.includes(w));
}
