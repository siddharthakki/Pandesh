import { describe, expect, it } from 'vitest';
import { nextDate, plainMail, readPaymentMail, recurringPayments, recurringText, rhythmOf, statedRhythm, type PaymentNote } from '../domain/recurringPayments';
import { extractAmount } from '../domain/obligationExtraction';
import { answerFromAccounts, paymentQueries, readPaymentNotes, type AccountNotes } from '../runtime/connectors/gmailPayments';
import { recurringAnswer } from '../runtime/moneyTool';
import { selectChatTools } from '../runtime/chatToolSelection';

const TODAY = '2026-12-25';
let n = 0;
const mail = (from: string, subject: string, text: string, on: string, account = 'a@example.com') => ({ id: `m${++n}`, from, subject, text, on, account });
const read = (...mails: ReturnType<typeof mail>[]) => mails.map(readPaymentMail).filter((x): x is PaymentNote => x !== null);
const months = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => new Date(Date.UTC(2026, from - 1 + i, 1)).toISOString().slice(0, 7));

describe('what repeats is worked out from dates and amounts', () => {
  it('sees a monthly bill, its new price and the next date', () => {
    const notes = read(...months(1, 9).map((m) => mail('Music School <billing@school.example>', 'Rechnung', 'Betrag: 84,50 € wird abgebucht', `${m}-15`)),
      ...months(10, 12).map((m) => mail('Music School <billing@school.example>', 'Rechnung', 'Betrag: 72,50 € wird abgebucht', `${m}-15`)));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ who: 'Music School', every: 'month', basis: 'seen', state: 'running', cents: 7250, times: 12, last: '2026-12-15', next: '2027-01-15', before: { cents: 8450, until: '2026-09-15' } });
    expect(totals).toEqual([{ currency: 'EUR', perMonth: 7250, perYear: 87000, items: 1, withNamed: 7250 }]);
  });

  it('counts an invoice and its receipt once', () => {
    const notes = read(...months(8, 12).flatMap((m) => [mail('Net <a@net.example>', 'Ihre Rechnung', 'Gesamtbetrag 39,99 €', `${m}-02`), mail('Net <a@net.example>', 'Zahlungsbestätigung', 'Betrag 39,99 €', `${m}-09`)]));
    expect(recurringPayments(notes, TODAY).items[0]).toMatchObject({ times: 5, every: 'month', cents: 3999 });
  });

  it('does not call purchases in one shop recurring', () => {
    const notes = read(...[['2026-01-04', '12,99'], ['2026-01-23', '48,10'], ['2026-03-30', '7,49'], ['2026-04-02', '129,00'], ['2026-08-19', '23,95'], ['2026-12-01', '61,20']].map(([on, a]) => mail('Shop <o@shop.example>', 'Rechnung zu Ihrer Bestellung', `Gesamtbetrag ${a} €`, on)));
    expect(recurringPayments(notes, TODAY).items).toEqual([]);
  });

  it('takes a yearly plan from one receipt that says so, and spreads it over the year', () => {
    const notes = read(mail('Tool Inc <receipts+acct_1@stripe.com>', 'Your receipt from Tool Inc #12', 'Amount paid €108.00. Pro annual plan', '2026-12-17'));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items[0]).toMatchObject({ who: 'Tool', every: 'year', basis: 'stated', next: '2027-12-17' });
    expect(totals[0]).toMatchObject({ perMonth: 900, perYear: 10800 });
  });

  it('takes the rent from a letter that names it', () => {
    const notes = read(mail('Landlord <o@home.example>', 'Mieterhöhung', 'Die neue Miete beträgt 809,00 € monatlich ab 1. Oktober.', '2026-08-03'));
    const r = recurringPayments(notes, TODAY);
    expect(r.items[0]).toMatchObject({ every: 'month', basis: 'named', cents: 80900, state: 'running' });
    expect(r.totals[0]).toMatchObject({ perMonth: 0, withNamed: 80900 });
  });

  it('separates cancelled, failed and quiet ones, and leaves them out of the total', () => {
    const old = (who: string, to: number) => months(1, to).map((m) => mail(`${who} <x@${who.toLowerCase()}.example>`, 'Your receipt', 'Amount paid €10.00', `${m}-05`));
    const notes = read(...old('Socks', 5), mail('Socks <x@socks.example>', 'Goodbye', 'Your subscription has been cancelled.', '2026-05-20'),
      ...old('Helper', 11), mail('Helper <x@helper.example>', 'Action needed', 'Your most recent payment was unsuccessful. Access has been paused.', '2026-12-06'), ...old('Radio', 6));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(Object.fromEntries(items.map((i) => [i.who, i.state]))).toEqual({ Socks: 'cancelled', Helper: 'failed', Radio: 'quiet' });
    expect(totals).toEqual([]);
  });

  it('keeps savings and rupees apart from the euros', () => {
    const notes = read(...months(7, 12).map((m) => mail('Bank <alerts@bank.example>', 'Recurring Deposit instalment', 'Rs. 5,000.00 has been debited for your Recurring Deposit', `${m}-05`)), ...months(7, 12).map((m) => mail('Net <a@net.example>', 'Invoice', 'Total €20.00', `${m}-02`)));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items.find((i) => i.saving)).toMatchObject({ currency: 'INR', cents: 500000, every: 'month' });
    expect(totals).toEqual([{ currency: 'EUR', perMonth: 2000, perYear: 24000, items: 1, withNamed: 2000 }]);
  });

  it('names the shop and not the service that collects', () => {
    const [note] = read(mail('PayPal <service@paypal.de>', 'Beleg für Ihre Zahlung an Spotify AB', 'Sie haben 12,99 € an Spotify AB gezahlt', '2026-12-02'));
    expect(note.who).toMatch(/^Spotify/);
  });

  it('keeps the payments of one bank account apart by receiver', () => {
    const alert = (to: string, a: string) => months(9, 12).map((m, i) => mail('HDFC Bank <alerts@hdfc.example>', 'Alert', `Rs. ${a} has been debited from account 1 to ${to} on 0${i + 1}-10`, `${m}-0${i + 3}`));
    const { items } = recurringPayments(read(...alert('Power Board', '900.00'), ...alert('Housing Loan', '15,000.00')), TODAY);
    expect(items.map((i) => [i.who, i.cents])).toEqual([['HDFC Bank: Housing Loan', 1500000], ['HDFC Bank: Power Board', 90000]]);
  });

  it('does not take a price in a job offer or a newsletter for a payment', () => {
    expect(read(mail('Jobs <a@jobs.example>', 'New job for you', 'Contract, up to €5,000 a month', '2026-12-01'), mail('News <a@news.example>', 'Rent prices', 'The rent is €900 a month. Unsubscribe', '2026-12-01'))).toEqual([]);
  });

  it('leaves advertising and refunds out', () => {
    expect(read(mail('Shop <a@shop.example>', '50% off your annual plan', 'Only €4.99 a month. Subscription renews automatically', '2026-12-01'),
      mail('Shop <a@shop.example>', 'Your refund', 'Refund of €10.08', '2026-12-20'), mail('Friend <f@home.example>', 'Hello', 'See you on Sunday', '2026-12-20'))).toEqual([]);
  });

  it('says maybe for two payments only', () => {
    const notes = read(mail('Gym <a@gym.example>', 'Receipt', 'Total €25.00', '2026-11-20'), mail('Gym <a@gym.example>', 'Receipt', 'Total €25.00', '2026-12-20'));
    expect(recurringPayments(notes, TODAY)).toMatchObject({ items: [{ basis: 'maybe', every: 'month' }], totals: [] });
  });

  it('does not depend on the order the mails arrive in', () => {
    const notes = read(...months(1, 12).map((m, i) => mail('Net <a@net.example>', 'Invoice', `Total €${i < 6 ? 20 : 25}.00`, `${m}-02`)));
    const text = (x: PaymentNote[]) => recurringText(recurringPayments(x, TODAY), { source: 's', coverage: 'c' });
    expect(text([...notes].reverse())).toBe(text(notes));
  });

  it('reads rhythm, dates and amounts', () => {
    expect(rhythmOf(['2026-01-31', '2026-02-28', '2026-03-31', '2026-05-31'])).toBe('month');
    expect(rhythmOf(['2026-01-01', '2026-01-09', '2026-04-02', '2026-04-30'])).toBeNull();
    expect(statedRhythm('Beitrag 30 € vierteljährlich')).toBe('quarter');
    expect(statedRhythm('We met every month last year. Total: 30 text far away')).toBeNull();
    expect(nextDate('2026-01-31', 'month')).toBe('2026-02-28');
    expect(extractAmount('Amount Rs. 5,000.00 debited')).toEqual({ cents: 500000, currency: 'INR' });
    expect([['Total €1,500.00', 150000], ['Gesamtbetrag 1.234,56 €', 123456], ['Betrag 2.000 €', 200000], ['Total $12', 1200], ['Rs 1,00,000.00', 10000000], ['Summe: 1 234,50 EUR', 123450]].map(([t]) => extractAmount(String(t))?.cents)).toEqual([150000, 123456, 200000, 1200, 10000000, 123450]);
    expect(extractAmount('Open hours 5 to 9')).toBeNull();
    expect(plainMail('<style>p{}</style><p>Total</p><p>5&nbsp;€</p>')).toBe('Total\n5 €');
  });
});

