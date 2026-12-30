/**
 * "Plan three days in Vienna for 600 euro": the plan came in eight seconds with every price from the model's memory. Entrance fees
 * and day passes change each year, and a budget that adds up old numbers is wrong without looking wrong. So the prices that
 * decide the budget are looked up first, and what was not looked up is called an estimate.
 */
const TRIP = /\b(?:trip|travel|itinerary|holidays?|vacation|city\s+break|weekend\s+(?:in|at|away|break|options?|ideas?|by\s+(?:train|car|bus|plane))|getaway|wochenend(?:reise|trip|ausflug)|wochenende\s+(?:in|an|auf|weg|mit)|(?:somewhere|away|irgendwohin|weg)\s+(?:by|with|mit)\s+(?:the\s+|dem\s+|der\s+)?(?:train|car|bus|zug|bahn|auto)|day\s+(?:out|trip)|sightseeing|reise|urlaub|ausflug|städtetrip|(?:\d{1,2}|two|three|four|five|zwei|drei|vier|fünf|a|one|ein(?:en)?)\s+(?:days?|nights?|tage?|nächte?)\s+(?:in|at|around|auf|an)\s+\S)/i;
const PLANNING = /\b(?:plan|itinerary|organi[sz]e|suggest|recommend|budget|cost|costs|how\s+much|afford|cheap\w*|plane?n?|kostet?n?|kosten|vorschlag\w*|günstig\w*|options?|ideas?|ideen?|möglichkeit\w*|where\s+(?:can|could|should)|wohin|give\s+(?:me|us)|gib\s+(?:mir|uns))\b/i;
/** Money must be part of the question: a plan without a budget is ideas, and needs no price list. */
const MONEY = /(?:€|\$|£)\s?\d|\d\s?(?:€|\$|£|euros?\b|eur\b|dollars?\b|usd\b|pounds?\b|gbp\b|chf\b|franken\b)|\b(?:budget|costs?|how\s+much|afford|cheap\w*|prices?|kostet?n?|kosten|günstig\w*|preise?)\b/i;
/** The same words about work, a story, or a bill that is already there. */
const NOT_A_TRIP = /\b(?:repo\w*|code|app|website|page|project|sprint|story|poem|novel|expenses?|expense\s+report|receipts?|invoice|csv|excel|spreadsheet|reisekostenabrechnung|spesen)\b|\.\w{2,5}\b/i;

export function asksForTripCosts(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 600 || NOT_A_TRIP.test(t)) return false;
  return TRIP.test(t) && PLANNING.test(t) && MONEY.test(t);
}

/** What changes the price of a trip: other days, another place, more people, another way to get there, another amount. */
const CHANGES_IT = /\b(?:days?|nights?|later|earlier|longer|shorter|weekends?|instead|cheaper|budget|people|persons?|child\w*|kids?|friends?|train|car|bus|fl(?:y|ight)|hotel|hostel|tage?|nächte?|nacht|später|früher|länger|kürzer|wochenende|stattdessen|günstiger|billiger|personen|kinder|freunde|zug|bahn|auto|january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|märz|mai|juni|juli|oktober|dezember)\b|(?:€|\$|£)\s?\d|\d\s?(?:€|\$|£|euros?\b|eur\b)/i;
/**
 * "A day later, the same budget" right after such a question is that question with other days. The plan was turned round with every price kept from
 * memory, because the short sentence names no trip (27 December 2026).
 */
export function changesTripCosts(text: string, before: string): boolean {
  const t = String(text ?? '').trim();
  return t.length > 0 && t.length <= 200 && !NOT_A_TRIP.test(t) && CHANGES_IT.test(t) && asksForTripCosts(before);
}

export const TRIP_COSTS_FACT = `A TRIP WITH A BUDGET: prices in your memory are old. Before you write the plan, look up the few that decide it with web_research, at most three searches in all: the entrance of the most expensive sights together in one search, and the day or group ticket for local transport. Name the place and the year in the query, never who travels.
In the plan each looked-up price carries its link; every other amount (meals, small things) is marked "estimate". A price you looked for and did not find is an estimate too: say so. Estimate what such a thing really costs there for that many people, never what is left over: when the honest total is above the budget, say by how much and what to leave out. The place to sleep is usually the largest amount: look that up before a sight. Add the total with calculate and compare it with the budget. Say in one line what was looked up and what was not. When a trip already planned here is changed, look up again what the change can make dearer or cheaper (another day: the fare and the night), and say which prices are still the old ones. No opening hours, no "free for children" and no "closed on" unless a page you read says it.`;
