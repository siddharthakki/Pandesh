/**
 * Recurring payments, worked out from dates and amounts and not from a model's impression.
 *
 * The question "which recurring payments do I have" got a different answer each time: each run made up its own search
 * words, read one mailbox and once only a single month, in which nothing can repeat. Here the same mails always give the same list:
 * one payment = one receiver, one day, one amount; a rhythm is seen when three or more payments keep it, or stated when the mail names it.
 * Pure and local. It reads mails (`readPaymentMail`) and lines of a bank statement (`paymentsOfStatement`) into the same notes.
 */
import { counterpartyKey, counterpartyName, extractAmount, findDates } from './obligationExtraction';

export type Every = 'week' | '2 weeks' | 'month' | '2 months' | 'quarter' | 'half-year' | 'year';
type NoteKind = 'paid' | 'due' | 'cancelled' | 'failed' | 'stated';

export interface PaymentNote {
  who: string; key: string;
  /** The day of the mail or of the booking, YYYY-MM-DD. */
  on: string;
  cents: number | null; currency: string;
  /** The rhythm the text itself names. */
  every: Every | null;
  kind: NoteKind;
  /** Money put aside (a savings plan), not spent. */
  saving: boolean;
  /** The mail speaks of an agreement (rent, contribution, instalment of a supplier): it runs on without a mail for every payment. */
  agreed: boolean;
  /** Gmail message id, or the line of the statement. */
  ref: string; account: string; subject: string;
}

export interface PaymentMail { id: string; from: string; subject: string; text: string; on: string; account: string }

const PERIODS: ReadonlyArray<{ every: Every; days: number; slack: number; months: number }> = [
  { every: 'week', days: 7, slack: 1, months: 0 }, { every: '2 weeks', days: 14, slack: 2, months: 0 },
  { every: 'month', days: 30.4, slack: 6, months: 1 }, { every: '2 months', days: 60.9, slack: 7, months: 2 },
  { every: 'quarter', days: 91.3, slack: 10, months: 3 }, { every: 'half-year', days: 182.6, slack: 14, months: 6 },
  { every: 'year', days: 365.2, slack: 18, months: 12 },
];
const PER_MONTH: Record<Every, number> = { week: 52 / 12, '2 weeks': 26 / 12, month: 1, '2 months': 1 / 2, quarter: 1 / 3, 'half-year': 1 / 6, year: 1 / 12 };
export const EVERY_WORD: Record<Every, string> = { week: 'weekly', '2 weeks': 'every 2 weeks', month: 'monthly', '2 months': 'every 2 months', quarter: 'every quarter', 'half-year': 'every half-year', year: 'yearly' };

const day = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** The same day one period later; 31 January plus a month is the last day of February. */
export function nextDate(from: string, every: Every): string {
  const p = PERIODS.find((x) => x.every === every)!;
  if (!p.months) return iso(day(from) + p.days);
  const [y, m, d] = from.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + p.months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + p.months, Math.min(d, last))).toISOString().slice(0, 10);
}

// ───────────────────────────── reading one mail ─────────────────────────────

