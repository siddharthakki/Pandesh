/**
 * Build 293: one place-name extractor for weather questions, shared by the desktop host's quick path and Core's fallback.
 *
 * Before, each side had its own regex. The host stopped only at correctly spelled time words, so "weather in ulm tomorow"
 * looked up "ulm tomorow"; Core took the rest of the sentence, so "What will the weather be in Berlin tomorrow, and should
 * I take an umbrella?" looked up "be in Berlin , and should I take an umbrella" (then split on "and" as a comparison).
 *
 * Rules: take the words after in/for/at that follows a weather word (or the name right before "weather"), stop at the end of
 * the clause (punctuation, or a connector such as "and should"), drop time words (common misspellings included), and return
 * null rather than a guess when nothing that looks like a place is left. A comma followed by a place stays ("Ulm, Germany").
 */

const WEATHER_WORD = String.raw`(?:weather|forecast|temperature|wetter|rain(?:s|ing|y)?|snow(?:s|ing|y)?|umbrella)`;

const TIME = String.raw`(?:right now|currently|now|today|tonight|tomorrow|tomorow|tommorow|tommorrow|tomorro|tmrw|tmr|2morrow|later|`
  + String.raw`this (?:week|weekend|morning|afternoon|evening)|next (?:week|weekend|days?)|(?:in the |this )?(?:morning|afternoon|evening)|`
  + String.raw`(?:on |this |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:the |this )?weekend|heute|morgen|übermorgen)`;
const TIME_RE = new RegExp(String.raw`(?:^|\s)(?:(?:for|on|at|in|by)\s+)?${TIME}(?=$|[\s,.;:!?])`, 'giu');

/** Where the place ends: sentence punctuation, a comma that starts a new clause, or a connector word. */
const CLAUSE_END = /\s*(?:[.;:!?\n]|,\s*(?=(?:and|or|but|so|should|shall|will|would|could|can|do|does|did|is|are|am|was|i|it|please|what|how|then|also|plus)\b)|\s(?:and|or|but|should|shall|will|would|could|can|do|does|did|is|are|please|so|because|then|if|when|with|vs\.?|versus)\b).*$/isu;

const AFTER_WEATHER = new RegExp(String.raw`\b${WEATHER_WORD}\b[^.?!\n]*?\b(?:in|for|at|im|für)\s+(.+)`, 'iu');
const BEFORE_WEATHER = new RegExp(String.raw`\b(?:in|for|at)\s+(\p{L}[\p{L} .'-]*?)\s+${WEATHER_WORD}\b`, 'iu');
const NAME_THEN_WEATHER = /(?:^|[\s,])(\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+){0,3})\s+(?:weather|forecast|wetter)\b/u;

/** Words that are not a place on their own ("in my area", "for here"): the caller falls back to the home location. */
const NOT_A_PLACE = /^(?:here|there|me|my (?:area|city|town|place)|this (?:city|town|area|place)|town|the area|my location|home|outside)$/i;

function clean(raw: string): string | null {
  let s = raw.replace(CLAUSE_END, '');
  s = s.replace(TIME_RE, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i++) s = s.replace(/^(?:in|for|at|the|of)\s+/i, '').replace(/\s+(?:in|for|at|on|the|of)$/i, '').trim();
  s = s.replace(/[,\s]+$/, '').trim();
  if (s.length < 2 || s.length > 60) return null;
  if (/\d/.test(s) || s.split(/\s+/).length > 5) return null;
  if (NOT_A_PLACE.test(s)) return null;
  return s;
}

/** The place a weather question is about ("what's the weather in Ulm tomorow?" -> "Ulm"), or null when none is named. */
export function extractWeatherLocation(text: string): string | null {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  for (const re of [AFTER_WEATHER, BEFORE_WEATHER, NAME_THEN_WEATHER]) {
    const m = re.exec(t);
    // Build 309: a name BEFORE the weather word must be right before it. "bike tyre in winter when temperature is
    // involved" crosses a clause ("when"), so "winter" is not the place the temperature is about (master suite v2:
    // it looked up Winter, Wisconsin).
    if (re === BEFORE_WEATHER && m?.[1] && CLAUSE_END.test(` ${m[1]}`)) continue;
    if (m?.[1]) {
      const place = clean(m[1]);
      if (place) return place;
    }
  }
  return null;
}

/** "compare the weather in Ulm and Munich" / "weather in Ulm vs Paris" -> both places; null when it is not a comparison. */
export function extractWeatherComparison(text: string): { locationA: string; locationB: string } | null {
  const match = text.match(/\bcompare\s+(?:the\s+)?(?:today'?s\s+)?weather\s+(?:between|in|for)?\s+([A-Za-zÀ-ɏ\s.,-]+?)\s+(?:and|vs\.?|versus)\s+([A-Za-zÀ-ɏ\s.,-]+?)(?=[.?!\n]|$)/i)
    || text.match(/\bweather\s+in\s+([A-Za-zÀ-ɏ\s.,-]+?)\s+(?:and|vs\.?|versus)\s+(?:in\s+)?([A-Za-zÀ-ɏ\s.,-]+?)(?=[.?!\n]|$)/i);
  if (match) {
    // "weather in Berlin tomorrow, and should I take an umbrella" is one place plus a question, not a comparison.
    if (/^(?:should|shall|will|would|could|can|do|does|did|is|are|am|i|it|what|how|please|then|also|tell)\b/i.test(match[2].trim())) return null;
    const a = clean(match[1]);
    const b = clean(match[2]);
    if (a && b && a.toLowerCase() !== b.toLowerCase()) {
      return { locationA: a, locationB: b };
    }
  }
  return null;
}
