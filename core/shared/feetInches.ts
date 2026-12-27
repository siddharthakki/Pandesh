/** "5 foot 11" is five feet and eleven inches, 71 inches. The local model made 61 of it (packaged app, 27 Dec 2026), so the sum is given to it. */
const FEET_INCHES = /(?<![\d.,])(\d{1,2})\s*(?:foot|feet|ft\.?|['′’])\s*(?:and\s+)?(\d{1,2}(?:\.\d+)?)(?![\d.,]*\s*(?:cm|m\b|kg|%|°|euro|€|\$|people|years?))\s*(?:inch(?:es)?\b|in\b|["″”]|''|(?=[\s?.!,;)]|$))/giu;

export function feetInchesFact(text: string): string | null {
  const said = new Set<string>();
  for (const m of text.matchAll(FEET_INCHES)) {
    const feet = Number(m[1]); const inches = Number(m[2]);
    if (inches >= 12) continue;
    const all = feet * 12 + inches;
    said.add(`${feet} ft ${inches} in = ${all} inches = ${(Math.round(all * 254) / 100).toFixed(2)} cm`);
  }
  return said.size ? `LENGTHS IN THE MESSAGE, worked out by Pandesh: ${[...said].join('; ')}.` : null;
}
