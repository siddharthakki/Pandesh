/**
 * "What's next?", "plan the rest of my day", "we are running late": asked on the way, with everything booked in the calendar.
 * None of these says "calendar", so Pandesh asked back what was meant, looked into an empty folder, or made up a day.
 * They mean the person's own day, and that is looked up first.
 */
const DAY = String.raw`(?:day|morning|afternoon|evening|night|today|tonight|tomorrow|weekend|trip|heute|morgen|abend|nachmittag|vormittag|tag(?:es)?|wochenende|reise)`;
const NEXT = /^(?:(?:so|ok(?:ay)?|and|und|bro|hey|also)[\s,]+)*(?:what(?:'|’)?s|what\s+is|whats|wats|was\s+(?:ist|kommt|steht))\s+(?:(?:up|on)\s+)?(?:(?:the\s+)?next(?:\s+(?:up|stop|for\s+(?:us|me)|on\s+(?:the|our|my)\s+(?:plan|list|trip)))?|(?:als\s+)?nächstes(?:\s+an)?)(?:\s+(?:today|tonight|now|heute|jetzt))?\s*[?!.]*$/i;
const PLAN = new RegExp(String.raw`\b(?:plan|organi[sz]e|plane|planen)\b.{0,30}\b(?:my|our|the\s+rest\s+of|this|mein\w*|unser\w*|den\s+rest)\b.{0,20}\b${DAY}\b|\bhow\s+(?:does|will)\s+(?:my|our)\s+${DAY}\s+look`, 'i');
const LATE = /\b(?:we|i|wir|ich)\s*(?:are|am|will\s+be|(?:'|’)(?:re|m|ll\s+be)|sind|bin|werden?)\s+(?:(?:running|about|probably|already|stuck|etwa|schon|ca\.?)\s+)*(?:(?:\d{1,3}|half\s+an?|an?|one|two|eine?|zwei)\s*(?:min(?:ute[ns]?|s)?|h(?:ours?)?|stunden?)\s+)?(?:late|behind(?:\s+schedule)?|delayed|zu\s+spät|spät\s+dran)\b/i;
const TIME = /\b(?:is\s+there|do\s+(?:we|i)\s+(?:still\s+)?have|have\s+(?:we|i)\s+got|can\s+(?:we|i)\s+(?:still\s+)?make|haben\s+wir|habe\s+ich|schaffen\s+wir|reicht)\b.{0,24}\b(?:enough\s+time|time|zeit|it|es|das)\s+(?:(?:left|still|noch)\s+)?(?:to|for|before|between|until|in|um|für|vor|zwischen|bis|zum|zur|noch)\b/i;
const WHEN = new RegExp(String.raw`\b(?:when|what\s+time|wann)\s+(?:do|must|should|müssen|sollen)\s+(?:(?:we|i|wir|ich)\s+)?(?:(?:have|need)\s+to\s+)?(?:leave|go|be\s+(?:there|at)|set\s+off|check\s+(?:in|out)|los|aufbrechen)|\bwhere\s+(?:do\s+(?:we|i)|are\s+we)\s+(?:have\s+to|need\s+to|supposed\s+to|going|go)\b|\bwhat\s+(?:do|have)\s+(?:we|i)\s+(?:have\s+|got\s+)?(?:planned|on|booked)?\s*(?:for\s+|on\s+)?${DAY}\b|\bwhat(?:'|’)?s\s+(?:on|planned|the\s+plan)(?:\s+for)?\s+${DAY}|\bwas\s+(?:steht|haben\s+wir|habe\s+ich)\s+${DAY}\b`, 'i');
/** "Next stop is the monastery? How to reach it from the museum": the names are short, the addresses are in the calendar. */
export const THE_WAY = /\bnext\s+stop\b|\bhow\s+(?:to|do\s+(?:we|i)|can\s+(?:we|i)|should\s+(?:we|i))\s+(?:best\s+)?(?:reach|get\s+(?:to|there|from|back)|go\s+(?:to|there|from|back))\b|\bhow\s+(?:far|long)\s+(?:is|are|does|do|will)\b.{0,40}\b(?:from|walk|drive|to\s+(?:get|walk|drive|reach)|way|away)\b|\b(?:walking|driving)\s+(?:distance|time)\b|\bdirections?\s+(?:to|from)\b|\bwie\s+(?:komm\w*|gelang\w*)\s+(?:ich|wir|man)\b|\bwie\s+(?:weit|lange)\s+(?:ist|sind|dauert|braucht|brauchen)\b.{0,40}\b(?:von|nach|bis|zu[mr]?|fuß|weg|entfernt)\b/i;
/** The same words about work on the PC. */
const WORK = /\b(?:repo\w*|code|coding|build|deploy\w*|tests?|branch|pull\s+request|commit|app|website|page|project|script|sprint|roadmap|release|bug|function|report|slides?|homework|projekt|bericht|settings?|menu|folders?|files?|windows|level|download\w*|excel|word)\b|\.\w{1,5}\b/i;

/** `before`: what the person wrote before it in this chat. After talk of something else, "what's next?" is about that. */
export function asksAboutTheDay(text: string, before = ''): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 200 || WORK.test(t)) return false;
  if (NEXT.test(t)) return !before.trim() || asksAboutTheDay(before);
  return PLAN.test(t) || LATE.test(t) || TIME.test(t) || WHEN.test(t) || THE_WAY.test(t);
}

export const DAY_FACT = `THE USER'S OWN DAY: this is about what is in their calendar, probably while they are out. Do not ask what they mean and do not answer from nothing: call calendar_list_events for that day first (all accounts), from now to the end of the day for "next", "late" and "the rest". Nothing left today: say so and give the first things of tomorrow, with the date. If the calendar has nothing there, look for bookings in their mail (gmail_search, tickets and reservations of that day) and in personal_overview, and say that you looked.
Then answer short, for a phone, the thing they need now on top:
- Next: what, when, how long until then, where; its "directions" link as a markdown link. Then what follows, one line each.
- The calendar can be older than the ticket. An event with a field "check" says it is not booked: do what the field says before you repeat that. When a ticket has another time than the calendar, the ticket counts: put that first, with both times.
- What is booked is fixed, and a boat, train, tour or entry time does not wait or move along: being late means less time there, or missed. When late or planning, name each booked thing that gets tight or is missed, by how much, and the way out (leave the one before it earlier; call them). Work out times with resolve_time or calculate.
- The way between two places: get_route with both full addresses (the user stands at the event that is on now or was last, unless they say otherwise). Say minutes, metres, the main streets and when to leave, and give its navigation link. Longer than about 25 minutes on foot: also by car. If it does not know the way, say so and give the link.
- When they ask the way to the next stop, also say in one line what must be ready there: entry time, order number, tickets to download.
- A plan keeps every fixed point and fills only the free gaps; what you add is marked as an idea, without made-up opening hours, prices or places.
Times are those of the place where the event is.`;

const NOT_BOOKED = /\b(?:not|nothing|n['’]t)\s+(?:yet\s+)?(?:been\s+)?(?:booked|reserved|bought)\b|\b(?:still\s+)?(?:need|have)\s+to\s+(?:book|buy|reserve)\b|\b(?:book|buy|reserve)\s+(?:online|ahead|tickets?|in\s+advance)\b|\b(?:noch\s+)?nicht\s+(?:gebucht|reserviert|gekauft)\b|\bnoch\s+(?:buchen|reservieren|kaufen)\b/i;
/** An entry written before the booking keeps saying "not booked", and tickets bought later may be for another time. */
export function bookedSinceCheck(summary: unknown, description: unknown): string | null {
  const title = String(summary ?? '').replace(/\s+/g, ' ').trim();
  if (!title || !NOT_BOOKED.test(`${title} ${String(description ?? '').replace(/<[^>]*>/g, ' ')}`)) return null;
  const name = title.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim() || title;
  return `This entry says it is not booked, which may be out of date. Call gmail_search with the one telling name in "${name.slice(0, 60)}" and read the ticket mail before you say it is not booked; the time on the ticket counts.`;
}

/** A link that shows the way from where the phone is. Nothing is sent before the person taps it. */
export function directionsLink(location: string): string | null {
  const place = String(location ?? '').replace(/\s+/g, ' ').trim();
  if (place.length < 3 || /https?:|\bwww\.|\b(?:zoom|teams|google\s+meet|webex|online|phone|call|telefon)\b/i.test(place)) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`;
}
