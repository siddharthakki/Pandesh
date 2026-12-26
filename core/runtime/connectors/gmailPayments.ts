/**
 * `gmail_recurring_payments`: the payment mails of the last 13 months, read once per mailbox with fixed searches, then worked out in
 * core/domain/recurringPayments.ts. One account's call returns its notes; `answerFromAccounts` makes ONE answer of all mailboxes
 * (googleAccountScope runs it), because the rent may be in one of them and the music school in another.
 * Read-only, bounded in mails and time, and the coverage line says when a bound was hit.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ToolExecutionResult } from '../toolRunner';
import { plainMail, readPaymentMail, recurringPayments, recurringText, type PaymentNote } from '../../domain/recurringPayments';
import { callGws, mapWithConcurrency, succeeded, type CallDeps } from './gwsGmailAdapter';
import { summarizeGmailMessage, type GmailApiMessage } from './gmailMime';

export const RECURRING_TOOL = 'gmail_recurring_payments';
const DEFAULT_MONTHS = 13;
/** Most mails of each search. */
const MAX_MAILS = [900, 300];
const MAX_PDFS = 25;
const READ_CONCURRENCY = 10;
const BUDGET_MS = 100_000;
/** What did not fit is read on after the answer, once per mailbox at a time and never longer than this. */
const READ_ON_MS = 8 * 60_000;
const readingOn = new Set<string>();

/** The same searches every time: the words of a payment in the subject, then the words of a rhythm anywhere. Advertising stays out. */
export function paymentQueries(months: number): string[] {
  const scope = `newer_than:${Math.round(months * 30.5)}d -category:promotions -category:social -in:drafts -in:chats`;
  return [
    `${scope} subject:(rechnung OR invoice OR receipt OR quittung OR beleg OR zahlung OR payment OR paid OR abo OR abonnement OR subscription OR subscribed OR membership OR mitgliedschaft OR beitrag OR miete OR rent OR lastschrift OR abbuchung OR bill OR renewal OR verlängerung OR kündigung OR cancelled OR debited OR debit OR installment OR deposit OR gebühr OR abrechnung)`,
    `${scope} ("direct debit" OR "sepa" OR lastschrift OR dauerauftrag OR "recurring payment" OR "recurring deposit" OR "standing instruction" OR "auto debit" OR "monatlich" OR "monatliche" OR "jährlich" OR "monthly payment" OR "monthly fee" OR "annual plan" OR "monthly plan" OR "renews on" OR "verlängert sich" OR "mieterhöhung" OR "kaltmiete")`,
  ];
}

export interface AccountNotes { months: number; monthTable: boolean; notes: PaymentNote[]; read: number; failed: number; more: boolean; from: string; to: string }

/**
 * What was already read, per mailbox: message id -> its payment note, or null for a mail that is none. A mail never changes, so it is
 * read once: in a large mailbox the first run needs its whole time and leaves some unread; the next one reads only those.
 * Kept on this PC beside the Google transport's own files. A new version of the rules starts over.
 */
const RULES = 2;
interface Known { rules: number; mails: Record<string, { on: string; note: PaymentNote | null }> }
const knownFile = (dir: string, account: string) => path.join(dir, `payment-notes-${createHash('sha256').update(account.toLowerCase()).digest('hex').slice(0, 16)}.json`);
function loadKnown(file: string): Known {
  try { const k = JSON.parse(fs.readFileSync(file, 'utf8')) as Known; if (k.rules === RULES && k.mails && typeof k.mails === 'object') return k; } catch { /* none yet, or unreadable: read again */ }
  return { rules: RULES, mails: {} };
}
function saveKnown(file: string, known: Known, oldest: string): void {
  const mails = Object.fromEntries(Object.entries(known.mails).filter(([, m]) => m.on >= oldest));
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); const part = `${file}.${process.pid}.part`; fs.writeFileSync(part, JSON.stringify({ rules: RULES, mails })); fs.renameSync(part, file); } catch { /* only slower next time */ }
}

/** Reads the text of one attachment; given by the adapter, so that this file knows nothing of PDF. */
export type ReadAttachment = (messageId: string, attachment: { id: string; filename: string; mimeType: string }) => Promise<string | null>;

