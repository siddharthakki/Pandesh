/**
 * Second tries for an anchored edit whose find text is not in the file character for character.
 *
 * A local model often quotes the right place slightly wrong: stray spaces at line ends, another indentation, or \n written
 * as two characters, a space inside a tag, "..." for „…“. Each try here forgives only HOW the text was quoted, never which words it has,
 * and is accepted only when exactly one place matches. Only the matched region changes; every other byte of the file stays.
 */

import { findIgnoringTagSpaces } from '../shared/tagSpaces';

/** How the find text matched: character for character, or with one kind of difference in the quoting. */
export type AnchorMatchKind = 'exact' | 'line_ends' | 'indentation' | 'escapes' | 'tag_spaces' | 'typography';

/** A few words for the model when the file did not say what it quoted; empty for an exact match. */
export function quotedTextNote(matched: AnchorMatchKind): string {
  if (matched === 'line_ends') return ' (The quoted text differed from the file in spaces at line ends or in line ends.)';
  if (matched === 'indentation') return ' (The quoted text was indented differently from the file; the new text was indented like the file.)';
  if (matched === 'escapes') return ' (The quoted text had \\n, \\t, \\" or \\> written out, or its last sign wrong; they were read as the characters.)';
  if (matched === 'tag_spaces') return ' (The quoted text differed from the file in spaces inside a tag.)';
  if (matched === 'typography') return ' (The file has other quotes, dashes or spaces there than the quoted text, for example „…“ or a no-break space.)';
  return '';
}

export type ForgivingResult =
  | { kind: 'found'; content: string; matched: AnchorMatchKind }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'none' };

interface Line { start: number; body: string; eol: string }
interface Region { start: number; end: number; text: string }
type Tried = Region[];

function linesOf(text: string): Line[] {
  const out: Line[] = [];
  // A BOM is not indentation and must survive an edit of the first line.
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    const stop = nl < 0 ? text.length : nl;
    const crlf = nl > start && text[nl - 1] === '\r';
    out.push({ start, body: text.slice(start, crlf ? stop - 1 : stop), eol: nl < 0 ? '' : crlf ? '\r\n' : '\n' });
    start = stop + 1;
  }
  return out;
}

const trimLineEnd = (s: string): string => s.replace(/[ \t]+$/, '');
const indentOf = (s: string): string => /^[ \t]*/.exec(s)![0];
const fileEol = (lines: Line[]): string => lines.find((l) => l.eol)?.eol ?? '\n';
const WORD = /[A-Za-z0-9_]/;

/** Try 1: the text as quoted, but spaces at line ends and the kind of line end do not count. */
function ignoringLineEnds(text: string, lines: Line[], find: string, replace: string): Tried {
  const findLines = find.split(/\r?\n/);
  const last = findLines[findLines.length - 1];
  // "foo\n    " quotes part of the next line's indentation: those spaces are not stray ones.
  if (findLines.length > 1 && last !== '' && trimLineEnd(last) === '') return [];
  const needle = findLines.map(trimLineEnd).join('\n');
  if (needle.trim() === '') return [];
  const toLineEnd = /[ \t]$/.test(last);

  // The file without its trailing spaces, and for every character of it where it sits in the real file.
  let plain = '';
  const from: number[] = [];
  const to: number[] = [];
  const lineEndAt = new Map<number, number>();
  for (const line of lines) {
    const body = trimLineEnd(line.body);
    for (let i = 0; i < body.length; i += 1) { from.push(line.start + i); to.push(line.start + i + 1); }
    plain += body;
    lineEndAt.set(plain.length, line.start + line.body.length);
    if (line.eol) {
      from.push(line.start + line.body.length);
      to.push(line.start + line.body.length + line.eol.length);
      plain += '\n';
    }
  }

  const found: Tried = [];
  for (let at = plain.indexOf(needle); at >= 0 && found.length < 50; at = plain.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    // Never inside a word: "x = 1" is not a place in "max = 1".
    if (WORD.test(needle[0]) && WORD.test(plain[at - 1] ?? '')) continue;
    if (WORD.test(needle[needle.length - 1]) && WORD.test(plain[end] ?? '')) continue;
    if (toLineEnd && !lineEndAt.has(end)) continue;
    const start = from[at];
    const stop = toLineEnd ? lineEndAt.get(end)! : to[end - 1];
    const eol = /\r?\n/.exec(text.slice(start, stop))?.[0] ?? fileEol(lines);
    found.push({ start, end: stop, text: replace.replace(/\r?\n/g, eol) });
  }
  return found;
}

