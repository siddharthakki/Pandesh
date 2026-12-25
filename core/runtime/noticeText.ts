/** The answer of a job in a few plain words, for a notice on the PC or the phone: no marks of formatting, cut at a word. */
export function inShort(answer: string, max = 300): string {
  const text = answer
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .split('\n').map((l) => l.trim())
    .filter((l) => l && !/^[|:\s-]+$/.test(l))
    .map((l) => l.replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, '').replace(/^\||\|$/g, '').replace(/\s*\|\s*/g, ', ').replace(/(\*\*|__|~~|`)/g, '').replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\W|$)/g, '$1$2').trim())
    .filter(Boolean).map((l) => (/[.!?:;,…]$/.test(l) ? l : `${l}.`)).join(' ').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1); const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
}
