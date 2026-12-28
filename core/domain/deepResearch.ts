/**
 * Looking something up until it is complete. "The three largest pumped-storage plants with river, power, year and a source for each" stopped
 * after three searches because Core allowed no more (a rule from the time of small windows), named a plant without pumps because it stood in a
 * list of large ones, left two cells empty and asked whether it should search once more (packaged app, 29 Dec 2026).
 */

/** Searches in one turn. A model with a small window has no room for the pages of more than three. */
export function searchesPerTurn(windowTokens: number): number { return windowTokens >= 100_000 ? 12 : 3; }

const FACTS = /(?<!\p{L})(?:sources?|cite|citations?|references?|quellen?|belege?n?|compare|comparison|vergleich\p{L}*|largest|biggest|longest|highest|tallest|oldest|newest|latest|most|top\s+\p{N}+|ranking|größte\p{L}*|längste\p{L}*|höchste\p{L}*|älteste\p{L}*|neueste\p{L}*|meiste\p{L}*|research|recherch\p{L}*|find out|look up|finde\s+heraus)(?!\p{L})/iu;
const SEVERAL = /(?<!\p{L})(?:two|three|four|five|six|seven|eight|nine|ten|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|\p{N}+|each|every|all|both|table|list|report|je(?:weils|de\p{L}*)|alle|beide|tabelle|liste|bericht|compare|comparison|vergleich\p{L}*|research|recherch\p{L}*)(?!\p{L})/iu;
/** Several facts of the world are asked for, not one: a table, a ranking, a comparison, a report with sources. */
export function asksForSeveralFacts(text: string): boolean { return FACTS.test(text) && SEVERAL.test(text); }

export function researchFact(max: number): string {
  return `RESEARCH IN THIS TURN: several facts are asked for. Work until they are complete.
1. For yourself, note every thing and every property that was asked for: each is a cell to fill.
2. Search once for the whole, then for each empty cell by the name of the thing and the property. You have ${max} searches, several in one step are fine. A cell stays empty only after a search of its own that found nothing.
3. Before you name a thing, find the source that says it IS what was asked for (its kind, its place, its time). Standing in a list of similar or large things does not show that. If no source says so, leave it out and look for the next one.
4. When one source has a thing in its list and another has not, or they differ in a figure, search for that thing by its own name (the operator, the maker) and follow the page that is about it. Lists are often wrong. Say in the answer itself what stays disputed. When places are shared, say so.
5. Write the file or the answer once, after the last search. Do not ask whether you should go on searching: do it.`;
}

const GAP = /(?:not (?:stated|given|found|listed|available|specified|confirmed) in (?:the |my |any )?(?:sources?|evidence|results?|pages?)|(?:could|did|was|were)(?: not|n['’]t)(?: be)? (?:able to )?(?:confirm\w*|verif\w*|find|found|determine\w*|establish\w*)|unconfirmed|no source (?:states|gives|found|confirms)|ran out|budget|nicht (?:angegeben|belegt|gefunden|bestätigt|ermittelt)|keine (?:Quelle|Angabe)|konnte (?:ich )?(?:\p{L}+ ){0,6}nicht (?:finden|bestätigen|belegen|ermitteln))/iu;
const OFFER = /(?:want me to|shall i|should i|would you like me to|i can (?:also )?|soll ich|möchtest du,? dass ich)[^.?!\n]{0,120}(?:search|look|research|check|find|confirm|fill|such|recherch|nachschau|prüf|nachseh)[^.?!\n]{0,120}\?/iu;
/** The answer has gaps or offers to go on searching, although it still may. */
export function stoppedEarly(answer: string): boolean { return GAP.test(answer) || OFFER.test(answer); }

export function goOnNote(left: number): string {
  return `Your answer leaves something open or offers to search again, and you still have ${left} searches. Do it now: one search for each open cell, by name. Then write the complete answer anew (and the file again, when there is one), without an offer to search. What no search finds, name in one short sentence.`;
}

/** One look at the finished answer with fresh eyes: is every thing in it what was asked for? */
export function fitPrompt(question: string, answer: string, evidence: string): string {
  return `A person asked:\n<<<${question.slice(0, 2_000)}>>>\n\nThis answer was written:\n<<<${answer.slice(0, 6_000)}>>>\n\nThese are the pages that were read:\n<<<${evidence.slice(-60_000)}>>>\n\nCheck only this: is each thing the answer names really what was asked for (its kind, its place, its time), and does the order or choice hold (is there one in the pages that belongs in the answer and is missing)? A thing counts as shown only when a page says so about that very thing.\nAnswer with JSON only: {"wrong": [{"thing": "name", "why": "one short sentence with what the page says"}], "missing": [{"thing": "name", "why": "one short sentence"}]}. Empty lists when all is right. Do not list a thing because of a detail such as a rounded number.`;
}
export interface Misfit { wrong: Array<{ thing: string; why: string }>; missing: Array<{ thing: string; why: string }> }
export function readMisfit(text: string): Misfit | null {
  const from = text.indexOf('{'); const to = text.lastIndexOf('}'); if (from < 0 || to < from) return null;
  try {
    const j = JSON.parse(text.slice(from, to + 1)) as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? v : []).flatMap((x) => (x && typeof (x as { thing?: unknown }).thing === 'string' && typeof (x as { why?: unknown }).why === 'string' ? [{ thing: String((x as { thing: string }).thing).slice(0, 120), why: String((x as { why: string }).why).slice(0, 300) }] : [])).slice(0, 6);
    return { wrong: list(j.wrong), missing: list(j.missing) };
  } catch { return null; }
}
export function misfitNote(m: Misfit, left: number): string {
  const line = (x: { thing: string; why: string }) => `- ${x.thing}: ${x.why}`;
  return `A second look at your answer against the pages found this:\n${[m.wrong.length ? `Not shown to be what was asked for:\n${m.wrong.map(line).join('\n')}` : '', m.missing.length ? `Perhaps missing:\n${m.missing.map(line).join('\n')}` : ''].filter(Boolean).join('\n')}\n\nCheck each with a search by name (you have ${left} left). Where the look is right, put the answer right and write it anew (and the file again, when there is one). Where your answer was right, keep it. Write only the answer itself, nothing about this check.`;
}
