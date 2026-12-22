/**
 * A skill that is longer than the room it gets in a turn. Cutting at the end loses what usually stands there: the pitfalls, the part
 * learned from real mistakes. So the parts are weighed instead: rules first, then pitfalls, then how to check, then the steps, then
 * the rest. A part that does not fit in full comes as its key sentences; what is missing is named, and read_skill has it.
 */
interface Part { title: string; full: string; short: string; rank: number }

const RANKS: Array<[RegExp, number]> = [
  [/\brules?\b|\bprinciples?\b|\balways\b|\bnever\b/i, 0],
  [/pitfalls?|\btraps?\b|mistakes?|gotchas?/i, 1],
  [/\bcheck|verif|\bdone\b|\bproof\b/i, 2],
  [/\bsteps?\b|\bloop\b|workflow|procedure|process|\bhow\b/i, 3],
];
const ITEM = /^(?:[-*]|\d+[.)])\s+/;

/** The key sentence of a list item: its bold lead, else its first sentence. */
function lead(item: string): string {
  const mark = ITEM.exec(item)?.[0] ?? ''; const text = item.slice(mark.length).replace(/\s+/g, ' ').trim();
  const key = /^\*\*(.+?)\*\*/.exec(text)?.[1] ?? /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  return mark + (key.length > 180 ? `${key.slice(0, 180).replace(/\s+\S*$/, '')} …` : key);
}

function shortOf(title: string, body: string): string {
  const items: string[] = [];
  for (const line of body.split('\n')) { if (ITEM.test(line)) items.push(line); else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`; }
  return `${title}\n${items.length ? items.map(lead).join('\n') : lead(body)}`;
}

function partsOf(body: string): Part[] {
  return body.split(/\n(?=#{2,3} )/).map((chunk) => chunk.trim()).filter(Boolean).map((chunk) => {
    const title = /^#{2,3} .+/.exec(chunk)?.[0] ?? ''; const text = chunk.slice(title.length).trim(); const name = title.replace(/^#+ /, '');
    return { title: name, full: chunk, short: title ? shortOf(title, text) : lead(text), rank: title ? RANKS.find(([re]) => re.test(name))?.[1] ?? 4 : 5 };
  });
}

/** At most `max` characters of the skill, the most useful parts first; unchanged when it fits. */
export function shortenSkill(body: string, max: number, id: string): string {
  if (body.length <= max) return body;
  const rest = (names: readonly string[]) => `(Shortened. read_skill "${id}" has the full text${names.length ? `, also: ${names.slice(0, 6).join(', ')}` : ''}. Read it before a long task.)`;
  const parts = partsOf(body); const room = max - rest(parts.map((p) => p.title.slice(0, 40))).length - 2;
  if (parts.length < 2) return `${body.slice(0, Math.max(0, room)).replace(/\s+\S*$/, '')} …\n${rest([])}`;
  const order = [...parts].sort((a, b) => a.rank - b.rank); const chosen = new Map<Part, string>(); let used = 0;
  for (const p of order) if (used + p.short.length + 2 <= room) { chosen.set(p, p.short); used += p.short.length + 2; }
  for (const p of order) { const has = chosen.get(p); if (has !== undefined && used - has.length + p.full.length <= room) { chosen.set(p, p.full); used += p.full.length - has.length; } }
  if (!chosen.size) return `${order[0]!.full.slice(0, Math.max(0, room)).replace(/\s+\S*$/, '')} …\n${rest([])}`;
  return `${[...chosen.values()].join('\n\n')}\n\n${rest(order.filter((p) => !chosen.has(p) && p.title).map((p) => p.title.slice(0, 40)))}`;
}
