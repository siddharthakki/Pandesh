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
2. Search twice for the whole, with different words: one list alone leaves things out. Then for each empty cell by the name of the thing and the property. You have ${max} searches, several in one step are fine. A cell stays empty only after a search of its own that found nothing.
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

const FAR_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
/** Signs of a script the person does not use slip into a search now and then ("storage能力 capacity"): they go, the words stay. */
export function plainQuery(query: string, personWrote: string): string {
  if (personWrote.search(FAR_SCRIPT) >= 0) return query;
  const clean = query.replace(FAR_SCRIPT, ' ').replace(/\s+/g, ' ').trim(); return clean.length >= 3 ? clean : query;
}

/** One page that was read, as the research tools write it down: "[S2.1]", its title, its address, its text. */
export interface Page { marker: string; title: string; url: string; text: string }
export function readPages(evidence: string): Page[] {
  const parts = evidence.split(/(?=^\[S\d+(?:\.\d+)?\]\s*\n?\s*Title:)/m).filter((p) => /^\[S\d/.test(p));
  return parts.map((p) => ({ marker: /^\[(S[\d.]+)\]/.exec(p)![1], title: /Title:\s*(.*)/.exec(p)?.[1]?.trim() ?? '', url: /URL:\s*(\S+)/.exec(p)?.[1] ?? '', text: p }));
}

/**
 * Proof in place of an opinion. Asked whether its answer fits, the model found nothing wrong with a dam without pumps (29 Dec 2026). Now it
 * copies the sentence that shows each thing to be of the kind that was asked for, and Core looks whether that sentence stands on a page.
 */
export function proofPrompt(question: string, answer: string, evidence: string): string {
  return `A person asked:\n<<<${question.slice(0, 2_000)}>>>\n\nThis answer was written:\n<<<${answer.slice(0, 6_000)}>>>\n\nThese are the pages that were read:\n<<<${evidence.slice(-90_000)}>>>\n\nCollect the proof, judge nothing:\n1. "kind": what kind of thing was asked for, in one to four words. "words": two to six short stems by which a sentence shows that a thing is of this kind and not only of a similar one (for "electric car": "electric", "battery", "EV"; not "car").\n2. "things": each main thing the answer names, with "quote": one sentence or table row copied word for word from the pages that says of THIS thing that it is of this kind. "" when there is none. Do not make one up.\n3. "others": things of this kind in the pages that are not in the answer although they would come before one of its things (larger, longer, earlier, whatever was asked), each with its "quote" copied the same way and "figure".\nAnswer with JSON only: {"kind": "", "words": [], "things": [{"thing": "", "quote": ""}], "others": [{"thing": "", "quote": "", "figure": ""}]}`;
}

const flat = (t: string): string => t.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The words of a name that tell it from others: "Upper Falkon Dam" is found by "falkon". */
function nameWords(thing: string): string[] { return flat(thing.replace(/\(.*?\)/g, ' ')).split(' ').filter((w) => w.length >= 4 && !/^(?:power|plant|station|tunnel|bridge|dam|hydro|electric|hydroelectric|base|line|company|gmbh|university|museum|castle|lake|river|mount|city|the)$/.test(w)); }

export interface Misfit { wrong: Array<{ thing: string; why: string }>; missing: Array<{ thing: string; why: string }> }

/** The proof held against the pages. Null when the answer of the model cannot be read: then nothing is said. */
export function judgeProof(reply: string, pages: readonly Page[]): Misfit | null {
  const from = reply.indexOf('{'); const to = reply.lastIndexOf('}'); if (from < 0 || to < from || !pages.length) return null;
  let j: Record<string, unknown>; try { j = JSON.parse(reply.slice(from, to + 1)) as Record<string, unknown>; } catch { return null; }
  const kind = String(j.kind ?? '').slice(0, 60); const stems = (Array.isArray(j.words) ? j.words : []).filter((w): w is string => typeof w === 'string').map(flat).filter((w) => w.length >= 2).slice(0, 8);
  if (!kind || !stems.length || !Array.isArray(j.things)) return null;
  const texts = pages.map((p) => ({ ...p, flat: flat(p.text), head: flat(`${p.title} ${p.url}`) }));
  const shows = (t: string) => stems.some((w) => ` ${t}`.includes(` ${w}`) || (w.length >= 5 && t.includes(w)));
  const rows = (v: unknown) => (Array.isArray(v) ? v : []).flatMap((x) => (x && typeof (x as { thing?: unknown }).thing === 'string' ? [{ thing: String((x as { thing: string }).thing).trim().slice(0, 120), quote: String((x as { quote?: unknown }).quote ?? ''), figure: String((x as { figure?: unknown }).figure ?? '').slice(0, 60) }] : [])).filter((x) => x.thing).slice(0, 12);
  /** The quote stands on a page (cut into pieces, for a row of a table), and shows the kind. */
  const stands = (quote: string) => { const q = flat(quote); if (q.length < 12 || !shows(q)) return false; return texts.some((p) => p.flat.includes(q) || (q.length > 60 && p.flat.includes(q.slice(0, 50)) && p.flat.includes(q.slice(-50)))); };
  const wrong: Misfit['wrong'] = [];
  for (const { thing, quote } of rows(j.things)) {
    const names = nameWords(thing); const own = names.length ? texts.filter((p) => names.some((n) => p.head.includes(n))) : [];
    if (own.length && !own.some((p) => shows(p.flat))) wrong.push({ thing, why: `its own page (${own[0].url}) does not say that it is ${kind}${stands(quote) ? '; only a list says so, and lists are often wrong' : ''}` });
    else if (!stands(quote)) wrong.push({ thing, why: `no page that was read says that it is ${kind}` });
  }
  // Proof for less than half of the things: the question was about something else than a kind (a rate, a date), and this look says nothing.
  const named = rows(j.things).length; if (wrong.length * 2 > named) wrong.length = 0;
  const answered = new Set(rows(j.things).flatMap((x) => nameWords(x.thing)));
  const missing = rows(j.others).filter((x) => stands(x.quote) && !nameWords(x.thing).some((n) => answered.has(n))).map((x) => ({ thing: x.thing, why: `a page says that it is ${kind}${x.figure ? `, ${x.figure}` : ''}` }));
  return { wrong: wrong.slice(0, 6), missing: missing.slice(0, 6) };
}
export function misfitNote(m: Misfit, left: number): string {
  const line = (x: { thing: string; why: string }) => `- ${x.thing}: ${x.why}`;
  return `A second look at your answer against the pages found this:\n${[m.wrong.length ? `Not shown to be what was asked for:\n${m.wrong.map(line).join('\n')}` : '', m.missing.length ? `Perhaps missing:\n${m.missing.map(line).join('\n')}` : ''].filter(Boolean).join('\n')}\n\nCheck each with a search by its name and the kind (you have ${left} left), and search once more for the whole with other words: a second list shows what the first left out. Where the look is right, put the answer right and write it anew (and the file again, when there is one). Where your answer was right, keep it. Write only the answer itself, nothing about this check.`;
}
