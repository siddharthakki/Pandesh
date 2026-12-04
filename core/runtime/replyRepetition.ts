/**
 * Build 262: stream repetition guard.
 *
 * Seen 2026-12-04: a reply that said "Actually, I'll do it." over and over until the token limit. A sentence repeated back to
 * back REPEAT_LIMIT times or more is a model loop, never content: the live stream stops showing it, and the stored reply keeps
 * one copy.
 */
export const REPEAT_LIMIT = 3;
const MIN_SENTENCE_CHARS = 6;

/** Sentences with their trailing punctuation; a short tail without punctuation is its own piece. */
function sentences(text: string): string[] {
  return text.match(/[^.!?\n]+[.!?]+|[^.!?\n]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
}
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** True when the text ends in REPEAT_LIMIT or more back-to-back copies of one sentence (whitespace-insensitive). */
export function endsInRepetition(text: string, limit = REPEAT_LIMIT): boolean {
  // Repeats are often glued together with no space ("it.Actually"), so split after punctuation first.
  const parts = sentences(text.slice(-4000).replace(/([.!?])(?=\S)/g, '$1 '));
  if (parts.length < limit) return false;
  const last = norm(parts[parts.length - 1]);
  if (last.length < MIN_SENTENCE_CHARS) return false;
  let run = 0;
  for (let i = parts.length - 1; i >= 0 && norm(parts[i]) === last; i--) run++;
  return run >= limit;
}

/** Keeps one copy of any sentence repeated back to back REPEAT_LIMIT or more times; everything else is untouched. */
export function collapseRepeatedSentences(text: string): string {
  // A sentence (6+ chars, ending in punctuation) followed by REPEAT_LIMIT-1 or more identical copies.
  return text.replace(new RegExp(`([^.!?\\n]{${MIN_SENTENCE_CHARS},}?[.!?]+)(?:\\s*\\1){${REPEAT_LIMIT - 1},}`, 'g'), '$1');
}