/** Services that collect for someone else: the receiver is named in the mail, not in the sender. */
const COLLECTORS = /(?:paypal|stripe|link\.com|klarna|googleplay|google play|payments\.google|apple\.com|itunes|paddle|fastspring|lemonsqueezy|gumroad|mollie|adyen|digistore|sumup|billbee|amazon payments|pay\.amazon)/i;
const COLLECTOR_NAME = /^(?:paypal|stripe|link|klarna|google(?: play)?|apple|itunes(?: store)?|paddle(?:\.com)?|fastspring|lemon ?squeezy|gumroad|mollie|adyen|digistore24|sumup|service|info|noreply|no-reply|receipts?)$/i;
const RECEIVER = [
  /(?:ihr einkauf bei|einkauf bei)\s+([^,.|\n]{2,40})/i,
  /(?:you(?:'ve| have)? (?:sent|paid|authori[sz]ed)|sie haben)\s[^\n]{0,40}?\b(?:to|an)\s+([^\n.,(]{2,40}?)(?:\s+(?:gesendet|gezahlt|autorisiert|bezahlt|on|am)\b|[.,(\n]|$)/i,
  /(?:receipt|invoice|payment|beleg|quittung|rechnung|zahlung|abonnement|subscription)(?:\s+(?:for|für|your|ihre|deine|payment|zahlung|receipt|subscription)){0,4}\s+(?:from|to|von|an|bei|at|with)\s+([^\n#,(|[]{2,40}?)(?:\s+(?:is|was|ist|wurde|on|am|for|über)\b|\s*[#,(|[\n]|\.\s|\.?$)/i,
];

const REFUND = /\b(?:refund(?:ed)?|r[üu]ckerstattung|erstattung|gutschrift|cashback|credit note)\b/i;
/** A purchase paid in parts: the last part is paid. */
const PAID_OFF = /(?:payments? (?:are |is )?complete|(?:payment )?plan (?:is |has been )?(?:complete|finished|paid off)|remaining balance:?\s*(?:€|\$|£)?\s*0(?:[.,]00)?(?![\d.,]*[1-9])|vollst[äa]ndig (?:ab)?bezahlt|letzte rate)/i;
/** What was paid now, when the mail also names the order total: a part of 120 out of 480 euros was read as 480 a month. */
const PAID_NOW = /(?:amount paid|you paid|paid today|gezahlter betrag|bezahlter betrag|diese rate|this (?:payment|instal+ment)|instal+ment amount|ratenbetrag|monatsrate)[^\d€$£₹\n]{0,20}(?:€|\$|£|₹)?\s?\d/i;
const FAILED = /(?:payment[^.\n]{0,40}(?:unsuccessful|failed|declined|did(?:n't| not) go through)|(?:couldn't|could not|unable to) (?:process|charge|collect)|zahlung[^.\n]{0,40}(?:fehlgeschlagen|nicht (?:erfolgreich|m[öo]glich|ausgef[üu]hrt))|lastschrift[^.\n]{0,40}(?:zur[üu]ckgegeben|nicht eingel[öo]st))/i;
const CANCELLED = /(?:k[üu]ndigungsbest[äa]tigung|best[äa]tigen (?:dir |ihnen |hiermit )?(?:die|deine|ihre) k[üu]ndigung|cancell?ation (?:is )?confirm|(?:subscription|membership|contract|plan|abo(?:nnement)?|mitgliedschaft|vertrag)[^.\n]{0,30}\b(?:has been|was|is now|have been|wurde|ist)\b[^.\n]{0,25}\b(?:cancell?ed|ended|gek[üu]ndigt|beendet)|you(?:'ve| have) cancell?ed)/i;
const PAID = /(?:payment (?:received|confirmed|successful|receipt|confirmation)|zahlung(?:seingang)?\s(?:\S+\s){0,2}(?:erhalten|best[äa]tigt|eingegangen)|zahlungsbest[äa]tigung|(?:vielen )?dank f[üu]r (?:ihre|deine) zahlung|thank you for your (?:payment|purchase|subscription)|thanks for (?:subscribing|your payment|your purchase)|(?:wurde|ist|wird)\s[^.\n]{0,60}(?:abgebucht|bezahlt|beglichen|eingezogen)|\breceipt\b|\bquittung\b|\bbeleg\b|your payment of|you(?:'ve| have)? (?:sent|paid)|amount paid|has been (?:debited|charged)|(?:is|was) (?:debited|charged)|\bdebited\b|auto-?debit)/i;
const DUE = /(?:\brechnung(?:snummer)?\b|\binvoice\b|\byour bill\b|bill is ready|beitragsrechnung|abrechnung|lastschrift|direct debit|f[äa]llig (?:am|bis|zum)|payment due|amount due|due (?:date|on)|zahlbar bis|will be (?:charged|debited|renewed)|renews? (?:on|automatically)|verl[äa]ngert sich|n[äa]chste (?:abbuchung|zahlung)|next (?:billing|payment))/i;
/**
 * A rhythm by agreement, without a payment in the mail: rent, a contribution, a standing order. In a large mailbox looser words
 * ("contract", "membership") made such lines out of newsletters and job offers, so the word must stand next to the money.
 */
const AGREED = /(?:\bmiete\b|kaltmiete|warmmiete|\brent\b|mitgliedsbeitrag|monatsbeitrag|jahresbeitrag|versicherungsbeitrag|\bbeitrag\b|contribution|dauerauftrag|standing (?:order|instruction)|recurring (?:payment|deposit)|\bemi\b|lastschrift|abschlag)/i;
const LETTER = /(?:\bmiete\b|\brent\b|mietvertrag|mieterh[öo]hung|beitrag|contribution|dauerauftrag|standing (?:order|instruction)|recurring (?:payment|deposit)|\bemi\b|lastschrift|abschlag)/i;
const OFFER = /(?:\d\s?% (?:off|rabatt|discount|auf)|\brabatt\b|\bsale\b|\bdeals?\b|angebot|special offer|limited time|jetzt sichern|free trial|gratis testen|upgrade (?:now|to|today)|save up to|black friday|cyber)/i;
const NEWSLETTER = /(?:unsubscribe|abbestellen|newsletter|im browser (?:ansehen|anzeigen)|view (?:this email )?in (?:your )?browser)/i;
const SAVING = /(?:recurring deposit|\brd (?:account|a\/c|instal)|sparplan|savings? plan|\bsip\b|fondssparen)/i;

const EVERY_TEXT: ReadonlyArray<readonly [Every, string]> = [
  ['quarter', String.raw`viertelj[äa]hrlich\w*|quartalsweise|pro quartal|quarterly|per quarter|every (?:3|three) months`],
  ['half-year', String.raw`halbj[äa]hrlich\w*|half-?yearly|semi-?annual(?:ly)?|every (?:6|six) months`],
  ['2 months', String.raw`every (?:2|two) months|alle (?:2|zwei) monate`],
  ['month', String.raw`monatlich\w*|(?:pro|im|je|/)\s?monat\b|monats(?:beitrag|miete|abo|rate)\w*|monthly|per month|(?:/|a |each |every )\s?mo(?:nth)?\b`],
  ['year', String.raw`j[äa]hrlich\w*|(?:pro|im|je|/)\s?jahr\b|jahres(?:beitrag|abo|geb[üu]hr|plan)\w*|annual(?:ly)?|yearly|per (?:year|annum)|(?:/|a |each |every )\s?(?:yr|year)\b`],
  ['week', String.raw`w[öo]chentlich\w*|weekly|per week`],
];
const MONEY = String.raw`(?:€|\$|£|₹|\b(?:EUR|USD|GBP|CHF|INR)\b|\bRs\.?)`;

/** The rhythm a text names for its amount: next to the money ("809 € monatlich"), or as the name of the plan ("Pro annual plan"). */
export function statedRhythm(text: string): Every | null {
  let best: { every: Every; distance: number } | null = null;
  const money = [...text.matchAll(new RegExp(MONEY, 'gi'))].map((m) => m.index ?? 0);
  for (const [every, words] of EVERY_TEXT) {
    for (const m of text.matchAll(new RegExp(words, 'gi'))) {
      const at = m.index ?? 0;
      const near = Math.min(...money.map((x) => Math.abs(x - at)), 9_999);
      const named = /^\s*(?:plan|subscription|abo|membership|tarif|beitrag|miete|rent|fee|premium|payment|instal)/i.test(text.slice(at + m[0].length, at + m[0].length + 16));
      const distance = named ? Math.min(near, 40) : near;
      if (distance <= 60 && (!best || distance < best.distance)) best = { every, distance };
    }
  }
  return best?.every ?? null;
}

/** True when an amount of money stands within 90 characters of one of the words. */
function amountStandsBy(text: string, words: RegExp): boolean {
  const at = [...text.matchAll(new RegExp(words.source, 'gi'))].map((m) => m.index ?? 0);
  return [...text.matchAll(new RegExp(MONEY, 'gi'))].some((m) => at.some((x) => Math.abs(x - (m.index ?? 0)) <= 90));
}

/** Text of an HTML mail, without style sheets and tags. */
export const plainMail = (html: string) => html.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<(?:br|\/p|\/tr|\/div|\/h\d)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&euro;/g, '€').replace(/[\u200b-\u200f\u00ad\u034f\ufeff]/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

/** An alert of a bank names the receiver after the debit; without it every payment of the account would be one group. */
const BANK = /\b(?:bank|sparkasse|hdfc|icici|sbi|kotak|axis|n26|volksbank|comdirect|dkb|ing)\b/i;
const DEBITED_TO = /\b(?:debited|debit|spent|paid|transferred|abgebucht)\b[^\n]{0,140}?\b(?:towards|to|at|for|an|info:)\s+(?:vpa\s+|your\s+|the\s+)?([A-Za-z][^\n.,|]{2,40}?)(?:\s+(?:on|dated|via|from|ref|has|is|am)\b|[.,|\n]|$)/i;

/** "Aug 27" and "Payments" were taken for the name of a company. */
const NO_NAME = /^(?:\d|(?:jan|feb|m[äa]r|apr|ma[iy]|jun|jul|aug|sep|okt|oct|nov|de[cz])[a-zäé]*\.?\s+\d|(?:payments?|order|bestellung|invoice|rechnung|receipt|google play order|you|your|us|uns|sie|ihnen|the|our)\b)/i;
/** The line of a store receipt that names what was bought: "Item Price YouTube Premium (YouTube) €10.99/month". */
const STORE_ITEM = /\b(?:item|artikel)\s+(?:price|preis)\s+([^\n€$£\d][^\n€$£]{2,58}?)\s*(?:€|\$|£|\d+[.,]\d)/i;

function receiver(from: string, subject: string, text: string): string {
  const sender = counterpartyName(from, subject).replace(/\s*\{[^}]*\}?/g, '').trim() || 'Unknown';
  if (BANK.test(from)) {
    const to = DEBITED_TO.exec(text.slice(0, 1_500))?.[1]?.trim();
    return to && !NO_NAME.test(to) && !/^(?:said|you|account|a\/c|avoid|know|report|block)\b/i.test(to) ? `${sender}: ${to}`.slice(0, 60) : sender;
  }
  const item = COLLECTORS.test(from) ? STORE_ITEM.exec(text.slice(0, 3_000))?.[1]?.replace(/\s+/g, ' ').trim() : undefined;
  if (item) return `${sender}: ${item}`.slice(0, 60);
  if (!COLLECTORS.test(from) && !COLLECTOR_NAME.test(sender)) return sender;
  // Stripe and Paddle put the name of the shop in front of their own address.
  if (!COLLECTOR_NAME.test(sender) && !COLLECTORS.test(sender)) return sender;
  for (const part of [subject, text.slice(0, 1_500)]) for (const re of RECEIVER) {
    const name = re.exec(part)?.[1]?.trim();
    if (name && !COLLECTOR_NAME.test(name) && !NO_NAME.test(name)) return counterpartyName(`"${name}" <x@x>`, name);
  }
  return sender;
}

/** One mail as a payment note, or null when it says nothing about a payment that is made, due, stopped or agreed. */
export function readPaymentMail(mail: PaymentMail): PaymentNote | null {
  const text = `${mail.subject}\n${mail.text}`.slice(0, 12_000);
  const top = `${mail.subject}\n${mail.text.slice(0, 900)}`;
  if (REFUND.test(mail.subject)) return null;
  const now = PAID_NOW.exec(text);
  const amount = (now ? extractAmount(text.slice(now.index, now.index + 80)) : null) ?? extractAmount(text);
  const every = statedRhythm(text);
  const base = { on: mail.on, cents: amount?.cents ?? null, currency: amount?.currency ?? 'EUR', every, saving: SAVING.test(top), agreed: LETTER.test(top) && amountStandsBy(text, AGREED), ref: mail.id, account: mail.account, subject: mail.subject.slice(0, 120) };
  const named = (kind: NoteKind): PaymentNote => {
    let who = receiver(mail.from, mail.subject, mail.text);
    if (base.saving && !/deposit|spar|sip/i.test(who)) who = `${who} savings plan`;
    return { ...base, who, key: counterpartyKey(who), kind };
  };
  if (CANCELLED.test(top) || PAID_OFF.test(top)) return named('cancelled');
  if (FAILED.test(top)) return named('failed');
  if (OFFER.test(mail.subject)) return null;
  // The amount may be in the PDF only: a receipt or an invoice by its subject still counts for the rhythm.
  if (!amount) return PAID.test(mail.subject) ? named('paid') : DUE.test(mail.subject) ? named('due') : null;
  if (PAID.test(top)) return named('paid');
  if (DUE.test(mail.subject) || (DUE.test(top) && amountStandsBy(text, DUE))) return named('due');
  if (!every || OFFER.test(top) || NEWSLETTER.test(text) || !LETTER.test(mail.subject + mail.text.slice(0, 900))) return null;
  return amountStandsBy(text, AGREED) ? named('stated') : null;
}

/** Lines of a bank statement as payment notes. */
export function paymentsOfStatement(rows: ReadonlyArray<{ date: string; who: string; what: string; cents: number }>, name: string): PaymentNote[] {
  return rows.flatMap((r, i) => {
    const on = findDates(r.date)[0]?.date; if (!on) return [];
    const who = receiver(r.who || r.what, r.what, r.what) || r.what.slice(0, 40);
    return [{ who, key: counterpartyKey(who), on, cents: r.cents, currency: 'EUR', every: null, kind: 'paid' as const, saving: SAVING.test(r.what), agreed: false, ref: `line ${i + 1}`, account: name, subject: r.what.slice(0, 120) }];
  });
}

// ───────────────────────────── finding the rhythm ─────────────────────────────

/** A sender that collects for others. Two funds of one bank account with the same instalment are two payments, not one told twice. */
const collects = (who: string) => /\b(?:paypal|google|apple|itunes|stripe|klarna|amazon pay)/i.test(who);
/** Most payments of the shorter list have one of the other within two days. */
const sameDays = (a: RecurringPayment, b: RecurringPayment) => {
  const [few, many] = a.days.length <= b.days.length ? [a.days, b.days] : [b.days, a.days];
  return few.filter((d) => many.some((m) => Math.abs(day(m) - day(d)) <= 2)).length >= few.length * 0.7;
};

export interface RecurringPayment {
  who: string; every: Every; cents: number | null; currency: string;
  /** seen: three or more payments keep the rhythm. stated: a receipt or bill names it. named: only a letter names it, no payment was found. maybe: only two payments. */
  basis: 'seen' | 'stated' | 'named' | 'maybe';
  state: 'running' | 'cancelled' | 'failed' | 'quiet';
  times: number; first: string; last: string; next: string;
  /** What it cost before the amount changed. */
  before: { cents: number; until: string } | null;
  varies: { from: number; to: number } | null;
  saving: boolean; account: string; refs: string[];
  /** The days of the payments. */
  days: string[];
  /** Another sender that reported the same payments. */
  also?: string[];
  /** Month (YYYY-MM) -> cents, from the payments that were found. */
  months: Record<string, number>;
}

interface Paid { on: string; cents: number | null; refs: string[]; every: Every | null }

const near = (a: number, b: number, part: number) => Math.abs(a - b) <= Math.max(a, b) * part;

/** An invoice and its receipt are one payment: same amount within twelve days, or a mail without an amount next to one. */
function onePaymentEach(notes: PaymentNote[]): Paid[] {
  const out: Paid[] = [];
  for (const n of [...notes].sort((a, b) => a.on.localeCompare(b.on))) {
    const same = [...out].reverse().find((p) => day(n.on) - day(p.on) <= 12 && (p.cents === null || n.cents === null || p.cents === n.cents));
    if (same) { same.cents ??= n.cents; same.refs.push(n.ref); same.every = n.every ?? same.every; } else out.push({ on: n.on, cents: n.cents, refs: [n.ref], every: n.every });
  }
  return out;
}

/** The rhythm three or more days keep. A missing month does not break it; a third of odd gaps does. */
export function rhythmOf(days: readonly string[]): Every | null {
  if (days.length < 3) return null;
  const gaps = days.slice(1).map((d, i) => day(d) - day(days[i]));
  let best: { every: Every; fit: number; single: number } | null = null;
  for (const p of PERIODS) {
    let fit = 0; let single = 0;
    for (const g of gaps) {
      const k = Math.max(1, Math.round(g / p.days));
      if (k <= (p.months ? 3 : 1) && Math.abs(g - k * p.days) <= p.slack) { fit++; if (k === 1) single++; }
    }
    if (single * 2 > gaps.length && fit / gaps.length >= 0.7 && (!best || single > best.single)) best = { every: p.every, fit, single };
  }
  return best?.every ?? null;
}

interface Series { every: Every; basis: RecurringPayment['basis']; paid: Paid[] }

function seriesOf(paid: Paid[]): Series[] {
  const amounts = [...new Set(paid.flatMap((p) => (p.cents === null ? [] : [p.cents])))];
  const found: Series[] = [];
  for (const cents of amounts) {
    const same = paid.filter((p) => p.cents === cents);
    const every = rhythmOf(same.map((p) => p.on));
    if (every) found.push({ every, basis: 'seen', paid: same });
  }
  // The price changed: the same rhythm before and after, one behind the other.
  found.sort((a, b) => a.paid[0].on.localeCompare(b.paid[0].on));
  for (let i = 0; i + 1 < found.length; i++) {
    const [a, b] = [found[i], found[i + 1]];
    if (a.every === b.every && a.paid[a.paid.length - 1].on < b.paid[0].on) { found.splice(i, 2, { ...b, paid: [...a.paid, ...b.paid] }); i--; }
  }
  if (found.length === 1) {
    // A last payment at a new price belongs to it too when it comes in time.
    const s = found[0]; const lastOn = s.paid[s.paid.length - 1].on;
    const later = paid.filter((p) => p.on > lastOn); const earlier = paid.filter((p) => p.on < s.paid[0].on);
    const whole = [...earlier, ...s.paid, ...later];
    if (whole.length > s.paid.length && rhythmOf(whole.map((p) => p.on)) === s.every) s.paid = whole;
  }
  if (found.length) return found;
  const every = rhythmOf(paid.map((p) => p.on));
  const known = paid.flatMap((p) => (p.cents === null ? [] : [p.cents]));
  if (every && every !== 'week' && every !== '2 weeks' && (!known.length || Math.max(...known) <= Math.min(...known) * 3)) return [{ every, basis: 'seen', paid }];
  const says = [...paid].reverse().find((p) => p.every);
  if (says) return [{ every: says.every!, basis: 'stated', paid: paid.filter((p) => p.every || p.cents === says.cents) }];
  for (let i = paid.length - 1; i > 0; i--) for (let j = i - 1; j >= 0; j--) {
    const [a, b] = [paid[j], paid[i]];
    // Two purchases half a year or two months apart happen by themselves; a month, a quarter and a year are how people are billed.
    const p = PERIODS.find((x) => (x.every === 'month' || x.every === 'quarter' || x.every === 'year') && Math.abs(day(b.on) - day(a.on) - x.days) <= x.slack);
    if (p && a.cents !== null && b.cents !== null && near(a.cents, b.cents, 0.02)) return [{ every: p.every, basis: 'maybe', paid: [a, b] }];
  }
  return [];
}

/** perMonth: what is seen or stated. withNamed: the same plus what only a letter names. */
export interface RecurringResult { items: RecurringPayment[]; totals: Array<{ currency: string; perMonth: number; perYear: number; items: number; withNamed: number }> }

export function recurringPayments(notes: readonly PaymentNote[], today: string): RecurringResult {
  const groups = new Map<string, PaymentNote[]>();
  for (const n of notes) { const k = `${n.key}|${n.currency}`; const g = groups.get(k); if (g) g.push(n); else groups.set(k, [n]); }
  const endings = (key: string, kind: NoteKind) => notes.filter((n) => n.key === key && n.kind === kind).map((n) => n.on).sort().pop() ?? null;
  const items: RecurringPayment[] = [];
  for (const group of groups.values()) {
    const payments = group.filter((n) => n.kind === 'paid' || n.kind === 'due');
    const agreed = group.filter((n) => n.kind === 'stated');
    let series = seriesOf(onePaymentEach(payments));
    // The newest letter counts for the rhythm too, by its date and not by the order in which the mails were read.
    if (!series.length && agreed.length) series = [{ every: [...agreed].sort((a, b) => a.on.localeCompare(b.on)).at(-1)!.every!, basis: 'named', paid: onePaymentEach(agreed) }];
    const cancelled = endings(group[0].key, 'cancelled'); const failed = endings(group[0].key, 'failed');
    for (const s of series) {
      const lastPaid = s.paid[s.paid.length - 1]; const last = lastPaid.on;
      const known = s.paid.flatMap((p) => (p.cents === null ? [] : [{ on: p.on, cents: p.cents }]));
      const now = known.length ? known[known.length - 1].cents : null;
      const other = [...known].reverse().find((k) => k.cents !== now) ?? null;
      const kinds = new Set(known.map((k) => k.cents)).size;
      const period = PERIODS.find((p) => p.every === s.every)!;
      const state = cancelled && day(cancelled) >= day(last) - 3 ? 'cancelled' : failed && failed >= last ? 'failed'
        : s.basis === 'seen' && day(today) - day(last) > period.days * 1.6 ? 'quiet' : 'running';
      // One bill that names a rhythm, and then nothing for months: an agreement (electricity) runs on, a subscription would have sent a receipt.
      const stale = s.basis === 'stated' && period.months > 0 && period.months < 12 && day(today) - day(last) > period.days * 2.5;
      const byLetter = stale && group.some((n) => n.agreed);
      const months: Record<string, number> = {};
      for (const k of known) months[k.on.slice(0, 7)] = (months[k.on.slice(0, 7)] ?? 0) + k.cents;
      let next = nextDate(last, s.every);
      for (let i = 0; i < 60 && next < today && state === 'running'; i++) next = nextDate(next, s.every);
      items.push({
        who: group[group.length - 1].who, every: s.every, cents: now, currency: group[0].currency, basis: byLetter ? 'named' : s.basis, state: stale && !byLetter && state === 'running' ? 'quiet' : state, times: s.paid.length, first: s.paid[0].on, last, next,
        before: kinds === 2 && other ? { cents: other.cents, until: other.on } : null,
        varies: kinds > 2 ? { from: Math.min(...known.map((k) => k.cents)), to: Math.max(...known.map((k) => k.cents)) } : null,
        saving: group.some((n) => n.saving), account: group[group.length - 1].account, refs: lastPaid.refs.slice(-2), months, days: s.paid.map((p) => p.on),
      });
    }
  }
  // One receiver with a plan in two currencies is one plan: the price list next to it is no second payment.
  for (const i of items) if (i.basis === 'stated' && items.some((o) => o !== i && counterpartyKey(o.who) === counterpartyKey(i.who) && o.currency !== i.currency && (o.basis === 'seen' || o.basis === 'stated') && (o.last > i.last || (o.last === i.last && o.currency === 'EUR')))) i.basis = 'maybe';
  // The shop and the service that collects both write: PayPal says "Google", Google says "YouTube". Same amount, same rhythm, same days = one payment.
  for (let i = 0; i < items.length; i++) for (let j = items.length - 1; j > i; j--) {
    const [a, b] = [items[i], items[j]];
    if (a.cents === null || a.cents !== b.cents || a.currency !== b.currency || a.every !== b.every || !sameDays(a, b) || (a.account === b.account && !collects(a.who) && !collects(b.who))) continue;
    if (a.times < b.times) items[i] = b;
    items[i].also = [...(items[i].also ?? []), a.times < b.times ? a.who : b.who];
    items.splice(j, 1);
  }
  items.sort((a, b) => (b.cents ?? 0) * PER_MONTH[b.every] - (a.cents ?? 0) * PER_MONTH[a.every] || a.who.localeCompare(b.who));
  const sums = new Map<string, { exact: number; items: number; named: number }>();
  for (const i of items) if (i.state === 'running' && i.basis !== 'maybe' && !i.saving && i.cents !== null) {
    const s = sums.get(i.currency) ?? { exact: 0, items: 0, named: 0 };
    if (i.basis === 'named') s.named += i.cents * PER_MONTH[i.every]; else { s.exact += i.cents * PER_MONTH[i.every]; s.items++; }
    sums.set(i.currency, s);
  }
  return { items, totals: [...sums].map(([currency, s]) => ({ currency, perMonth: Math.round(s.exact), perYear: Math.round(s.exact * 12), items: s.items, withNamed: Math.round(s.exact + s.named) })) };
}

// ───────────────────────────── as the model reads it ─────────────────────────────

const money = (cents: number | null, currency: string) => (cents === null ? 'amount not in the mail' : `${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`);

export function recurringText(result: RecurringResult, options: { source: string; coverage: string; monthTable?: boolean; statement?: boolean; severalAccounts?: boolean }): string {
  const line = (i: RecurringPayment) => [
    i.who, i.varies ? `last ${money(i.cents, i.currency)}, between ${money(i.varies.from, i.currency)} and ${money(i.varies.to, i.currency)}` : money(i.cents, i.currency), EVERY_WORD[i.every],
    i.state === 'running' ? `last ${i.last}, next about ${i.next}` : `last ${i.last}`,
    i.basis === 'named' ? 'named in a letter' : i.basis === 'stated' ? 'the bill or receipt names the rhythm' : `${i.times} payments found since ${i.first}`,
    ...(i.before ? [`before: ${money(i.before.cents, i.currency)} until ${i.before.until}`] : []),
    ...(i.also ? [`also reported by ${i.also.join(', ')}`] : []), ...(i.saving ? ['savings, not in the total'] : []), ...(options.severalAccounts ? [i.account] : []), `source ${i.refs.join(', ')}`,
  ].join(' | ');
  const part = (title: string, rows: RecurringPayment[]) => (rows.length ? [`\n${title}`, ...rows.map((r) => `- ${line(r)}`)] : []);
  const { items } = result;
  const running = items.filter((i) => i.state === 'running' && (i.basis === 'seen' || i.basis === 'stated'));
  const out = [
    `Recurring payments from ${options.source}. Worked out by Pandesh from dates and amounts, the same way every time: report these lines and sums, do not add up yourself and do not add a payment from another search as recurring.`,
    ...part('RUNNING', running),
    ...part('NAMED IN A LETTER, no payment mail found (often the rent; the newest letter counts)', items.filter((i) => i.state === 'running' && i.basis === 'named')),
    ...part('MAYBE (too little to be sure: say so)', items.filter((i) => i.state === 'running' && i.basis === 'maybe' && i.next >= i.last).slice(0, 8)),
    ...part('LAST PAYMENT FAILED', items.filter((i) => i.state === 'failed')),
    ...part('QUIET (a payment should have come and was not found: ended, or without a mail)', items.filter((i) => i.state === 'quiet')),
    ...part('CANCELLED OR PAID OFF', items.filter((i) => i.state === 'cancelled')),
    ...(items.length ? [] : ['\nNo payment that repeats was found.']),
    ...(result.totals.length ? [`\nTOTAL of RUNNING, savings NOT counted: ${result.totals.map((t) => `${money(t.perMonth, t.currency)} a month (${money(t.perYear, t.currency)} a year, ${t.items} payments; yearly ones spread over twelve months)${t.withNamed !== t.perMonth ? `, with those named in a letter ${money(t.withNamed, t.currency)} a month` : ''}`).join('; ')}.`] : []),
  ];
  if (options.monthTable && items.length) {
    const months = [...new Set(items.flatMap((i) => Object.keys(i.months)))].sort().slice(-13);
    out.push(`\nMONTH TABLE (amounts found per month, empty = no payment found; use it as it is for a table or an Excel file, and take a month’s sum from the TOTAL line, never from your head)\nPayment;Currency;${months.join(';')}`,
      ...items.map((i) => `${i.who.replace(/;/g, ',')};${i.currency};${months.map((m) => (i.months[m] === undefined ? '' : (i.months[m] / 100).toFixed(2))).join(';')}`),
      // The sums come ready: asked for a table, the model added a month up in its head and was wrong.
      ...[...new Set(items.filter((i) => !i.saving).map((i) => i.currency))].map((currency) => `TOTAL found, without savings;${currency};${months.map((m) => (items.filter((i) => i.currency === currency && !i.saving).reduce((sum, i) => sum + (i.months[m] ?? 0), 0) / 100).toFixed(2)).join(';')}`));
  }
  out.push(`\nCOVERAGE: ${options.coverage}`);
  if (!options.statement) out.push('NOT IN HERE: payments that send no mail (often rent, insurance, electricity by direct debit). Say this once. The CSV export of the bank completes the list: money_calculator with what "recurring_payments" and file.');
  return out.join('\n');
}