export async function readPaymentNotes(args: Record<string, unknown>, deps: CallDeps, account: string, readAttachment?: ReadAttachment, now: () => number = Date.now): Promise<ToolExecutionResult> {
  const asked = Number(args.months);
  const months = Number.isFinite(asked) && asked >= 2 ? Math.min(Math.floor(asked), 26) : DEFAULT_MONTHS;
  const deadline = now() + BUDGET_MS;
  const lists = await Promise.all(paymentQueries(months).map(async (q, i) => {
    const ids: string[] = []; let pageToken: string | undefined;
    do {
      const listed = await callGws(deps, ['gmail', 'users', 'messages', 'list', '--params', JSON.stringify({ userId: 'me', maxResults: 100, q, ...(pageToken ? { pageToken } : {}) })], 'gmail_recurring_list_failed');
      if (!listed.ok) return { result: listed.result };
      const data = listed.data as { messages?: Array<{ id?: string }>; nextPageToken?: string } | null;
      for (const m of data?.messages ?? []) if (typeof m.id === 'string') ids.push(m.id);
      pageToken = data?.nextPageToken;
    } while (pageToken && ids.length < MAX_MAILS[i] && now() < deadline);
    return { ids: ids.slice(0, MAX_MAILS[i]), more: Boolean(pageToken) || ids.length > MAX_MAILS[i] };
  }));
  const refused = lists.find((l) => 'result' in l); if (refused && 'result' in refused) return refused.result!;
  const more = lists.some((l) => 'more' in l && l.more);
  // The rarer search first (contracts, rent, standing orders): should the time run out, the many receipts wait and not the rent.
  const ids = [...new Set([...lists].reverse().flatMap((l) => ('ids' in l ? l.ids! : [])))];
  const file = knownFile(deps.configDir, account); const known = loadKnown(file);
  let failed = 0; let pdfs = 0;
  const readAll = (wanted: string[], until: number, width: number) => mapWithConcurrency(wanted, width, async (id) => {
    if (now() > until || deps.signal?.aborted) { failed++; return; }
    const params = ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify({ userId: 'me', id, format: 'full' })];
    let got = await callGws(deps, params, 'gmail_recurring_read_failed', { timeoutMs: 30_000 });
    if (!got.ok && !deps.signal?.aborted) got = await callGws(deps, params, 'gmail_recurring_read_failed', { timeoutMs: 30_000 });
    if (!got.ok) { failed++; return; }
    const m = summarizeGmailMessage(got.data as GmailApiMessage, deps.timeZone);
    const on = (m.receivedAt ?? '').slice(0, 10); if (!on) { failed++; return; }
    const text = m.bodyText.trim().length > 40 ? m.bodyText : m.bodyHtml ? plainMail(m.bodyHtml) : m.snippet;
    const mail = { id, from: m.from, subject: m.subject, text, on, account };
    let note = readPaymentMail(mail);
    // A bill whose amount and rhythm stand only in its PDF (town, school, supplier).
    const pdf = note && note.cents === null && (note.kind === 'due' || note.kind === 'paid') ? m.attachments.find((a) => a.id && /\.pdf$|pdf$/i.test(`${a.filename} ${a.mimeType}`)) : undefined;
    if (pdf && readAttachment && pdfs < MAX_PDFS && now() < until) {
      pdfs++;
      const inside = await readAttachment(id, pdf);
      if (inside) note = readPaymentMail({ ...mail, text: `${text.slice(0, 600)}\n${inside}` }) ?? note;
    }
    known.mails[id] = { on, note };
  });
  await readAll(ids.filter((id) => !known.mails[id]), deadline, READ_CONCURRENCY);
  const got = ids.flatMap((id) => (known.mails[id] ? [known.mails[id]] : []));
  const to = new Date(now()).toISOString().slice(0, 10);
  const oldest = new Date(now() - 27 * 30.5 * 86_400_000).toISOString().slice(0, 10);
  saveKnown(file, known, oldest);
  const unread = failed; const left = ids.filter((id) => !known.mails[id]);
  if (left.length && !deps.signal?.aborted && !readingOn.has(file)) {
    readingOn.add(file);
    void readAll(left, now() + READ_ON_MS, 4).then(() => saveKnown(file, known, oldest), () => undefined).finally(() => readingOn.delete(file));
  }
  const result: AccountNotes = {
    months, monthTable: args.monthTable === true, notes: got.flatMap((m) => (m.note ? [m.note] : [])), read: got.length, failed: unread, more,
    from: got.map((m) => m.on).sort()[0] ?? to, to,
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
    ...read.map((r) => `${r.label}: ${r.data.read} payment mails of ${r.data.months} months read (oldest ${r.data.from})${r.data.more ? ', MORE EXIST and were not read' : ''}${r.data.failed ? `, ${r.data.failed} NOT READ YET (the time was up). Pandesh reads them now by itself; asked again in a few minutes the list is complete` : ''}`),
    ...missing.map((m) => `NOT READ: ${m}`),
  ].join('; ');
  const text = recurringText(result, { source: `${read.length} mailbox${read.length > 1 ? 'es' : ''}`, coverage: `${coverage}.`, monthTable: read[0].data.monthTable, severalAccounts: parts.length > 1 });
  return { status: 'succeeded', exitCode: 0, output: text, resultCategory: 'gmail_recurring_succeeded' };
}
