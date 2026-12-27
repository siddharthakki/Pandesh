/**
 * "Now write the whole plan down": a text about what was agreed in the talk. A plan written that way was good and still said "booked" of a room nobody
 * had booked, and "21 eat meat" after the guests had become 28 (27 Dec 2026). A check afterwards was tried and dropped: it also turned right lines
 * into wrong ones. So the three points are said before the text is written, where they can break nothing.
 */
const WRITES_IT_DOWN = /\b(?:write|put|make|save|create|draft|turn|summari[sz]e|give me|send)\b[^.?!\n]{0,80}\b(?:plan|summary|overview|list|checklist|notes?|document|letter|mail|email|message|all (?:of )?(?:this|that|it)|everything|it down|what we)\b|(?<!\p{L})(?:schreib\p{L}*|mach\p{L}*|erstell\p{L}*|fass\p{L}*|speicher\p{L}*|leg\p{L}*)(?!\p{L})[^.?!\n]{0,80}(?<!\p{L})(?:plan|übersicht|liste|checkliste|zusammen(?:fassung)?|dokument|brief|mail|nachricht|alles|das ganze)(?!\p{L})/iu;

/** The note for the turn, or null: only for a text, and only after a talk of some length. `earlier`: what the person wrote before. */
export function agreedTextNote(request: string, earlier: readonly string[]): string | null {
  if (earlier.length < 3 || !WRITES_IT_DOWN.test(request)) return null;
  return 'THE TEXT RESTS ON THIS TALK: (1) A later message of the person replaces an earlier one; what was dropped does not appear as if it still held. (2) Work out anew every number that hangs on one that changed: people, portions, sums, what is left. (3) Call something booked, ordered, paid or confirmed only when the person said it is; everything else is still to be done, and is listed as open.';
}
