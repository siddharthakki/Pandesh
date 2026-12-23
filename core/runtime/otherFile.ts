/**
 * "Move budget-2023.txt into archive": there is no such file, but there is a budget-2024.txt. That is another year, not another
 * spelling, so it stays where it is and the person is told. In the arena of 23 December 2026 two assistants moved the 2024 file.
 *
 * Only a name that differs in its NUMBERS counts (a year, a version, a serial number). "budgt.txt" for "budget.txt" is a slip of the
 * pen, and the reply can say which file was meant.
 */
import * as path from 'node:path';

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const EXAMPLE = /(?:\blike|\bsuch as|\be\.?g\.?|\bfor example|(?<!\p{L})wie|(?<!\p{L})z\.\s?B\.|zum Beispiel)[\s:"'„“”(]*$/iu;

/**
 * The name the person wrote instead of `file`, when it is the same but for its numbers and stands for no file; else null.
 * `known`: a name that is there, or that was already worked on.
 */
export function namedInstead(request: string, file: string, target: string | null, known: (name: string) => boolean): string | null {
  const name = path.basename(file.replace(/\\/g, '/')); const ending = path.extname(name); const stem = name.slice(0, name.length - ending.length);
  if (!/\d/.test(stem)) return null;
  const letters = (stem.match(/\p{L}/gu) ?? []).length;
  const numbersOpen = stem.split(/(\d+)/).map((part) => (/^\d+$/.test(part) ? '\\d+' : escaped(part))).join('');
  // Without its ending a name is only taken for one when it has a word in it: "2024.txt" is not every number of the request.
  const pattern = new RegExp(`(?<![\\p{L}\\d_-])${numbersOpen}${ending ? `(?:${escaped(ending)})${letters >= 3 ? '?' : ''}` : ''}(?![\\p{L}\\d_-]|\\.[\\p{L}\\d])`, 'giu');
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  let other: string | null = null;
  for (const m of request.matchAll(pattern)) {
    const said = path.extname(m[0]) && same(path.extname(m[0]), ending) ? m[0] : `${m[0]}${ending}`;
    if (same(said, name)) return null;
    if (EXAMPLE.test(request.slice(0, m.index)) || (target && same(path.basename(target.replace(/\\/g, '/')), said)) || known(said)) continue;
    other ??= said;
  }
  return other;
}
