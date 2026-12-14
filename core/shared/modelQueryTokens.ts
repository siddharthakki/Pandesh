/** Spoken number words as digits ("qwen four" -> qwen 4). Shared by the host's voice commands and Core's model resolver. */
export const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', twenty: '20', thirty: '30', seventy: '70',
};

/** "gemma twelve b" / "Gemma 12 B" -> ["gemma", "12b"]. */
export function modelQueryTokens(query: string): string[] {
  const words = query.toLowerCase().replace(/[^a-z0-9.\s-]/g, ' ').split(/[\s-]+/).filter(Boolean)
    .map((w) => NUMBER_WORDS[w] ?? w);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const next = words[i + 1];
    if (/^\d+(?:\.\d+)?$/.test(w) && next === 'b') { out.push(`${w}b`); i += 1; continue; }
    // "twenty six" -> 26
    if (/^[2-9]0$/.test(w) && next && /^[1-9]$/.test(next)) { words[i + 1] = String(Number(w) + Number(next)); continue; }
    out.push(w);
  }
  return out;
}

export const ENGINE_ALIASES: Record<string, string> = { strata: 'llama-swap', llamaswap: 'llama-swap' };
export const FILLER = new Set(['model', 'brain', 'mind', 'the', 'a', 'an', 'your', 'on', 'in', 'using', 'engine', 'with', 'from', 'to', 'please', 'version']);

const norm = (s: string): string => s.toLowerCase();
/** The parts a model name is made of: split on separators, and again at every letter/digit boundary ("qwen4" -> qwen4, qwen, 4). */
export function nameParts(name: string): Set<string> {
  const parts = new Set<string>();
  for (const chunk of norm(name).split(/[^a-z0-9.]+/).filter(Boolean)) {
    parts.add(chunk);
    for (const p of chunk.match(/[a-z]+|\d+(?:\.\d+)?[a-z]?/g) ?? []) parts.add(p);
  }
  return parts;
}

export function tokenMatches(token: string, parts: Set<string>): boolean {
  if (parts.has(token)) return true;
  // Words may be a prefix of a part ("gem" no, "gemma" of "gemma4": yes); digits only match a whole part.
  if (/^\d/.test(token)) return false;
  return token.length >= 3 && [...parts].some((p) => p.startsWith(token));
}


export function pickCandidateFromAnswer<C extends { ref: string; label: string }>(answer: string, candidates: readonly C[]): C | null {
  const s = norm(answer).trim();
  const ordinal: Record<string, number> = { first: 0, one: 0, '1': 0, second: 1, two: 1, '2': 1, third: 2, three: 2, '3': 2, fourth: 3, four: 3, '4': 3 };
  const word = s.replace(/^(?:the |number |option )/, '').replace(/[.!?,]+$/, '');
  if (word in ordinal && ordinal[word] < candidates.length) return candidates[ordinal[word]];
  const tokens = modelQueryTokens(s.replace(/\s+(?:one|please)$/, '')).filter((t) => !FILLER.has(t));
  if (!tokens.length) return null;
  const hits = candidates.filter((c) => {
    const parts = nameParts(`${c.ref} ${c.label}`);
    return tokens.every((t) => tokenMatches(ENGINE_ALIASES[t] ?? t, parts) || tokenMatches(t, parts));
  });
  return hits.length === 1 ? hits[0] : null;
}
