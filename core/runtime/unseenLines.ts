/**
 * Lines in the open folder that speak of the time or the thing the person asks about, and that the turn never saw. "Why was I so slow in June": two
 * files were opened, "your papers say nothing about it" was the answer, and a third file had "4 June twisted my knee" (31 December 2026).
 * Core reads the small texts of the folder itself; the model says what they mean.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { placesOf, searchDocuments } from './documentSearch';

const MONTHS: ReadonlyArray<readonly string[]> = [['january', 'januar', 'jan'], ['february', 'februar', 'feb'], ['march', 'märz', 'maerz', 'mar', 'mär'], ['april', 'apr'], ['may', 'mai'], ['june', 'juni', 'jun'], ['july', 'juli', 'jul'], ['august', 'aug'], ['september', 'sep', 'sept'], ['october', 'oktober', 'oct', 'okt'], ['november', 'nov'], ['december', 'dezember', 'dec', 'dez']];
const SEASONS: ReadonlyArray<readonly [RegExp, readonly number[]]> = [[/(?<!\p{L})(?:summer|sommer\p{L}*)(?!\p{L})/iu, [6, 7, 8]], [/(?<!\p{L})(?:winter\p{L}*)(?!\p{L})/iu, [11, 12, 1, 2, 3]], [/(?<!\p{L})(?:autumn|fall|herbst\p{L}*)(?!\p{L})/iu, [9, 10, 11]], [/(?<!\p{L})(?:spring|frühling\p{L}*|frühjahr\p{L}*)(?!\p{L})/iu, [3, 4, 5]]];
const word = (w: string): RegExp => new RegExp(`(?<!\\p{L})${w}(?!\\p{L})`, 'iu');

export function monthsIn(text: string): number[] {
  // "may" is a month only with a capital in the middle of a sentence, or after a word that leads to a time.
  const out = MONTHS.flatMap((names, i) => (names.some((n) => (n === 'may' ? /(?<=\p{L}[ ,]+)May(?!\p{L})|(?<!\p{L})(?:in|since|until|last|this|of)\s+may(?!\p{L}|\s+be)/u.test(text) : n === 'mar' ? /(?<!\p{L})Mar(?!\p{L})/u.test(text) : word(n).test(text))) ? [i + 1] : []));
  return [...new Set([...out, ...SEASONS.flatMap(([re, m]) => (re.test(text) ? [...m] : []))])];
}
const monthPattern = (m: number): string => `(?<!\\p{L})(?:${MONTHS[m - 1]!.join('|')})(?!\\p{L})|(?<![\\d.,])\\d{1,2}[./]\\s?0?${m}(?:[./]|(?![\\d.,]))|(?<=\\d{4}-)0?${m}(?!\\d)`;
const speaksOfMonth = (line: string, m: number): boolean => new RegExp(monthPattern(m), 'iu').test(line);

const COMMON = new Set('about again always because before could does doing down every from have have\'nt happened high higher much more never only over reason since slow such than that their them then there these they thing think this those time told under very want were what whats when where which while whose with would year your aber alles auch beim dann denn diese diesem dieser doch eigentlich einen einer eines etwas gewesen grund haben hatte immer jahr kommt letzten mehr meine meinem meinen meiner nach nicht noch oder schon seit sein sind sonst ursache viel vorher wann warum weil welche wenn werden weshalb wieder wieso wurde über'.split(' '));
/** The things of the question, as they are written in it: long words that are no small talk. */
export function thingsIn(text: string): string[] {
  const months = new Set(MONTHS.flat()); return [...new Set((text.toLowerCase().match(/\p{L}{5,}/gu) ?? []).filter((w) => !COMMON.has(w) && !months.has(w)))].slice(0, 12);
}

const TEXT = /\.(?:txt|md|markdown|csv|tsv|log|eml|ics|json|ya?ml|ini|html?)$/i;
const SKIP = /^(?:node_modules|\.git|\.karkedikha|dist|build|out|vendor|__pycache__|\.venv|venv)$/i;
const SECRET = /(?:^\.env|credential|secret|password|passwort|token|\.key$|\.pem$)/i;
const MAX_FILES = 300; const MAX_BYTES = 200 * 1024; const MAX_ALL = 4 * 1024 * 1024;

function smallTexts(root: string): string[] {
  const out: string[] = []; const queue: Array<[string, number]> = [[root, 0]]; let looked = 0;
  while (queue.length && out.length < MAX_FILES && looked < 5_000) {
    const [dir, depth] = queue.shift()!; let list: fs.Dirent[]; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      looked += 1; if (SECRET.test(e.name)) continue;
      if (e.isDirectory()) { if (depth < 5 && !SKIP.test(e.name)) queue.push([path.join(dir, e.name), depth + 1]); } else if (e.isFile() && TEXT.test(e.name) && out.length < MAX_FILES) out.push(path.join(dir, e.name));
    }
  }
  return out;
}

/** "file: line" for at most `max` lines; `seen` is everything the turn has read so far. */
export async function unseenLines(root: string, question: string, answer: string, seen: string, max = 12, signal?: AbortSignal): Promise<string[]> {
  const months = monthsIn(question); const when = months.length ? months : monthsIn(answer).slice(0, 3); const things = thingsIn(question);
  if (!when.length && !things.length) return [];
  const known = seen.replace(/\s+/g, ' '); const dated: string[] = []; const about: string[] = []; let read = 0;
  for (const file of smallTexts(root)) {
    let text: string; try { const size = fs.statSync(file).size; if (size > MAX_BYTES || read + size > MAX_ALL) continue; read += size; text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (text.includes('\u0000')) continue;
    const name = path.relative(root, file).replace(/\\/g, '/'); let mine = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+/g, ' ').trim(); if (line.length < 4 || known.includes(line.slice(0, 120))) continue;
      const isWhen = when.some((m) => speaksOfMonth(line, m)); const isThing = things.some((t) => line.toLowerCase().includes(t));
      if (!isWhen && !isThing) continue;
      (isWhen ? dated : about).push(`${name}: ${line.slice(0, 240)}`); mine += 1; if (mine >= 4) break;
    }
  }
  // The same in PDF, Word and Excel files: most real papers are those.
  const escaped = things.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); const look = (parts: readonly string[]) => (parts.length ? searchDocuments({ roots: [root], find: placesOf(new RegExp(parts.join('|'), 'iu')), exclude: (p) => SECRET.test(path.basename(p)), perFile: 3, maxHits: 12, budgetMs: 5_000, signal }) : null);
  try {
    const add = (r: Awaited<ReturnType<typeof searchDocuments>> | null, to: string[]) => r?.hits.forEach((h) => { if (!known.includes(h.text.slice(0, 80))) to.push(`${path.relative(root, h.path).replace(/\\/g, '/')}${h.page ? ` page ${h.page}` : ''}: ${h.text.slice(0, 240)}`); });
    add(await look(when.map(monthPattern)), dated); if (dated.length < max) add(await look(escaped), about);
  } catch { /* the plain texts count all the same */ }
  return [...new Set([...dated, ...about])].slice(0, max);
}
