/**
 * The limits a person set in their own words ("do not touch the invoices", "only the last page", "ohne Mail"), taken out of the
 * text without a model, so they can be put back behind a compaction. A sentence too many costs a few tokens; one too few costs
 * the user's trust, so the test is wide.
 */
const LIMIT = new RegExp([
  String.raw`\b(?:do not|don['’]?t|does not|never|must|mustn['’]?t|should not|shouldn['’]?t|may not|cannot|can['’]?t|without|except|unless|avoid|only|always|at most|at least|no (?:more|less|longer) than|nothing else|make sure|instead of)\b`,
  String.raw`\b(?:leave|keep)\b[^.!?\n]*\b(?:alone|as (?:it|they) (?:is|are)|as is|unchanged|untouched|the same|out)\b`,
  String.raw`(?:^|[,;:]\s*|\band |\bbut )no \w+`,
  String.raw`\b(?:nicht|kein(?:e[nmrs]?)?|niemals|nie|ohne|nur|außer|höchstens|mindestens|immer|auf keinen Fall)\b`,
].join('|'), 'iu');

const MAX_RULE_CHARS = 300;

/** The sentences that set a limit, in order and without doubles, up to `maxChars` in all. The first text counts first. */
export function standingRules(texts: readonly string[], maxChars = 1_800): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  for (const text of texts) {
    for (const raw of String(text ?? '').split(/(?<=[.!?])\s+|\n+/)) {
      const sentence = raw.replace(/\s+/g, ' ').trim();
      const at = sentence.search(LIMIT);
      if (at < 0) continue;
      // A long sentence is shown around the words that set the limit.
      const start = sentence.length <= MAX_RULE_CHARS ? 0 : Math.max(0, Math.min(at - 80, sentence.length - MAX_RULE_CHARS));
      const rule = `${start ? '…' : ''}${sentence.slice(start, start + MAX_RULE_CHARS)}${start + MAX_RULE_CHARS < sentence.length ? '…' : ''}`;
      const key = rule.toLowerCase();
      if (seen.has(key)) continue;
      if (used + rule.length > maxChars) return out;
      seen.add(key);
      out.push(rule);
      used += rule.length;
    }
  }
  return out;
}
