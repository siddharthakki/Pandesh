/**
 * "City museum tickets", typed at the door: the person means the tickets they HAVE. Pandesh searched the web for prices,
 * while the tickets hung on a mail and the entry time stood in the calendar. So tickets and bookings are looked up in the
 * person's own mail and calendar first; the web is for buying new ones.
 */
const BOOKED_THING = /\b(?:e-?tickets?|tickets?|bookings?|reservations?|vouchers?|boarding\s+pass(?:es)?|itinerar(?:y|ies)|booking\s+(?:number|code)|confirmation\s+(?:number|code|mail|email)|check-?in\s+(?:details?|code|link|instructions?)|qr\s*-?codes?|pnr|buchung(?:en|snummer|sbestätigung)?|reservierung(?:en)?|gutscheine?|bordkarten?|fahrkarten?|eintrittskarten?|flugtickets?)\b/i;
/** About new ones: buying, prices, what is on offer. */
const NEW_ONES = /\b(?:buy|purchase|get\s+(?:me|us)|book\s+(?:me|us|a|an|the|two|three|\d+|tickets?)|reserve\s+(?:me|us|a|an|the)|order|prices?|cost|costs|how\s+much|cheap\w*|available|availability|deals?|discounts?|sell|where\s+can|should\s+(?:i|we)|kaufen|buche?n?|bestell\w*|preise?|kostet?n?|günstig\w*|verfügbar\w*)\b/i;
/** Said of one's own all the same: "how much did our tickets cost". */
const MINE = /\b(?:my|our|mine|ours|mein\w*|unser\w*)\b|\b(?:i|we|ich|wir)\s+(?:have\s+|had\s+|already\s+|habe[n]?\s+)*(?:booked|bought|got|paid|reserved|ordered|gebucht|gekauft|reserviert|bezahlt)\b|\b(?:did|have)\s+(?:i|we)\b|\b(?:i|we)\s+booked\b/i;
/** Tickets of an issue tracker, or code about them. */
const NOT_A_TRIP = /\b(?:jira|github|support\s+tickets?|issue\s+tracker|help\s*desk|zendesk|servicenow|sprint|backlog|component|function|endpoint|database|app|website|page|script)\b|\.\w{1,5}\b/i;

export function asksForOwnBooking(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t || t.length > 240 || !BOOKED_THING.test(t) || NOT_A_TRIP.test(t)) return false;
  return MINE.test(t) || !NEW_ONES.test(t);
}

export const OWN_BOOKING_FACT = `THE USER'S OWN TICKETS OR BOOKING: they most likely mean what they already have, not new ones, and may be standing at the door. Look in their mail and calendar before anything else, and do not search the web unless both have nothing:
1. gmail_search with the ONE telling name of the place or company (no other words, all accounts), and the calendar around today.
2. gmail_read_thread of the mail that carries the tickets (the purchase confirmation with an attachment, not advertising or a mail asking to confirm an address).
3. gmail_show_attachment for the file with the tickets (not the invoice), so that they open with one tap.
Then answer short, for a phone: day and entry time at the place where it is, and how long until then if it is today; the address; how many tickets and for whom; the booking number; the line that opens the ticket file; and the link of that mail (field "link") as a markdown link. If the calendar and the ticket differ, the ticket counts: say so. Asked for a plan of the day: the ticket times are fixed and everything else goes around them, with the time a ticket demands before its entry. Times of trains and buses that are on no ticket come from the calendar or from memory: move them when the tickets require it, never call a moved one "as planned", and look them up with web_research or say that they are not checked. Something else booked the same day after it: one line. Nothing found: say where you looked, then offer to search the web.`;
