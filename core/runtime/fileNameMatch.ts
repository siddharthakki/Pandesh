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

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Edit distance, capped: 0 equal, 1 one substitution/insertion/deletion/swap, 2 anything further. */
function nearness(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  if (a.length === b.length) {
    let i = 0;
    while (a[i] === b[i]) i++;
    if (a.slice(i + 1) === b.slice(i + 1)) return 1;
    if (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)) return 1;
    return 2;
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1) ? 1 : 2;
}

/**
 * A path that does not exist because of a typo ("inbxo/todo.txt"): the real path it most likely means, found by correcting
 * one missing segment at a time against what is on disk (same name in another case, or one slip in a name of 4+ letters,
 * accepted only when exactly one sibling fits). Null when nothing fits. Reads folder listings only.
 */
export function suggestExistingPath(fullPath: string): string | null {
  const parts = path.resolve(fullPath).split(path.sep);
  let cur = parts[0] + path.sep;
  let changed = false;
  for (const seg of parts.slice(1)) {
    const next = path.join(cur, seg);
    if (fs.existsSync(next)) { cur = next; continue; }
    let names: string[];
    try { names = fs.readdirSync(cur); } catch { return null; }
    const low = seg.toLowerCase();
    const fits = names.filter((n) => n.toLowerCase() === low || (low.length >= 4 && nearness(n.toLowerCase(), low) === 1));
    if (fits.length !== 1) return null;
    cur = path.join(cur, fits[0]);
    changed = true;
  }
  return changed ? cur : null;
}

/** " Did you mean X?" for a "not found" message, or an empty string. */
export function didYouMean(fullPath: string): string {
  try { const s = suggestExistingPath(fullPath); return s ? ` Did you mean ${s}? (that path exists)` : ''; } catch { return ''; }
}
