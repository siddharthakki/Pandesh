/**
 * What stands where in a file that was read: the names it declares, with their lines. When a long job runs out of room, the text of the files it
 * read leaves; with one line left per file the model no longer knew where anything was and read the whole files again, which pushed out the next
 * ones. A job on Pandesh's own code read 138 of 196 times what it had read before and wrote its first line after 249 steps (29 December 2026).
 */
import { fairShare } from './filePage';

export interface OutlineEntry { line: number; name: string; depth: number }

const NO_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'await', 'else', 'do', 'with', 'super', 'constructor', 'new', 'typeof', 'throw', 'case']);
const DECLARES: RegExp[] = [
  /^(?:it|test|describe)(?:\.\w+)*\(\s*(['"`][^'"`]{3,60})/,
  /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|enum|namespace|struct|trait|impl|fn|func|def)\s+([\w$]+)/,
  /^(?:export\s+)?type\s+([\w$]+)\s*(?:<[^=]*>)?\s*=/,
  /^(?:async\s+)?def\s+(\w+)/,
  /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/,
  /^(?:(?:public|private|protected|static|override|readonly|async|get|set)\s+)*([\w$#]+)\s*(?:<[^>]*>)?\([^;]*\)?\s*(?::[^{;]+)?\{\s*$/,
];
/** An address a server answers, a heading, a named section of a style sheet or a page. */
const MARKS: RegExp[] = [/(['"]\/api\/[\w/-]+['"])/, /^(#{1,3}\s+\S.{0,50})/, /^(?:\/\/|\/\*|<!--)\s*-{2,}\s*([^\s-].{2,50}?)\s*-*\s*(?:\*\/|-->)?$/, /\bid="([\w-]+)"/];

/** The numbered lines of a read ("12: text"), or null when the text is no such read. */
export function readPage(result: string): { path: string; from: number; to: number; of: number; lines: Array<[number, string]> } | null {
  const head = /\[([^\n\]]+) \(lines (\d+)-(\d+) of (\d+)\)\]:\n/.exec(result.slice(0, 900));
  if (!head) return null;
  const lines = result.slice(head.index + head[0].length).split('\n').flatMap((l): Array<[number, string]> => { const m = /^(\d+): ?(.*)$/.exec(l.replace(/\r$/, '')); return m ? [[Number(m[1]), m[2]]] : []; });
  return { path: head[1], from: Number(head[2]), to: Number(head[3]), of: Number(head[4]), lines };
}

export function outlineOf(lines: ReadonlyArray<readonly [number, string]>): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  for (const [line, raw] of lines) {
    const text = raw.trimStart(); const depth = raw.length - text.length;
    if (!text || depth > 8 || raw.length > 2_000) continue;
    const name = DECLARES.map((r) => r.exec(text)?.[1]).find((n) => n && n.length > 1 && !NO_NAME.has(n)) ?? MARKS.map((r) => r.exec(text)?.[1]).find(Boolean);
    if (name && out.at(-1)?.name !== name) out.push({ line, name: name.replace(/\s+/g, ' ').slice(0, 52), depth });
  }
  return out;
}

/** "13 h, 98 prefGet, …" in at most `max` characters: what is nested inside other things leaves first, then every second of the rest. */
export function outlineText(entries: readonly OutlineEntry[], max: number): string {
  let list = [...entries];
  const text = () => list.map((e) => `${e.line} ${e.name}`).join(', ');
  while (list.length > 1 && text().length > max) {
    const nested = list.filter((e) => e.depth <= 2); // the methods of a class stay, what stands inside a function goes
    list = nested.length && nested.length < list.length ? nested : list.filter((_, i) => i % 2 === 0);
  }
  return text().slice(0, max);
}

/** One line per file, sharing `max` characters: a short list stays whole and leaves its room to the others. */
export function mapLines(files: ReadonlyArray<{ name: string; of: number; note?: string; entries: readonly OutlineEntry[] }>, max: number): string[] {
  const shown = files.filter((f) => f.entries.length >= 3).slice(-14);
  if (!shown.length) return [];
  const each = Math.max(200, fairShare(shown.map((f) => outlineText(f.entries, max).length), max));
  return shown.map((f) => `- ${f.name} (${f.of} lines${f.note ? `; ${f.note}` : ''}): ${outlineText(f.entries, each)}`);
}
export const IN_PARTS = 'There is no room for all these files at once: read whole again, they push each other out and the work stands still. Take one part of the job, read with startLine and endLine only the lines you change or call for it, write that part, then take the next.';
