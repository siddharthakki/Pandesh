/**
 * Build 262: speak a reply in pieces so the first words come quickly. Before, the whole reply was made into one WAV
 * first (a long answer on OmniVoice waited for every sentence). Now the first piece is short (one sentence, cut at a
 * comma when long) so audio starts after one short synthesis; the next piece is made while the first plays.
 * Later pieces are larger (fewer calls, steadier rhythm). Pure, so the tests and voice.ts share it.
 */
const FIRST_MAX = 140;
const LATER_TARGET = 260;
const MIN_PIECE = 24;

/** Sentences with their punctuation; text without an ending mark is its own sentence. */
function sentences(text: string): string[] {
  return (text.match(/[^.!?…\n]+(?:[.!?…]+["')\]]*|\n+|$)/g) ?? []).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Splits an over-long sentence at commas/semicolons (else at a space) into parts no longer than `max`. */
function cut(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let at = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
    if (at < max / 3) at = window.lastIndexOf(' ');
    if (at <= 0) at = max;
    out.push(rest.slice(0, at + 1).trim());
    rest = rest.slice(at + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export function speechChunks(text: string): string[] {
  const parts = sentences(String(text ?? '')).flatMap((s, i) => cut(s, i === 0 ? FIRST_MAX : LATER_TARGET));
  if (parts.length === 0) return [];
  const chunks: string[] = [];
  // The first piece: the first sentence (or its first part). A very short opener ("Sure.") takes the next one along.
  let first = parts.shift()!;
  while (first.length < MIN_PIECE && parts.length && (first + ' ' + parts[0]).length <= FIRST_MAX) first = `${first} ${parts.shift()}`;
  chunks.push(first);
  let current = '';
  for (const p of parts) {
    if (current && (current + ' ' + p).length > LATER_TARGET) { chunks.push(current); current = p; } else current = current ? `${current} ${p}` : p;
  }
  if (current) chunks.push(current);
  return chunks;
}