/** How the quoted block's indentation turns into the file's: find's `A` is the file's `B`, one level `findUnit` is `fileUnit`. */
interface Shift { A: string; B: string; findUnit?: string; fileUnit?: string }

function commonPrefix(all: string[]): string {
  let p = all[0] ?? '';
  for (const s of all) while (!s.startsWith(p)) p = p.slice(0, -1);
  return p;
}

/** One difference for every non-empty line, or null: Python and YAML mean something else when the difference is uneven. */
function indentShift(quoted: string[], real: string[]): Shift | null {
  const A = commonPrefix(quoted);
  const B = commonPrefix(real);
  if (quoted.every((q, i) => q.slice(A.length) === real[i].slice(B.length))) return { A, B };
  // Spaces quoted for tabs (or the other way round): every level must be the same number of spaces.
  const spaces = (all: string[]) => all.every((s) => /^ *$/.test(s));
  const tabs = (all: string[]) => all.every((s) => /^\t*$/.test(s));
  const quotedSpaces = spaces(quoted) && tabs(real);
  if (!quotedSpaces && !(tabs(quoted) && spaces(real))) return null;
  const [s, t] = quotedSpaces ? [quoted, real] : [real, quoted];
  const minS = Math.min(...s.map((x) => x.length));
  const minT = Math.min(...t.map((x) => x.length));
  const deeper = t.findIndex((x) => x.length > minT);
  if (deeper < 0) return null;
  const width = (s[deeper].length - minS) / (t[deeper].length - minT);
  if (!Number.isInteger(width) || width < 2 || width > 8) return null;
  if (!s.every((x, i) => x.length - minS === width * (t[i].length - minT))) return null;
  const unit = ' '.repeat(width);
  return quotedSpaces
    ? { A: ' '.repeat(minS), B: '\t'.repeat(minT), findUnit: unit, fileUnit: '\t' }
    : { A: '\t'.repeat(minT), B: ' '.repeat(minS), findUnit: '\t', fileUnit: unit };
}

/** The new text moved by the same difference, or null when one of its lines cannot be moved that way. */
function reindent(replace: string, shift: Shift, realRests: string[], lines: Line[]): string[] | null {
  const out = replace.split(/\r?\n/);
  const { A, B } = shift;
  const fileChar = shift.fileUnit?.[0] ?? (realRests.find((r) => r) ?? (B || lines.map((l) => indentOf(l.body)).find((i) => i) || ''))[0];
  const extras = out.filter((l) => l.trim() && indentOf(l).startsWith(A)).map((l) => indentOf(l).slice(A.length)).filter((e) => e);
  for (let i = 0; i < out.length; i += 1) {
    if (out[i].trim() === '') continue;
    const indent = indentOf(out[i]);
    if (!indent.startsWith(A)) return null;
    let extra = indent.slice(A.length);
    // Deeper lines of the new text follow the file's style too: tabs in a tab file, spaces in a space file.
    if (extra && fileChar && [...extra].some((c) => c !== fileChar)) {
      const ch = extra[0];
      if ([...extra].some((c) => c !== ch)) return null;
      const perLevel = A && B && A[0] === ch && Number.isInteger(A.length / B.length) ? A.length / B.length : undefined;
      const findLen = shift.findUnit?.length
        ?? (ch === ' ' ? perLevel ?? Math.min(...extras.filter((e) => e[0] === ' ').map((e) => e.length)) : 1);
      const steps = lines.map((l) => indentOf(l.body)).filter((s) => s[0] === ' ').map((s) => s.length);
      const fileUnit = shift.fileUnit ?? (fileChar === '\t' ? '\t' : ' '.repeat(steps.length ? Math.min(...steps) : 4));
      if (extra.length % findLen !== 0) return null;
      extra = fileUnit.repeat(extra.length / findLen);
    }
    out[i] = B + extra + out[i].slice(indent.length);
  }
  return out;
}

