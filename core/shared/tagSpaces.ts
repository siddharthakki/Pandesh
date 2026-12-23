/**
 * Finds quoted text in a file when the two differ only in white space inside tags: "</footer >" for "</footer>", "<p  class = 'x'>"
 * for "<p class='x'>". HTML, XML and JSX read both the same. Everything outside the tags and inside quoted values must be equal.
 */

export interface TagSpaceMatch { start: number; end: number; /** The new text, with the tags it took over from the quote written the way the file writes them. */ text: string }

const TAG = /<\/?[A-Za-z][\w:.-]*(?:"[^"]*"|'[^']*'|[^"'<>])*>/g;

/** The text with the spaces in its tags evened out, and for every character of it where it begins and ends in the original. */
function even(text: string): { plain: string; from: number[]; to: number[]; tags: string[] } {
  let plain = '';
  const from: number[] = [];
  const to: number[] = [];
  const tags: string[] = [];
  const keep = (start: number, end: number) => { for (let i = start; i < end; i += 1) { plain += text[i]; from.push(i); to.push(i + 1); } };
  let at = 0;
  for (const m of text.matchAll(TAG)) {
    keep(at, m.index);
    at = m.index + m[0].length;
    tags.push(m[0]);
    for (const part of m[0].matchAll(/"[^"]*"|'[^']*'|\s+|[^\s"']+/g)) {
      const start = m.index + part.index;
      const end = start + part[0].length;
      if (part[0].trim()) { keep(start, end); continue; }
      // A space counts only between two attributes: not before the end of the tag, not around "=".
      if (/^(?:\/?>|=)/.test(text.slice(end, end + 2)) || text[start - 1] === '=') continue;
      plain += ' ';
      from.push(start);
      to.push(end);
    }
  }
  keep(at, text.length);
  return { plain, from, to, tags };
}

const WORD = /[A-Za-z0-9_]/;

/** Every place that fits. The caller edits only when there is exactly one. */
export function findIgnoringTagSpaces(text: string, find: string, replace: string): TagSpaceMatch[] {
  const quote = even(find);
  if (!quote.tags.length) return [];
  const file = even(text);
  const needle = quote.plain;
  const found: TagSpaceMatch[] = [];
  for (let at = file.plain.indexOf(needle); at >= 0 && found.length < 50; at = file.plain.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    // Never inside a word, as in the other forgiving tries.
    if (WORD.test(needle[0]) && WORD.test(file.plain[at - 1] ?? '')) continue;
    if (WORD.test(needle[needle.length - 1]) && WORD.test(file.plain[end] ?? '')) continue;
    const start = file.from[at];
    const stop = file.to[end - 1];
    const real = even(text.slice(start, stop)).tags;
    // The slip must not be written into the file with the new text.
    const fresh = real.length === quote.tags.length ? quote.tags.reduce((t, tag, i) => (tag === real[i] ? t : t.split(tag).join(real[i])), replace) : replace;
    found.push({ start, end: stop, text: fresh });
  }
  return found;
}
