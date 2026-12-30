import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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
    const notes = read(...months(1, 9).map((m) => mail('Chess Club <billing@chess.example>', 'Rechnung', 'Betrag: 41,20 € wird abgebucht', `${m}-15`)),
      ...months(10, 12).map((m) => mail('Chess Club <billing@chess.example>', 'Rechnung', 'Betrag: 38,60 € wird abgebucht', `${m}-15`)));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ who: 'Chess Club', every: 'month', basis: 'seen', state: 'running', cents: 3860, times: 12, last: '2026-12-15', next: '2027-01-15', before: { cents: 4120, until: '2026-09-15' } });
    expect(totals).toEqual([{ currency: 'EUR', perMonth: 3860, perYear: 46320, items: 1, withNamed: 3860 }]);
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
    const notes = read(mail('Tool Inc <receipts+acct_1@stripe.com>', 'Your receipt from Tool Inc #12', 'Amount paid €96.00. Pro annual plan', '2026-11-09'));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items[0]).toMatchObject({ who: 'Tool', every: 'year', basis: 'stated', next: '2027-11-09' });
    expect(totals[0]).toMatchObject({ perMonth: 800, perYear: 9600 });
  });

  it('takes the rent from a letter that names it', () => {
    const notes = read(mail('Landlord <o@home.example>', 'Mieterhöhung', 'Die neue Miete beträgt 640,00 € monatlich ab 1. Oktober.', '2026-08-03'));
    const r = recurringPayments(notes, TODAY);
    expect(r.items[0]).toMatchObject({ every: 'month', basis: 'named', cents: 64000, state: 'running' });
    expect(r.totals[0]).toMatchObject({ perMonth: 0, withNamed: 64000 });
  });

  it('takes the rhythm of the newest letter, not of the order the mails arrive in', () => {
    const jan = mail('Landlord <o@home.example>', 'Mieterhöhung', 'Die neue Miete beträgt 640,00 € monatlich ab 1. Oktober.', '2026-01-03');
    const sep = mail('Landlord <o@home.example>', 'Neue Miete', 'Die Miete beträgt 700,00 € jährlich ab 1. Januar.', '2026-09-03');
    // The September letter is the newest and says yearly; the amount already came from it. The rhythm followed the arrival order.
    const r = recurringPayments(read(sep, jan), TODAY);
    expect(r.items[0]).toMatchObject({ every: 'year', basis: 'named', cents: 70000 });
    expect(recurringText(recurringPayments(read(jan, sep), TODAY), { source: 's', coverage: 'c' })).toBe(recurringText(r, { source: 's', coverage: 'c' }));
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
    const notes = read(...months(7, 12).map((m) => mail('Bank <alerts@bank.example>', 'Recurring Deposit instalment', 'Rs. 3,000.00 has been debited for your Recurring Deposit', `${m}-05`)), ...months(7, 12).map((m) => mail('Net <a@net.example>', 'Invoice', 'Total €20.00', `${m}-02`)));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items.find((i) => i.saving)).toMatchObject({ currency: 'INR', cents: 300000, every: 'month' });
    expect(totals).toEqual([{ currency: 'EUR', perMonth: 2000, perYear: 24000, items: 1, withNamed: 2000 }]);
  });

  it('names the shop and not the service that collects', () => {
    const [note] = read(mail('PayPal <service@paypal.de>', 'Beleg für Ihre Zahlung an Spotify AB', 'Sie haben 12,99 € an Spotify AB gezahlt', '2026-12-02'));
    expect(note.who).toMatch(/^Spotify/);
  });

  it('keeps the payments of one bank account apart by receiver', () => {
    const alert = (to: string, a: string) => months(9, 12).map((m, i) => mail('Axis Bank <alerts@axis.example>', 'Alert', `Rs. ${a} has been debited from account 1 to ${to} on 0${i + 1}-10`, `${m}-0${i + 3}`));
    const { items } = recurringPayments(read(...alert('Power Board', '900.00'), ...alert('Housing Loan', '15,000.00')), TODAY);
    expect(items.map((i) => [i.who, i.cents])).toEqual([['Axis Bank: Housing Loan', 1500000], ['Axis Bank: Power Board', 90000]]);
  });

  it('does not take a price in a job offer or a newsletter for a payment', () => {
    expect(read(mail('Jobs <a@jobs.example>', 'New job for you', 'Contract, up to €5,000 a month', '2026-12-01'), mail('News <a@news.example>', 'Rent prices', 'The rent is €900 a month. Unsubscribe', '2026-12-01'))).toEqual([]);
  });

  it('leaves advertising and refunds out', () => {
    expect(read(mail('Shop <a@shop.example>', '50% off your annual plan', 'Only €4.99 a month. Subscription renews automatically', '2026-12-01'),
      mail('Shop <a@shop.example>', 'Your refund', 'Refund of €4.20', '2026-12-20'), mail('Friend <f@home.example>', 'Hello', 'See you on Sunday', '2026-12-20'))).toEqual([]);
  });

  it('says maybe for two payments only', () => {
    const notes = read(mail('Gym <a@gym.example>', 'Receipt', 'Total €25.00', '2026-11-20'), mail('Gym <a@gym.example>', 'Receipt', 'Total €25.00', '2026-12-20'));
    expect(recurringPayments(notes, TODAY)).toMatchObject({ items: [{ basis: 'maybe', every: 'month' }], totals: [] });
  });

  // Forms that real mail has, with made-up names, amounts and dates.
  it('takes the part that was paid, not the order total, and ends with the last part', () => {
    const part = (on: string) => mail('Shop <pay@shop.example>', 'Payment for your product was successfully processed', 'Payment plan summary Order total 480,00 € Amount paid 120,00 €', on);
    const plan = [part('2026-08-21'), part('2026-09-21'), part('2026-10-20'), part('2026-11-21')];
    expect(recurringPayments(read(...plan), TODAY).items[0]).toMatchObject({ cents: 12000, state: 'running' });
    const { items, totals } = recurringPayments(read(...plan, mail('Shop <pay@shop.example>', 'Payments complete for your order', 'Order total 480,00 € Remaining balance 0,00 €', '2026-11-21')), TODAY);
    expect(items[0].state).toBe('cancelled'); expect(totals).toEqual([]);
  });

  it('never takes a date for a company, and names what the store sold', () => {
    const store = months(8, 12).map((m) => mail('Google Play <googleplay-noreply@google.com>', `Your Google Play Order Receipt from Aug 14, 2026`, 'Order number 1 Item Price Video Premium (Video) €8.49/month Total €8.49/month', `${m}-14`));
    const { items } = recurringPayments(read(...store), TODAY);
    expect(items).toHaveLength(1);
    expect(items[0].who).toMatch(/Video Premium/);
  });

  it('counts a payment once when the shop and the collecting service both write', () => {
    const notes = read(...months(8, 12).flatMap((m) => [mail('PayPal <service@paypal.de>', 'Beleg für Ihre Zahlung an Store Ireland', 'Sie haben 8,49 € an Store Ireland gezahlt', `${m}-10`, 'b@example.com'), mail('Streamly <x@streamly.example>', 'Your receipt', 'Total €8.49', `${m}-11`, 'a@example.com')]));
    const { items, totals } = recurringPayments(notes, TODAY);
    expect(items).toHaveLength(1); expect(items[0].also).toHaveLength(1); expect(totals[0].perMonth).toBe(849);
  });

  it('keeps two funds with the same instalment apart', () => {
    const fund = (who: string, d: number) => months(8, 12).map((m) => mail(`${who} <x@${who.toLowerCase()}.example>`, 'SIP instalment', 'Rs. 7,000.00 has been debited for your SIP', `${m}-0${d}`));
    expect(recurringPayments(read(...fund('Fundone', 4), ...fund('Fundtwo', 5)), TODAY).items).toHaveLength(2);
  });

  it('a single old receipt does not run for ever, an old supplier agreement is only named', () => {
    const { items, totals } = recurringPayments(read(mail('Socks <x@socks.example>', 'Your receipt', 'Amount paid €6.49 monthly plan', '2026-04-12'), mail('Power <x@power.example>', 'Ihre Rechnung', 'Ihr neuer Abschlag beträgt 88,20 € monatlich', '2026-04-11')), TODAY);
    expect(Object.fromEntries(items.map((i) => [i.who, `${i.basis}/${i.state}`]))).toEqual({ Socks: 'stated/quiet', Power: 'named/running' });
    expect(totals[0]).toMatchObject({ perMonth: 0, withNamed: 8820 });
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
    const asked: string[] = []; let opened = 0; const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-'));
    const msg = (id: string) => ({ id, internalDate: String(Date.parse('2026-12-02')), snippet: '', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Net <a@net.example>' }, { name: 'Subject', value: 'Invoice' }], body: { data: Buffer.from('Your invoice. Total €20.00 for this month, thank you.').toString('base64url') } } });
    const runGwsFn = async ({ args }: { args: string[] }) => {
      const p = JSON.parse(args[args.indexOf('--params') + 1]);
      if (args.includes('list')) { asked.push(p.q); return { stdout: JSON.stringify({ messages: [{ id: 'x1' }, { id: 'x2' }] }), stderr: '', exitCode: 0 }; }
      opened++;
      return { stdout: JSON.stringify(msg(p.id)), stderr: '', exitCode: 0 };
    };
    const r = await readPaymentNotes({}, { binaryPath: 'gws', accessToken: 't', configDir, runGwsFn: runGwsFn as never }, 'a@example.com');
    const again = await readPaymentNotes({}, { binaryPath: 'gws', accessToken: 't', configDir, runGwsFn: runGwsFn as never }, 'a@example.com');
    expect(again.output).toBe(r.output); expect(opened).toBe(2); // every mail is opened once
    fs.rmSync(configDir, { recursive: true, force: true });
    const body = JSON.parse(r.output) as AccountNotes;
    expect(asked).toEqual([...paymentQueries(13), ...paymentQueries(13)]);
    expect(body).toMatchObject({ read: 2, failed: 0, more: false });
    expect(body.notes).toHaveLength(2);
  });

  it('opens the PDF of a bill that has no amount in the mail', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pay-'));
    const runGwsFn = async ({ args }: { args: string[] }) => ({ stdout: JSON.stringify(args.includes('list') ? { messages: [{ id: 'p1' }] } : { id: 'p1', internalDate: String(Date.parse('2026-12-09')), snippet: '', payload: { mimeType: 'multipart/mixed', headers: [{ name: 'From', value: 'Chess Club <a@chess.example>' }, { name: 'Subject', value: 'Rechnung' }], parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Guten Tag, anbei erhalten Sie die Rechnung als Anlage zu dieser Mail.').toString('base64url') } }, { mimeType: 'application/pdf', filename: 'r.pdf', body: { attachmentId: 'A', size: 9 } }] } }), stderr: '', exitCode: 0 });
    const r = await readPaymentNotes({}, { binaryPath: 'gws', accessToken: 't', configDir, runGwsFn: runGwsFn as never }, 'a@example.com', async () => 'Unterrichtsgebühr 38,60 € monatlich, fällig am 15.');
    fs.rmSync(configDir, { recursive: true, force: true });
    expect((JSON.parse(r.output) as AccountNotes).notes[0]).toMatchObject({ cents: 3860, every: 'month', kind: 'due' });
  });
});

describe('the bank file gives the same list', () => {
  it('finds rent and a subscription, not the shopping', () => {
    const rows = months(1, 12).flatMap((m) => { const [y, mm] = m.split('-'); return [`01.${mm}.${y};Vermieter;Miete;-640,00`, `12.${mm}.${y};PayPal Europe;Ihr Einkauf bei Spotify AB;-12,99`, `0${(Number(mm) % 8) + 1}.${mm}.${y};Supermarkt;Einkauf;-${20 + Number(mm) * 7},10`, `28.${mm}.${y};Firma;Gehalt;3000,00`]; });
    const r = recurringAnswer(`Buchungstag;Empfänger;Verwendungszweck;Betrag\n${rows.join('\n')}`, 'bank.csv', false, TODAY);
    expect(r.text).toMatch(/- Vermieter \| 640\.00 EUR \| monthly/);
    expect(r.text).toMatch(/- Spotify[^|]* \| 12\.99 EUR \| monthly/);
  });
});

describe('the tool is offered for the question as it is asked', () => {
  it.each(['find out recurring payments', 'which subscriptions do I pay for', 'what are my subscriptions', 'find all recurring bills', 'how much are my fixed costs a month', 'welche Abos habe ich', 'monthly pazments please'])('%s', (q) => {
    expect([...selectChatTools(['gmail_recurring_payments', 'gmail_search', 'get_weather'], { requestText: q, capabilities: new Map() }).offered]).toContain('gmail_recurring_payments');
  });
});