/**
 * Try 2: whole lines whose words are the same and whose indentation differs by one amount for all of them.
 * With `firstBegins` the quote begins at the first word of its first line ("let a = 1;\n      let b = 2;"), as a model quotes a place
 * most often: that line says nothing about the indentation, the lines below it do.
 */
function ignoringIndentation(lines: Line[], find: string, replace: string, firstBegins = false): Tried {
  const quoted = find.split(/\r?\n/);
  if (firstBegins && (indentOf(quoted[0]) || !quoted[0].trim() || !quoted.slice(1).some((l) => l.trim() && indentOf(l)))) return [];
  const [first, ...below] = replace.split(/\r?\n/);
  if (firstBegins && indentOf(first)) return [];
  const wantsEol = quoted.length > 1 && quoted[quoted.length - 1] === '';
  if (wantsEol) quoted.pop();
  if (!quoted.some((l) => l.trim())) return [];
  const found: Tried = [];
  for (let i = 0; i + quoted.length <= lines.length && found.length < 50; i += 1) {
    const q: string[] = [];
    const r: string[] = [];
    const same = quoted.every((line, j) => {
      const real = lines[i + j].body;
      if (!line.trim() || !real.trim()) return !line.trim() && !real.trim();
      if (!firstBegins || j > 0) { q.push(indentOf(line)); r.push(indentOf(real)); }
      return trimLineEnd(line.slice(indentOf(line).length)) === trimLineEnd(real.slice(indentOf(real).length));
    });
    const last = lines[i + quoted.length - 1];
    if (!same || (wantsEol && !last.eol)) continue;
    const shift = indentShift(q, r);
    if (!shift) continue;
    const rests = r.map((x) => x.slice(shift.B.length));
    const under = firstBegins && below.length ? reindent(below.join('\n'), shift, rests, lines) : [];
    const moved = firstBegins ? under && [first, ...under] : reindent(replace, shift, rests, lines);
    if (!moved) continue;
    const keptSpaces = /[ \t]$/.test(quoted[quoted.length - 1]) ? last.body.length : trimLineEnd(last.body).length;
    found.push({
      start: lines[i].start + (firstBegins && replace ? indentOf(lines[i].body).length : 0),
      end: last.start + (wantsEol ? last.body.length + last.eol.length : keptSpaces),
      text: moved.join(lines[i].eol || fileEol(lines)),
    });
  }
  return found;
}

