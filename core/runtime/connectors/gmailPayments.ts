/**
 * `gmail_recurring_payments`: the payment mails of the last 13 months, read once per mailbox with fixed searches, then worked out in
 * core/domain/recurringPayments.ts. One account's call returns its notes; `answerFromAccounts` makes ONE answer of all mailboxes
 * (googleAccountScope runs it), because the rent may be in one of them and the music school in another.
 * Read-only, bounded in mails and time, and the coverage line says when a bound was hit.
 */
import type { ToolExecutionResult } from '../toolRunner';
import { plainMail, readPaymentMail, recurringPayments, recurringText, type PaymentNote } from '../../domain/recurringPayments';
import { callGws, mapWithConcurrency, succeeded, type CallDeps } from './gwsGmailAdapter';
import { summarizeGmailMessage, type GmailApiMessage } from './gmailMime';

export const RECURRING_TOOL = 'gmail_recurring_payments';
const DEFAULT_MONTHS = 13;
const MAX_MAILS = 450;
const READ_CONCURRENCY = 8;
const BUDGET_MS = 100_000;

/** The same searches every time: the words of a payment in the subject, then the words of a rhythm anywhere. Advertising stays out. */
export function paymentQueries(months: number): string[] {
  const scope = `newer_than:${Math.round(months * 30.5)}d -category:promotions -category:social -in:drafts -in:chats`;
  return [
    `${scope} subject:(rechnung OR invoice OR receipt OR quittung OR beleg OR zahlung OR payment OR paid OR abo OR abonnement OR subscription OR subscribed OR membership OR mitgliedschaft OR beitrag OR miete OR rent OR lastschrift OR abbuchung OR bill OR renewal OR verlängerung OR kündigung OR cancelled OR debited OR debit OR installment OR deposit OR gebühr OR abrechnung)`,
    `${scope} ("direct debit" OR "sepa" OR lastschrift OR dauerauftrag OR "recurring payment" OR "recurring deposit" OR "standing instruction" OR "auto debit" OR "monatlich" OR "monatliche" OR "jährlich" OR "monthly payment" OR "monthly fee" OR "annual plan" OR "monthly plan" OR "renews on" OR "verlängert sich" OR "mieterhöhung" OR "kaltmiete")`,
  ];
}

export interface AccountNotes { months: number; monthTable: boolean; notes: PaymentNote[]; read: number; failed: number; more: boolean; from: string; to: string }

export async function readPaymentNotes(args: Record<string, unknown>, deps: CallDeps, account: string, now: () => number = Date.now): Promise<ToolExecutionResult> {
  const asked = Number(args.months);
  const months = Number.isFinite(asked) && asked >= 2 ? Math.min(Math.floor(asked), 26) : DEFAULT_MONTHS;
  const deadline = now() + BUDGET_MS;
  const ids: string[] = []; const seen = new Set<string>();
  let more = false;
  for (const q of paymentQueries(months)) {
    let pageToken: string | undefined;
    do {
      const listed = await callGws(deps, ['gmail', 'users', 'messages', 'list', '--params', JSON.stringify({ userId: 'me', maxResults: 100, q, ...(pageToken ? { pageToken } : {}) })], 'gmail_recurring_list_failed');
      if (!listed.ok) return listed.result;
      const data = listed.data as { messages?: Array<{ id?: string }>; nextPageToken?: string } | null;
      for (const m of data?.messages ?? []) if (typeof m.id === 'string' && !seen.has(m.id)) { seen.add(m.id); ids.push(m.id); }
      pageToken = data?.nextPageToken;
    } while (pageToken && ids.length < MAX_MAILS && now() < deadline);
    more ||= Boolean(pageToken);
  }
  more ||= ids.length > MAX_MAILS;
  let failed = 0; let read = 0; let first = ''; let late = 0;
  const notes = await mapWithConcurrency(ids.slice(0, MAX_MAILS), READ_CONCURRENCY, async (id) => {
    if (now() > deadline || deps.signal?.aborted) { late++; return null; }
    const params = ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify({ userId: 'me', id, format: 'full' })];
    let got = await callGws(deps, params, 'gmail_recurring_read_failed', { timeoutMs: 30_000 });
    if (!got.ok && !deps.signal?.aborted) got = await callGws(deps, params, 'gmail_recurring_read_failed', { timeoutMs: 30_000 });
    if (!got.ok) { failed++; return null; }
    const m = summarizeGmailMessage(got.data as GmailApiMessage, deps.timeZone);
    read++;
    const on = (m.receivedAt ?? '').slice(0, 10); if (!on) return null;
    if (!first || on < first) first = on;
    const text = m.bodyText.trim().length > 40 ? m.bodyText : m.bodyHtml ? plainMail(m.bodyHtml) : m.snippet;
    return readPaymentMail({ id, from: m.from, subject: m.subject, text, on, account });
  });
  const result: AccountNotes = {
    months, monthTable: args.monthTable === true, notes: notes.filter((n): n is PaymentNote => n !== null), read, failed: failed + late, more,
    from: first || new Date(now()).toISOString().slice(0, 10), to: new Date(now()).toISOString().slice(0, 10),
  };
  return succeeded('gmail_recurring_notes', result);
}

/** One answer from every mailbox that was read, and the name of each one that was not. */
export function answerFromAccounts(parts: ReadonlyArray<{ label: string; ok: boolean; output: string }>, today = new Date().toISOString().slice(0, 10)): ToolExecutionResult {
  const read = parts.filter((p) => p.ok).map((p) => ({ label: p.label, data: JSON.parse(p.output) as AccountNotes }));
  const missing = parts.filter((p) => !p.ok).map((p) => `${p.label} (${p.output.split('\n')[0].slice(0, 160)})`);
  if (!read.length) return { status: 'failed', exitCode: null, output: `No mailbox could be read: ${missing.join('; ')}`, resultCategory: 'gmail_recurring_failed' };
  const notes = read.flatMap((r) => r.data.notes);
  const result = recurringPayments(notes, today);
  const coverage = [
    ...read.map((r) => `${r.label}: ${r.data.read} payment mails of ${r.data.months} months read (oldest ${r.data.from})${r.data.more ? ', MORE EXIST and were not read' : ''}${r.data.failed ? `, ${r.data.failed} could not be read` : ''}`),
    ...missing.map((m) => `NOT READ: ${m}`),
  ].join('; ');
  const text = recurringText(result, { source: `${read.length} mailbox${read.length > 1 ? 'es' : ''}`, coverage: `${coverage}.`, monthTable: read[0].data.monthTable, severalAccounts: parts.length > 1 });
  return { status: 'succeeded', exitCode: 0, output: text, resultCategory: 'gmail_recurring_succeeded' };
}
