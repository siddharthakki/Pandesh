import { carriesOwnFigures, withoutPastedData } from './makeIntent';

/**
 * When Core searches the web on its own after the model has answered, and lets it answer again from what was found.
 *
 * That step exists because a model quoted shops and prices from memory. It used to run on one word of the message ("buy", "shopping",
 * "product"), and in 7 of 7 turns of a measured run it replaced a good answer with web text: "Give me a short shopping note" for a
 * recipe became a report on how to write notes (22 Dec 2026). So the answer is looked at too: Core searches when the person asks
 * for what the market offers now, or when the reply quotes a price that came from nobody. The model can always search by itself.
 */

/** The person asks what the market offers now: only a search can answer that. */
const MARKET_QUESTION = new RegExp([
  String.raw`\bcheapest\b`, String.raw`\bwhere\s+(?:can|could|do|should|to)\s+(?:(?:i|we|you)\s+)?(?:\w+\s+)?(?:buy|get|order)\b`,
  String.raw`\b(?:(?:best|current|latest|lowest|today'?s|live)\s+(?:price|deal|offer)s?|good\s+(?:deal|offer)s?\s+(?:on|for)|good\s+(?:deal|offer)s)\b`, String.raw`\b(?:prices?|deals?|offers?|discounts?)\s+(?:of|for|on)\b`,
  String.raw`\bhow\s+much\s+(?:does|do|is|are)\s+(?:an?|the)\s+(?:new\s+)?[^?.!]{2,60}\b(?:cost|now|today)\b`, String.raw`\bcompare\s+(?:the\s+)?prices\b`,
  String.raw`\b(?:find|search|look)\b[^.?!]{0,60}\b(?:to buy|for sale|in stock|deals?|offers?|prices?|retailers?|shops?)\b`,
  // A budget is an amount of money: "for 4 people" and "up to 3 times" are not one.
  String.raw`\b(?:find|recommend|suggest|show)\b[^.?!]{0,60}\b(?:under|below|up to|for|budget of)\s+(?:(?:€|\$|£|eur|usd|gbp)\s?\d|\d[\d.,]*\s?(?:€|\$|£|eur\b|euros?\b|usd\b|dollars?\b|gbp\b|pounds?\b))`,
].join('|'), 'i');
const PRODUCT_WORD = /\b(?:buy|buying|shop|shopping|price|prices|offer|offers|deal|deals|discount|retailers?|product)\b/i;
const MACHINE_FOR_MONEY = /\b(?:under|budget(?:\s+of)?|for|cost)\s+(?:(?:€|\$|£|eur)\s?\d|\d[\d.,]*\s?(?:€|\$|£|eur\b|euros?\b|dollars?\b|pounds?\b))/i;
const MACHINE = /\b(?:machine|appliance|device|gadget|item|hardware)\b/i;

const MONEY = /(?:€|\$|£|\b(?:EUR|USD|GBP|CHF)\b)\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:€|\$|£|(?:EUR|USD|GBP|CHF|euros?|dollars?|pounds?)\b)/gi;
/** "1,299", "1.299,00" and "1299" are one amount. */
function amountOf(text: string): number {
  const n = text.replace(/[^\d.,]/g, '').replace(/[.,]+$/, ''); const cents = /[.,](\d{1,2})$/.exec(n);
  return Number(`${(cents ? n.slice(0, cents.index) : n).replace(/[.,]/g, '')}${cents ? `.${cents[1]}` : ''}`);
}
const amounts = (text: string) => (text.match(MONEY) ?? []).map(amountOf);
/** Every number standing by itself: the person may leave the currency out ("A costs 800"). */
const numbers = (text: string) => new Set((text.match(/(?<![\d.,])\d[\d.,]*/g) ?? []).map(amountOf));

/** Whether the reply names an amount of money that is in none of `sources` (the person's messages, what tools returned). */
export function quotesPriceFromNowhere(reply: string, sources: readonly string[]): boolean {
  const known = numbers(sources.join('\n'));
  return amounts(String(reply ?? '')).some((a) => !known.has(a));
}

/** Whether Core must look for prices before this answer can stand. */
export function needsPriceSearch(message: string, reply: string, sources: readonly string[]): boolean {
  if (carriesOwnFigures(message)) return false;
  const text = withoutPastedData(message);
  if (MARKET_QUESTION.test(text) || (MACHINE_FOR_MONEY.test(text) && MACHINE.test(text))) return true;
  return PRODUCT_WORD.test(text) && quotesPriceFromNowhere(reply, sources);
}
