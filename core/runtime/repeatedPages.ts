/**
 * Several tickets in one file are several pages with the same small print. Read as one text that is too long for the
 * model, the middle was cut away and too few tickets were counted. The pages are numbered, and small print that an
 * earlier page already carried is shortened to its first words: nothing is dropped without a trace. A sentence with a number in
 * it (a date, an entry time, an age, a price) is always kept whole: two tickets may be alike, and both count.
 */
const LONG = 48;
const KEPT = 28;

export function joinPages(pages: readonly string[]): string {
  if (pages.length < 2) return pages[0] ?? '';
  const seen = new Set<string>();
  return pages.map((page, i) => {
    const here: string[] = [];
    // A page often comes as one single line, so sentences are compared and not lines.
    const text = page.split(/(?<=[.!?;])(?=\s)|(?<=\n)/).map((sentence) => {
      const key = sentence.replace(/\s+/g, ' ').trim();
      if (key.length < LONG || /\d/.test(key)) return sentence;
      here.push(key);
      return seen.has(key) ? `${/^\s*/.exec(sentence)![0]}${key.slice(0, KEPT).trimEnd()}… (as before)${/\s*$/.exec(sentence)![0]}` : sentence;
    }).join('');
    for (const key of here) seen.add(key);
    return `[page ${i + 1} of ${pages.length}]\n${text}`;
  }).join('\n\n');
}