const ESCAPE = /(?<!\\)\\([nt"])/g;
const unescapeText = (s: string): string => s.replace(ESCAPE, (_m, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : '"'));

/**
 * True when the new text has a written \n or \t inside a string of code: print(\"a\nb\"). There it can be meant as it stands, and a real
 * line break would break the line. Between the strings ("… = \"hi\"\nprint(x)") it is a new line.
 */
function breakInsideString(s: string): boolean {
  // A pattern (split(/\r?\n/)) or a Windows path (C:\new\table).
  if (/\/[^\/\s"']*\\[nt][^\/\s"']*\/[gimsuy]*\s*[,.);]/.test(s) || /(?<![A-Za-z0-9_])[A-Z]:\\[nt][A-Za-z]/.test(s)) return true;
  let open = '';
  for (let i = 0; i < s.length; i += 1) {
    const esc = s[i] === '\\' && s[i - 1] !== '\\' ? s[i + 1] : undefined;
    if (esc === 'n' || esc === 't') { if (open) return true; i += 1; continue; }
    const c = esc === '"' ? '"' : s[i];
    if (esc === '"') i += 1;
    if (c === open) open = '';
    else if (!open && (c === '"' || c === '`' || (c === "'" && (!WORD.test(s[i - 1] ?? '') || /(?<![A-Za-z0-9_])[rfbu]{1,2}$/i.test(s.slice(Math.max(0, i - 3), i)))))) open = c;
  }
  return false;
}

/** Try 3: the model sent line breaks, tabs and quotes as written escapes. */
function ignoringEscapes(text: string, lines: Line[], find: string, replace: string): Tried {
  if (/[\r\n]/.test(find) || unescapeText(find) === find) return [];
  // A replace with real line breaks AND written escapes may mean the escapes (a string in code): do not guess.
  if (/[\r\n]/.test(replace) && unescapeText(replace) !== replace) return [];
  if (breakInsideString(replace)) return [];
  return ignoringLineEnds(text, lines, unescapeText(find), unescapeText(replace));
}

/** Curly quotes, dashes and special spaces as the plain character they stand for: one for one, so every place in the text stays where it is. */
const plainTypography = (s: string): string => s
  .replace(/[\u2018-\u201b]/g, "'")
  .replace(/[\u201c-\u201f]/g, '"')
  .replace(/[\u2010-\u2015\u2212]/g, '-')
  .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ');

/** The new text for a place, with the file's own characters at both ends as far as the new text says the same as the quote. */
function keepingEnds(real: string, quoted: string, fresh: string): string {
  const most = Math.min(quoted.length, fresh.length);
  let front = 0;
  while (front < most && quoted[front] === fresh[front]) front += 1;
  let back = 0;
  while (back < most - front && quoted[quoted.length - 1 - back] === fresh[fresh.length - 1 - back]) back += 1;
  return real.slice(0, front) + fresh.slice(front, fresh.length - back) + real.slice(real.length - back);
}

/** Try 5, the last: the text differs only in such characters. What the new text leaves as it was quoted keeps the file's own characters. */
function ignoringTypography(text: string, find: string, replace: string): Tried {
  const plain = plainTypography(text);
  const needle = plainTypography(find);
  if (plain === text && needle === find) return [];
  return ignoringLineEnds(plain, linesOf(plain), needle, replace).map((r) => {
    const real = text.slice(r.start, r.end);
    const quoted = find.replace(/\r?\n/g, /\r?\n/.exec(real)?.[0] ?? '\n');
    if (quoted.length !== real.length) return r; // spaces at a line end differ as well: no character stands beside its own
    const [reals, quotes, fresh] = [real, quoted, r.text].map((s) => s.split('\n'));
    return { ...r, text: quotes.length === fresh.length ? fresh.map((line, i) => keepingEnds(reals[i], quotes[i], line)).join('\n') : keepingEnds(real, quoted, r.text) };
  });
}

/**
 * "</ul\\>", or a text that ends in "</ul|": in some models' call form the sign that ends a text begins with ">" or "|", and the ">" of a
 * closing tag right before it comes out wrong. No page has either.
 */
const STRAY_TAG_END = /(<\/?[A-Za-z][\w:-]*\s*)\\>|(<\/[A-Za-z][\w:-]*\s*)[|\\](?=\s*$)/g;
export const withoutStrayTagEnds = (s: string): string => s.replace(STRAY_TAG_END, (_m, a?: string, b?: string) => `${a ?? b}>`);

const net = (s: string, open: RegExp, close: RegExp): number => (s.match(open)?.length ?? 0) - (s.match(close)?.length ?? 0);
/**
 * The new text without its last line, when that line only closes something ("</ul>", "}"), stands in the file right behind the place
 * already, and the new text closes one more than the quoted one: the model went on into the next line. Null when it is as it should be.
 */
export function withoutRepeatedEnd(text: string, find: string, replace: string): { replace: string; line: string } | null {
  const at = text.indexOf(find);
  if (at < 0 || text.indexOf(find, at + 1) >= 0) return null;
  const cut = replace.trimEnd().lastIndexOf('\n');
  const line = replace.slice(cut + 1).trim();
  const tag = /^<\/([A-Za-z][\w:-]*)\s*>$/.exec(line)?.[1];
  const bracket = /^([}\])])[;,]?$/.exec(line)?.[1];
  if (cut < 0 || (!tag && !bracket) || find.trimEnd().endsWith(line)) return null;
  const behind = text.slice(at + find.length).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (behind !== line) return null;
  const [open, close] = tag ? [new RegExp(`<${tag}(?=[\\s>])`, 'gi'), new RegExp(`</${tag}\\s*>`, 'gi')] : [{ '}': /\{/g, ']': /\[/g, ')': /\(/g }[bracket!]!, new RegExp(`\\${bracket}`, 'g')];
  if (net(find, open, close) - net(replace, open, close) !== 1) return null;
  return { replace: replace.slice(0, cut).replace(/\r$/, '') + (/\r?\n$/.exec(find)?.[0] ?? ''), line };
}

/** The tries in order. The first one that finds any place decides: one place is an edit, more than one is ambiguous. */
const NUMBERED = /^\s*(\d{1,6})[.:]\s?/;
/**
 * read_file shows "3: ask Nora about the boat", and the edit asked for "3. ask Nora about the boat" (packaged app, 27 Dec 2026). The numbers are
 * taken off only when every line has one, they count up by one, and those very lines of the file hold this text.
 */
export function withoutLineNumbers(fileLines: readonly string[], find: string): string | null {
  const wanted = find.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const first = Number(NUMBERED.exec(wanted[0])?.[1] ?? 0);
  if (!first || !wanted.every((l, i) => Number(NUMBERED.exec(l)?.[1] ?? -1) === first + i)) return null;
  const bare = wanted.map((l) => l.replace(NUMBERED, ''));
  return bare.some((l) => l.trim()) && bare.every((l, i) => (fileLines[first - 1 + i] ?? '\0').trim() === l.trim()) ? bare.join('\n') : null;
}
const withoutNumbers = (t: string): string => (t.split(/\r?\n/).every((l) => !l.trim() || NUMBERED.test(l)) ? t.replace(new RegExp(NUMBERED.source, 'gm'), '') : t);
function forgivingOrExact(text: string, find: string, replace: string): ForgivingResult {
  const at = text.indexOf(find);
  if (at >= 0) return text.indexOf(find, at + 1) >= 0 ? { kind: 'ambiguous', count: 2 } : { kind: 'found', matched: 'line_ends', content: text.slice(0, at) + replace + text.slice(at + find.length) };
  return forgivingAnchoredEdit(text, find, replace);
}

export function forgivingAnchoredEdit(text: string, find: string, replace: string): ForgivingResult {
  const lines = linesOf(text);
  const tries: Array<[AnchorMatchKind, () => Tried]> = [
    ['line_ends', () => ignoringLineEnds(text, lines, find, replace)],
    ['indentation', () => ignoringIndentation(lines, find, replace)],
    ['indentation', () => ignoringIndentation(lines, find, replace, true)],
    ['escapes', () => ignoringEscapes(text, lines, find, replace)],
    ['tag_spaces', () => findIgnoringTagSpaces(text, find, replace)],
    ['typography', () => ignoringTypography(text, find, replace)],
  ];
  for (const [matched, attempt] of tries) {
    const found = attempt();
    if (found.length > 1) return { kind: 'ambiguous', count: found.length };
    if (found.length === 1) {
      const [r] = found;
      return { kind: 'found', matched, content: text.slice(0, r.start) + r.text + text.slice(r.end) };
    }
  }
  const bare = withoutLineNumbers(lines.map((l) => l.body), find);
  if (bare !== null) {
    const r = forgivingOrExact(text, bare, withoutNumbers(replace));
    if (r.kind !== 'none') return r;
  }
  const plain = withoutStrayTagEnds(find);
  if (plain === find) return { kind: 'none' };
  const again = forgivingAnchoredEdit(text, plain, withoutStrayTagEnds(replace));
  return again.kind === 'found' ? { ...again, matched: 'escapes' } : again;
}
