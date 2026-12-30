/**
 * "The tax is in settings.json", and the new code has `0.077` written into it: right today, wrong as soon as the file changes, while the
 * reply says that the tax comes from the file (live 2026-12-23). A fact from the disk, so no model is asked.
 *
 * Kept narrow: only a single setting of a file the request names as the place of a value, only lines of program code this turn added,
 * no tests, no comments, no text in quotes, and no number that stands everywhere anyway.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { snapshotFiles } from './delegationVerification';
import { fileNamesIn } from './deliverableLedger';

export interface CopiedValue { file: string; line: number; value: string; key: string; source: string }

const SETTINGS = /\.(?:json|ya?ml|toml|ini|conf|cfg|properties)$/i;
const NOT_SETTINGS = /^(?:package(?:-lock)?|tsconfig[\w.-]*|composer)\.json$/i;
const CODE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx|py|rb|php|java|cs|go|rs|kt|ps1|sh)$/i;
const HASH_COMMENTS = /\.(?:py|rb|php|ps1|sh)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|mocks?)\/|(?:^|[/._-])(?:test|spec)[._-]|[._-](?:test|spec)\.\w+$/i;
/** A page opened from the disk cannot read a file beside it, so its script may hold the values. */
const IN_A_PAGE = /\b(?:document|window)\s*\.\s*\w/;
/** Still read, with the number for the case that it is not there. */
const FALLBACK = /\?\?|\|\||\.get\(|\bgetattr\(|\bgetOrDefault\(|:-/;
const MAX_BYTES = 200_000;

/** Numbers that are in many programs for reasons of their own. */
export function saysNothing(value: string): boolean {
  const n = Number(value);
  if (!Number.isFinite(n)) return true;
  if (!Number.isInteger(n)) return Number.isInteger(n * 4) || Number.isInteger(Math.log10(Math.abs(n)));
  const a = Math.abs(n);
  return a < 100 || a % 10 === 0 || Number.isInteger(Math.log2(a)) || Number.isInteger(Math.log2(a + 1)) || [365, 366, 404].includes(a) || (a >= 1900 && a <= 2100);
}

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "... is in settings.json", "read it from settings.yaml", "steht in der settings.json". */
const namedAsPlace = (request: string, name: string): boolean => new RegExp(String.raw`(?<!\p{L})(?:in|inside|from|of|by|via|reads?|uses?|loads?|takes?|see|aus|im|von|nach|laut|nimm|lies|nutze?|verwende)\s+(?:[\p{L}]+\s+){0,3}["'\x60(]?(?:\.{0,2}[\\/])?${escaped(name)}(?![\w-])`, 'iu').test(request.replace(/\\/g, '/'));

/** A line that starts with a comment marker carries no setting: '#', ';' and '!' in ini, yaml, toml and properties, '//' in conf files. */
const COMMENT_LINE = /^[ \t]*(?:#|;|!|\/\/)/;
const lineStartOf = (text: string, index: number): number => text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
/** The numbers of a settings file with their names. A name that comes more than once belongs to a table, not to a setting. */
export function settingsIn(text: string): Array<{ key: string; value: string }> {
  const all = [...text.matchAll(/(?<![\w"'.-])["']?([\p{L}_][\w\p{L}.-]*)["']?\s*[:=]\s*["']?(-?\d+(?:\.\d+)?)(?![\w.:/-])/gu)].filter((m) => !COMMENT_LINE.test(text.slice(lineStartOf(text, m.index), m.index))).map((m) => ({ key: m[1], value: m[2] }));
  return all.filter((s) => all.filter((o) => o.key === s.key).length === 1 && !saysNothing(s.value));
}

/** The code alone: comments and quoted text become blanks, lines stay where they are. */
export function bareCode(text: string, file: string): string {
  const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
  const strings = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'`;
  const comments = HASH_COMMENTS.test(file) ? String.raw`<#[\s\S]*?#>|#[^\r\n]*` + (/\.php$/i.test(file) ? String.raw`|/\*[\s\S]*?\*/|//[^\r\n]*` : '') : String.raw`/\*[\s\S]*?\*/|//[^\r\n]*`;
  return text.replace(new RegExp(`${strings}|${comments}`, 'g'), blank);
}

const read = (file: string): string | null => { try { const st = fs.statSync(file); return st.isFile() && st.size <= MAX_BYTES ? fs.readFileSync(file, 'utf8') : null; } catch { return null; } };

/** `changes`: the diffs of this turn, by absolute path. */
export function copiedValues(root: string, requestText: string, changes: ReadonlyArray<{ file: string; diff: string }>): CopiedValue[] {
  const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const names = fileNamesIn(requestText).filter((n) => SETTINGS.test(n) && !NOT_SETTINGS.test(path.posix.basename(n)) && namedAsPlace(requestText, n));
  const code = changes.filter((c) => CODE.test(c.file)); if (!names.length || !code.length) return [];
  let all: string[] | null = null;
  const settings = names.slice(0, 5).flatMap((name) => {
    let file = path.resolve(root, name);
    if (!fs.existsSync(file)) { const found = (all ??= [...snapshotFiles(root).keys()]).filter((k) => path.posix.basename(k).toLowerCase() === path.posix.basename(name).toLowerCase()); if (found.length !== 1) return []; file = path.join(root, found[0]); }
    const inside = path.relative(path.resolve(root), file); if (inside.startsWith('..') || path.isAbsolute(inside)) return [];
    if (changes.some((c) => same(c.file, file))) return []; // written in this turn: the value came from the request
    const text = read(file); return text === null ? [] : settingsIn(text).filter((s) => !new RegExp(`(?<![\\w.])${escaped(s.value)}(?![\\w]|\\.\\d)`).test(requestText)).map((s) => ({ ...s, source: inside.replace(/\\/g, '/') }));
  });
  if (!settings.length) return [];
  const out: CopiedValue[] = [];
  for (const file of new Set(code.map((c) => path.resolve(c.file)))) {
    const rel = path.relative(root, file).replace(/\\/g, '/'); if (TEST.test(rel)) continue;
    const text = read(file); if (text === null || IN_A_PAGE.test(text)) continue;
    const added = new Set(code.filter((c) => same(c.file, file)).flatMap((c) => c.diff.split(/\r?\n/)).filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1).trim()));
    const raw = text.split(/\r?\n/);
    bareCode(text, file).split(/\r?\n/).forEach((line, i) => {
      if (!added.has(raw[i].trim()) || FALLBACK.test(line)) return;
      for (const s of settings) if (new RegExp(`(?<![\\w.])${escaped(s.value)}(?![\\w]|\\.\\d)`).test(line)) out.push({ file: rel, line: i + 1, value: s.value, key: s.key, source: s.source });
    });
  }
  return out.slice(0, 10);
}

/** "tax from settings.json (src/sum.mjs line 4 has 0.077 written in)" */
export const nameCopied = (found: readonly CopiedValue[]): string => found.map((c) => `${c.key} from ${c.source} (${c.file} line ${c.line} has ${c.value} written in)`).join('; ');
