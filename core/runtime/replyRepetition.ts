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

/** How much of the end has to be nothing but copies of one block before the model is stopped; a short block (a row of zeros) needs more. */
const LOOP_CHARS = 4_000; const SHORT_BLOCK = 12; const SHORT_LOOP_CHARS = 16_000; const LONGEST_BLOCK = 800; const LEAST_COPIES = 5;
/** What is kept of a running answer to see that. */
export const LOOP_WATCH_CHARS = SHORT_LOOP_CHARS + LONGEST_BLOCK;

/**
 * The block that the end of the text consists of, over and over, and how often; null when it is no loop. Every character has to be the same,
 * so a table, a list of similar lines or counted names is none.
 *
 * Until 24 December 2026 a looping answer was only hidden: the model wrote on to the end of its room, some 30,000 tokens or minutes for a
 * local one, and inside a file it was writing nobody looked at all.
 */
export function loopAtEnd(text: string): { block: string; copies: number } | null {
  if (text.length < LOOP_CHARS) return null;
  const probe = text.slice(-48); const before = text.lastIndexOf(probe, text.length - probe.length - 1);
  const period = before < 0 ? 0 : text.length - probe.length - before;
  if (period < 1 || period > LONGEST_BLOCK) return null;
  const need = period <= SHORT_BLOCK ? SHORT_LOOP_CHARS : Math.max(LOOP_CHARS, period * LEAST_COPIES);
  if (text.length < need) return null;
  for (let i = text.length - 1; i >= text.length - need + period; i--) if (text[i] !== text[i - period]) return null;
  return { block: text.slice(-period), copies: Math.floor(need / period) };
}

/** The text up to the end of the first copy of the block it ends with. */
export function onceOnly(text: string, block: string): string {
  let end = text.length; while (end >= 2 * block.length && text.slice(end - 2 * block.length, end - block.length) === text.slice(end - block.length, end)) end -= block.length;
  return text.slice(0, end);
}

/** Said to the model when it is asked once more. */
export const loopNote = (block: string): string => `[Pandesh stopped your last answer: it had begun to repeat "${block.replace(/\s+/g, ' ').trim().slice(0, 120)}" over and over. Nothing of it was used. Give the answer again from its start without that; what has to come many times in a file is made by a loop in the code, not written out.]`;

/** Keeps one copy of any sentence repeated back to back REPEAT_LIMIT or more times; everything else is untouched. */
export function collapseRepeatedSentences(text: string): string {
  // A sentence (6+ chars, ending in punctuation) followed by REPEAT_LIMIT-1 or more identical copies.
  return text.replace(new RegExp(`([^.!?\\n]{${MIN_SENTENCE_CHARS},}?[.!?]+)(?:\\s*\\1){${REPEAT_LIMIT - 1},}`, 'g'), '$1');
}
