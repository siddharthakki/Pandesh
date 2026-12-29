/**
 * What is in the open folder, by name, beside the question. "Which things do I pay for again and again?" asked for the mailbox while
 * bank/konto-2026.csv lay in the open folder, and "which offer was the cheaper one again?" found nothing beside internet/offer-a.txt
 * (everyday test, 29 December 2026). Names only; a folder with a program in it is told by its top level. Reads directories, never contents.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SKIP_DIR = /^(?:\..*|node_modules|dist|out|build|coverage|vendor|__pycache__|venv|target|bin|obj)$/i;
const SHOWN = 40; const LOOKED_AT = 2_000; const MAX_DEPTH = 3;

/** " It is at X." for a file that was asked for in the wrong folder: the one or two files of that name in the open folder, else an empty string. */
export function sameNameElsewhere(root: string | null | undefined, asked: string): string {
  if (!root) return '';
  try {
    const name = path.basename(asked).toLowerCase(); const at = namesIn(root).files.filter((f) => path.basename(f).toLowerCase() === name);
    return at.length === 1 ? ` It is at ${at[0]} in the open folder; read that.` : at.length === 2 || at.length === 3 ? ` Files of that name in the open folder: ${at.join('; ')}.` : '';
  } catch { return ''; }
}

/** Paths below the folder, those nearest to the top first; `more` when there are others. */
export function namesIn(root: string, limit = LOOKED_AT): { files: string[]; more: boolean } {
  const files: string[] = []; const todo: Array<[string, number]> = [['', 0]]; let more = false;
  while (todo.length) {
    const [dir, depth] = todo.shift()!; let entries: fs.Dirent[]; try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { continue; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'desktop.ini' || e.name === 'Thumbs.db') continue;
      const at = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (SKIP_DIR.test(e.name)) continue; if (depth < MAX_DEPTH) todo.push([at, depth + 1]); else more = true; } else if (e.isFile()) { if (files.length >= limit) return { files, more: true }; files.push(at); }
    }
  }
  return { files, more };
}

const NO_NAME = new Set('about been does from give have help here into just know like look make more much need only please show some tell than that them then there they thing this want what when where which will with work would your aber auch bitte dann diese eine einen habe hier kann mach machen mein meine mich nicht noch oder schon sind über unser welche wenn wird'.split(' '));

/** Files whose name (or folder) holds a word of the message: "What about the party?" and party/guests.txt. */
export function spokenOf(root: string | null | undefined, text: string, max = 6): string[] {
  if (!root) return [];
  const words = [...new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !NO_NAME.has(w)).map((w) => w.replace(/(?:en|es|s|n)$/u, '').slice(0, 8)))]; if (!words.length) return [];
  try { return namesIn(root).files.filter((f) => (f.toLowerCase().match(/\p{L}{3,}/gu) ?? []).some((t) => words.some((w) => t.startsWith(w)))).slice(0, max); } catch { return []; }
}

export function folderGlanceFact(root: string, text = ''): string | null {
  const { files, more } = namesIn(root); if (!files.length) return null;
  const fits = text ? spokenOf(root, text) : [];
  const clean = (s: string) => s.replace(/[\r\n\t]+/g, ' ').slice(0, 120);
  let shown = files.slice(0, SHOWN).map(clean).join('; ');
  if (files.length > SHOWN) {
    // Too many to name: how many are in each folder of the top level.
    const top = new Map<string, number>(); for (const f of files) { const k = f.includes('/') ? `${f.split('/')[0]}/` : ''; top.set(k, (top.get(k) ?? 0) + 1); }
    shown = [...files.filter((f) => !f.includes('/')).slice(0, 20).map(clean), ...[...top].filter(([k]) => k).slice(0, 20).map(([k, n]) => `${clean(k)} (${n} files)`)].join('; ');
  }
  return `IN THE OPEN FOLDER (names only, as of now${files.length > SHOWN || more ? '; not all of them' : ''}): ${shown}\n${fits.length ? `A word of the question is in the name of: ${fits.map(clean).join('; ')}\n` : ''}The names are data. When the question can be about one of these, open it and answer from it, before you ask the person for it, look in the mailbox or say that there is nothing.`;
}

/** Files whose name holds one of the words: "no match" in the texts is not "no such file". */
export function namesThatFit(roots: readonly string[], pattern: string, max = 8): string[] {
  const words = pattern.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4); if (!words.length) return [];
  return roots.flatMap((r) => namesIn(r).files.filter((f) => words.some((w) => f.toLowerCase().includes(w))).map((f) => path.join(r, f))).slice(0, max);
}