describe('one list out of every mailbox', () => {
  const part = (notes: PaymentNote[], more = false): string => JSON.stringify({ months: 13, monthTable: true, notes, read: 40, failed: 0, more, from: '2025-11-30', to: TODAY } satisfies AccountNotes);
  it('joins the accounts, adds the months as columns and names what was not read', () => {
    const a = read(...months(10, 12).map((m) => mail('Net <a@net.example>', 'Invoice', 'Total €20.00', `${m}-02`, 'a@example.com')));
    const b = read(...months(10, 12).map((m) => mail('Gym <a@gym.example>', 'Invoice', 'Total €30.00', `${m}-04`, 'b@example.com')));
    const r = answerFromAccounts([{ label: 'A', ok: true, output: part(a) }, { label: 'B', ok: true, output: part(b, true) }, { label: 'C', ok: false, output: 'token expired' }], TODAY);
    expect(r.output).toContain('50.00 EUR a month');
    expect(r.output).toContain('Payment;Currency;2026-10;2026-11;2026-12');
    expect(r.output).toContain('Gym;EUR;30.00;30.00;30.00');
    expect(r.output).toContain('TOTAL found, without savings;EUR;50.00;50.00;50.00');
    expect(r.output).toContain('B: 40 payment mails of 13 months read (oldest 2025-11-30), MORE EXIST');
    expect(r.output).toContain('NOT READ: C (token expired)');
  });

  it('reads the mailbox with the same two searches every time', async () => {
    const asked: string[] = [];
    const msg = (id: string) => ({ id, internalDate: String(Date.parse('2026-12-02')), snippet: '', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Net <a@net.example>' }, { name: 'Subject', value: 'Invoice' }], body: { data: Buffer.from('Your invoice. Total €20.00 for this month, thank you.').toString('base64url') } } });
    const runGwsFn = async ({ args }: { args: string[] }) => {
      const p = JSON.parse(args[args.indexOf('--params') + 1]);
      if (args.includes('list')) { asked.push(p.q); return { stdout: JSON.stringify({ messages: [{ id: 'x1' }, { id: 'x2' }] }), stderr: '', exitCode: 0 }; }
      return { stdout: JSON.stringify(msg(p.id)), stderr: '', exitCode: 0 };
    };
    const r = await readPaymentNotes({}, { binaryPath: 'gws', accessToken: 't', configDir: '.', runGwsFn: runGwsFn as never }, 'a@example.com');
    const body = JSON.parse(r.output) as AccountNotes;
    expect(asked).toEqual(paymentQueries(13));
    expect(body).toMatchObject({ read: 2, failed: 0, more: false });
    expect(body.notes).toHaveLength(2);
  });
});

describe('the bank file gives the same list', () => {
  it('finds rent and a subscription, not the shopping', () => {
    const rows = months(1, 12).flatMap((m) => { const [y, mm] = m.split('-'); return [`01.${mm}.${y};Vermieter;Miete;-809,00`, `12.${mm}.${y};PayPal Europe;Ihr Einkauf bei Spotify AB;-12,99`, `0${(Number(mm) % 8) + 1}.${mm}.${y};Supermarkt;Einkauf;-${20 + Number(mm) * 7},10`, `28.${mm}.${y};Firma;Gehalt;3000,00`]; });
    const r = recurringAnswer(`Buchungstag;Empfänger;Verwendungszweck;Betrag\n${rows.join('\n')}`, 'bank.csv', false, TODAY);
    expect(r.text).toMatch(/- Vermieter \| 809\.00 EUR \| monthly/);
    expect(r.text).toMatch(/- Spotify[^|]* \| 12\.99 EUR \| monthly/);
  });
});

describe('the tool is offered for the question as it is asked', () => {
  it.each(['find out recurring payments', 'which subscriptions do I pay for', 'what are my subscriptions', 'find all recurring bills', 'how much are my fixed costs a month', 'welche Abos habe ich', 'monthly pazments please'])('%s', (q) => {
    expect([...selectChatTools(['gmail_recurring_payments', 'gmail_search', 'get_weather'], { requestText: q, capabilities: new Map() }).offered]).toContain('gmail_recurring_payments');
  });
});
