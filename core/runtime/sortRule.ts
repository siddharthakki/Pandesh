/**
 * "Sort the files in inbox into images (png, jpg), documents (txt) ..." - the rule in such a request, and whether the folder on disk
 * follows it. Moving a file is not enough to say the sorting is done: that is a fact about the whole folder, so it is read from disk.
 *
 * Live 2026-12-22: twelve files were moved exactly as asked, and the list said "Done, but not checked: went beyond the item". Only the
 * form "folder and its file types" is read, in any language; everything else gives no rule, and the work stays "not checked".
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Folder name (lower case) -> the file types that belong in it (without the dot). */
export type SortRule = ReadonlyMap<string, ReadonlySet<string>>;

const NAME = String.raw`(?:["'“„‘\x60]([^"'“”„‘’\x60\n]{1,60})["'“”’\x60]|([\p{L}\p{N}_-]{2,40}))`;
const TYPE = String.raw`\*?\.?[a-z0-9]{1,5}`;
const FILES = String.raw`(?:[\s-]*(?:files?|dateien))?`;
/** images (png, jpg) */
const IN_BRACKETS = new RegExp(`${NAME}\\s*\\(([^()\\n]{1,120})\\)`, 'giu');
/** images: png, jpg */
const AFTER_COLON = new RegExp(`${NAME}\\s*[:=]\\s*(${TYPE}${FILES}(?:\\s*(?:,|/|&|and|und)\\s*${TYPE}${FILES})*)(?=\\s*(?:[;.)\\n]|,|$))`, 'giu');
/** png and jpg into images. Not "12 files in the folder inbox", which says where they are. */
const INTO = new RegExp(`(?<![\\p{L}\\p{N}])(${TYPE}${FILES}(?:\\s*(?:,|/|&|and|und)\\s*${TYPE}${FILES})*)\\s+(?:into|to|nach|in(?=\\s+(?:den|die|das|einen)\\b)|->|→|=>)\\s+(?:(?:the|a|den|die|das|der|einen|folder|ordner)\\s+)*${NAME}`, 'giu');

/** The types of a list such as "png, .jpg and gif files", or null when a word in it is no file type. */
function typesIn(list: string): string[] | null {
  const words = list.replace(/\b(?:files?|dateien)\b/gi, ' ').split(/[,/&\s]+|\b(?:and|und|or|oder)\b/i).map((w) => w.trim()).filter(Boolean);
  if (!words.length || !words.every((w) => /[a-z]/i.test(w) && new RegExp(`^${TYPE}$`, 'i').test(w))) return null;
  return words.map((w) => w.replace(/^\*?\./, '').toLowerCase());
}

export function sortRuleOf(request: string | null | undefined): SortRule {
  const rule = new Map<string, Set<string>>();
  const add = (name: string | undefined, list: string | undefined) => {
    const types = list ? typesIn(list) : null; const key = name?.trim().toLowerCase();
    if (!types || !key) return;
    const set = rule.get(key) ?? new Set<string>(); types.forEach((t) => set.add(t)); rule.set(key, set);
  };
  const text = String(request ?? '');
  for (const m of text.matchAll(IN_BRACKETS)) add(m[1] ?? m[2], m[3]);
  for (const m of text.matchAll(AFTER_COLON)) add(m[1] ?? m[2], m[3]);
  // "Sort the scans into 'letters' (pdf)": where the types are spelled out, a word before "into" is not one more.
  const spelledOut = new Set(rule.keys());
  for (const m of text.matchAll(INTO)) if (!spelledOut.has((m[2] ?? m[3] ?? '').trim().toLowerCase())) add(m[2] ?? m[3], m[1]);
  return rule;
}

const typeOf = (file: string) => path.win32.extname(file).slice(1).toLowerCase();
const wordIn = (text: string, word: string) => new RegExp(`(?<![\\p{L}\\p{N}_-])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'iu').test(text);

/** This one move is what the request's rule says: out of a folder it names, into the subfolder it names for this type, under the same name. */
export function moveFollowsRule(from: string, to: string, request: string | null | undefined): boolean {
  const source = path.win32.dirname(from); const target = path.win32.dirname(to);
  if (path.win32.basename(from).toLowerCase() !== path.win32.basename(to).toLowerCase()) return false;
  if (path.win32.dirname(target).toLowerCase() !== source.toLowerCase()) return false;
  if (!wordIn(String(request ?? ''), path.win32.basename(source))) return false;
  return sortRuleOf(request).get(path.win32.basename(target).toLowerCase())?.has(typeOf(from)) ?? false;
}

/**
 * The whole folder follows the rule now: no file of a named type is left loose, every named subfolder holds only its types, and when the
 * request says how many files there are, that many are sorted. Null when it does not (or cannot be read); otherwise what was counted.
 */
export function folderFollowsRule(from: string, to: string, request: string | null | undefined): string | null {
  if (!moveFollowsRule(from, to, request)) return null;
  const rule = sortRuleOf(request); const folder = path.dirname(from);
  const filesIn = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  try {
    const types = new Set([...rule.values()].flatMap((s) => [...s]));
    if (filesIn(folder).some((f) => types.has(typeOf(f)))) return null;
    const counted: string[] = []; let total = 0;
    for (const sub of fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const allowed = rule.get(sub.name.toLowerCase());
      if (!allowed) continue;
      const files = filesIn(path.join(folder, sub.name));
      if (files.some((f) => !allowed.has(typeOf(f)))) return null;
      total += files.length; counted.push(`${sub.name} ${files.length}`);
    }
    const said = String(request).match(/(?<![\p{L}\p{N}.])(\d{1,5})\s+(?:[\p{L}-]+\s+){0,2}?(?:files?|dateien|photos?|pictures?|fotos?|bilder|documents?|dokumente)\b/iu);
    if (said && Number(said[1]) !== total) return null;
    return `${total} files sorted: ${counted.join(', ')}`;
  } catch { return null; }
}
