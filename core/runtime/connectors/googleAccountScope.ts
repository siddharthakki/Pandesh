/**
 * Build 258: one Google tool call, one (or every) Google account.
 *
 * Every Gmail and Calendar tool takes an optional `account` argument: an email, the owner's name for the account
 * ("work"), or "all" for the read-only search/list tools. Core resolves it here, strips it, and runs the unchanged
 * adapter with that account in scope (gmailAccessTokenStore.runWithGoogleAccount), so the adapters never learn there
 * is more than one account. Changes (drafts, sends, events) always run on exactly one account; the resolved email is
 * kept in the approved arguments so the approval card and the later execution name the same account.
 */
import type { ToolExecutionResult } from '../toolRunner';
import type { ConnectorExecutor, ConnectorPrepare } from './connectorCapability';
import { listGoogleAccounts, resolveGoogleAccount, runWithGoogleAccount } from './gmailAccessTokenStore';
import { mergeAvailabilityParts, mergeCalendarListParts } from './gwsCalendarAdapter';
import { answerFromAccounts, RECURRING_TOOL } from './gmailPayments';

/** Read-only tools that may run across every connected account at once. */
export const GOOGLE_FAN_OUT_TOOLS = new Set(['gmail_search', 'gmail_collect_documents', 'calendar_list_events', 'calendar_check_availability', 'drive_search', 'google_tasks_list']);

/**
 * Lookups the model may ask for together in one step ("the mails and the calendar"): they change nothing, need no card, and none
 * depends on another, so they run at the same time. A step with any other tool in it runs one after another.
 */
export const GOOGLE_TOGETHER_TOOLS: ReadonlySet<string> = new Set(['gmail_search', 'gmail_read_thread', 'calendar_list_events', 'calendar_check_availability', 'drive_search', 'google_tasks_list']);

/** Build 261: tools of a Google service the owner turns on per account; an account without the scope is skipped. */
export const GOOGLE_TOOL_SCOPE: Record<string, string> = {
  drive_search: 'https://www.googleapis.com/auth/drive.readonly',
  drive_read_file: 'https://www.googleapis.com/auth/drive.readonly',
  google_tasks_list: 'https://www.googleapis.com/auth/tasks',
  google_tasks_create: 'https://www.googleapis.com/auth/tasks',
  google_tasks_complete: 'https://www.googleapis.com/auth/tasks',
};

function accountHas(email: string, scopeName: string): boolean {
  return listGoogleAccounts().some((a) => a.accountEmail.toLowerCase() === email.toLowerCase() && a.scopes.includes(scopeName));
}

/**
 * No account named, and the main account has not turned this service on: use the account(s) that have. One such
 * account → that one; several → "all" for a fan-out tool. Otherwise the normal choice stands (and the tool says the
 * service is not enabled).
 */
function serviceDefault(toolName: string, account: unknown, choice: ReturnType<typeof resolveGoogleAccount>): ReturnType<typeof resolveGoogleAccount> {
  const needed = GOOGLE_TOOL_SCOPE[toolName];
  if (!needed || account !== undefined || choice.kind !== 'one' || accountHas(choice.accountEmail, needed)) return choice;
  const holders = listGoogleAccounts().filter((a) => a.scopes.includes(needed)).map((a) => a.accountEmail);
  if (holders.length === 1) return { kind: 'one', accountEmail: holders[0] };
  if (holders.length > 1 && GOOGLE_FAN_OUT_TOOLS.has(toolName)) return { kind: 'all', accountEmails: holders };
  return choice;
}

/** Calendar reads whose answer is one merged result when more than one account is read. */
export const CALENDAR_MERGED_TOOLS = new Set(['calendar_list_events', 'calendar_check_availability']);

function accountHasCalendar(email: string): boolean {
  return listGoogleAccounts().some((a) => a.accountEmail.toLowerCase() === email.toLowerCase() && a.scopes.some((s) => s.includes('/auth/calendar')));
}

/**
 * Live acceptance 2026-12-07: "what's on my calendar on 28 December?" named no account, so only the main account was read and
 * the events of the other two were never mentioned. A calendar question that names no account now reads every connected account
 * that has Calendar turned on (one merged result). An explicit account keeps the single-account behaviour.
 */
function calendarDefault(toolName: string, account: unknown, choice: ReturnType<typeof resolveGoogleAccount>): ReturnType<typeof resolveGoogleAccount> {
  if (!CALENDAR_MERGED_TOOLS.has(toolName) || account !== undefined || choice.kind !== 'one') return choice;
  const holders = listGoogleAccounts().filter((a) => accountHasCalendar(a.accountEmail)).map((a) => a.accountEmail);
  return holders.length > 1 ? { kind: 'all', accountEmails: holders } : choice;
}

export const GOOGLE_ACCOUNT_PARAM = {
  type: 'string',
  description: 'Google account (email or name). Omit for the main account; "all" = every account (searches, calendar reads).',
} as const;

export function accountLine(email: string): string {
  const a = listGoogleAccounts().find((x) => x.accountEmail.toLowerCase() === email.toLowerCase());
  return a?.label ? `${a.label} (${a.accountEmail})` : email;
}

/**
 * The JSON inside one account's model-facing connector text: drops the leading "Google account: <label>" line and the
 * trailing "(Content from Google ...)" notice. Throws when what remains is not JSON. Core's own readers use this on
 * single-account results only; the text of a call is never changed.
 */
export function unwrapGoogleAccountText(text: string): unknown {
  let body = String(text ?? '');
  if (body.startsWith('Google account: ')) body = body.slice(body.indexOf('\n') + 1);
  return JSON.parse(body.split('\n(Content from Google')[0]);
}

/**
 * Rewrites the JSON of one account's result and keeps the "Google account: <label>" line in front of it. With several accounts every
 * result has that line, so whoever parsed the whole text found no JSON: attachments got no handle (none could be shown or saved)
 * and mails no age.
 */
export function underAccountLine(output: string, rewrite: (json: string) => string): string {
  const cut = output.startsWith('Google account: ') ? output.indexOf('\n') + 1 : 0;
  return output.slice(0, cut) + rewrite(output.slice(cut));
}

/** The first line of a failed call's model-facing text, without the account prefix or the "NOT DONE (...)" lead-in. */
export function googleFailureReason(text: string): string {
  const plain = String(text ?? '').replace(/^(NOT DONE \([^)]*\): )?Google account: [^\n]*\n/, '$1').replace(/^NOT DONE \([^)]*\): /, '');
  return plain.split('\n')[0].slice(0, 200) || 'the call failed';
}

function refused(message: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output: message, resultCategory: 'google_account_unknown' };
}

/** The executor's JSON reply is for the model; Core's own readers get the parsed value, never the prefix. */
function jsonIfJson(output: string): unknown | undefined {
  const text = String(output ?? '').trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string {
  return String(text ?? '').split('\n')[0].slice(0, 200) || 'the call failed';
}

/** One account's structured outcome, alongside the unchanged model-facing text. */
function accountEntry(email: string, result: ToolExecutionResult): NonNullable<ToolExecutionResult['connectorAccounts']>[number] {
  const data = jsonIfJson(result.output);
  return {
    accountEmail: email,
    accountLabel: accountLine(email),
    ok: result.status === 'succeeded',
    ...(data !== undefined ? { data } : {}),
    ...(result.status === 'succeeded' ? {} : { reason: firstLine(result.output) }),
  };
}

/** Splits `account` off the arguments. */
export function takeAccount(args: Record<string, unknown>): { account: unknown; rest: Record<string, unknown> } {
  const { account, ...rest } = args ?? {};
  return { account, rest };
}

export function scopeGoogleExecutor(executor: ConnectorExecutor): ConnectorExecutor {
  return async (toolName, args, ctx) => {
    const { account, rest } = takeAccount(args);
    // Nothing connected (or a test fixture): the adapter answers for itself, exactly as before Build 258.
    if (!listGoogleAccounts().length) {
      const plain = await executor(toolName, rest, ctx);
      return toolName === RECURRING_TOOL && plain.status === 'succeeded' ? answerFromAccounts([{ label: 'Gmail', ok: true, output: plain.output }]) : plain;
    }
    const choice = calendarDefault(toolName, account, serviceDefault(toolName, account, resolveGoogleAccount(account)));
    if (choice.kind === 'unknown') return refused(choice.reason);
    // Recurring payments: every mailbox unless one is named, side by side, and one list out of all of them.
    if (toolName === RECURRING_TOOL) {
      const emails = account !== undefined && choice.kind === 'one' ? [choice.accountEmail] : listGoogleAccounts().map((a) => a.accountEmail);
      const results = await Promise.all(emails.map((email) => runWithGoogleAccount(email, () => executor(toolName, rest, ctx))));
      const answer = answerFromAccounts(results.map((r, i) => ({ label: accountLine(emails[i]), ok: r.status === 'succeeded', output: r.output })));
      return { ...answer, connectorAccounts: results.map((r, i) => { const { data: _notes, ...entry } = accountEntry(emails[i], r); return entry; }) };
    }
    const several = listGoogleAccounts().length > 1;
    // Build 279: a pasted Drive link does not say whose file it is. With no account named, try each account that has Drive
    // turned on (the main one first) until one can open it, and say which one did. Read-only, so trying is safe.
    if (toolName === 'drive_read_file' && account === undefined && several) {
      const needed = GOOGLE_TOOL_SCOPE[toolName]!;
      const first = choice.kind === 'one' ? [choice.accountEmail] : [];
      const order = [...first, ...listGoogleAccounts().map((a) => a.accountEmail).filter((e) => !first.includes(e))].filter((e) => accountHas(e, needed));
      const failures: string[] = [];
      for (const email of order) {
        const r = await runWithGoogleAccount(email, () => executor(toolName, rest, ctx));
        if (r.status === 'succeeded') return { ...r, output: `Google account: ${accountLine(email)}\n${r.output}`, connectorAccounts: [accountEntry(email, r)] };
        if (r.resultCategory === 'gws_invalid_arguments' || r.resultCategory === 'drive_file_too_large') return { ...r, connectorAccounts: [accountEntry(email, r)] }; // the same answer on every account
        failures.push(`${accountLine(email)}: ${r.output.slice(0, 200)}`);
      }
      if (order.length) return { status: 'failed', exitCode: null, output: `None of the connected Google accounts with Drive could open this file:\n${failures.join('\n')}`, resultCategory: 'drive_read_failed' };
    }
    if (choice.kind === 'one') {
      const result = await runWithGoogleAccount(choice.accountEmail, () => executor(toolName, rest, ctx));
      return several
        ? { ...result, output: `Google account: ${accountLine(choice.accountEmail)}\n${result.output}`, connectorAccounts: [accountEntry(choice.accountEmail, result)] }
        : { ...result, connectorAccounts: [accountEntry(choice.accountEmail, result)] };
    }
    if (!GOOGLE_FAN_OUT_TOOLS.has(toolName)) {
      return refused(`${toolName} works on one Google account at a time. Name one: ${choice.accountEmails.map(accountLine).join(', ')}.`);
    }
    const parts: string[] = [];
    const entries: NonNullable<ToolExecutionResult['connectorAccounts']> = [];
    let anyOk = false;
    const needed = GOOGLE_TOOL_SCOPE[toolName];
    const merged = CALENDAR_MERGED_TOOLS.has(toolName);
    // The accounts are asked at the same time; their answers are put together in the order of the accounts.
    const asked = new Map(choice.accountEmails.filter((email) => !(merged && !accountHasCalendar(email)) && !(needed && !accountHas(email, needed)))
      .map((email) => [email, runWithGoogleAccount(email, () => executor(toolName, rest, ctx))] as const));
    await Promise.allSettled(asked.values());
    for (const email of choice.accountEmails) {
      if (merged && !accountHasCalendar(email)) {
        entries.push({ accountEmail: email, accountLabel: accountLine(email), ok: false, reason: 'Calendar is not turned on for this account' });
        continue;
      }
      if (needed && !accountHas(email, needed)) {
        parts.push(`=== Google account: ${accountLine(email)} (not enabled) ===
This service is not turned on for this account (Connections → Google).`);
        entries.push({ accountEmail: email, accountLabel: accountLine(email), ok: false, reason: 'this service is not turned on for this account' });
        continue;
      }
      const r = await asked.get(email)!;
      anyOk = anyOk || r.status === 'succeeded';
      parts.push(`=== Google account: ${accountLine(email)}${r.status === 'succeeded' ? '' : ' (FAILED)'} ===\n${r.output}`);
      entries.push(accountEntry(email, r));
    }
    if (merged) {
      // One merged JSON result, in the shape the model already knows (events + count + timeZone), every event tagged with its account,
      // and a per-account summary that names any account that could not be read (never a silent "0 events").
      const read = entries.map((e) => ({ accountEmail: e.accountEmail, accountLabel: e.accountLabel, ok: e.ok, data: e.data, reason: e.reason }));
      if (!read.some((p) => p.ok)) {
        return { status: 'failed', exitCode: null, output: `Could not read any Google calendar:\n${read.map((p) => `${p.accountLabel}: ${p.reason ?? 'the call failed'}`).join('\n')}`, resultCategory: `${toolName}_all_accounts`, connectorAccounts: entries };
      }
      const body = toolName === 'calendar_list_events' ? mergeCalendarListParts(read) : mergeAvailabilityParts(read, rest);
      return { status: 'succeeded', exitCode: 0, output: JSON.stringify(body), resultCategory: `${toolName}_all_accounts`, connectorAccounts: entries };
    }
    return { status: anyOk ? 'succeeded' : 'failed', exitCode: anyOk ? 0 : null, output: parts.join('\n\n'), resultCategory: `${toolName}_all_accounts`, connectorAccounts: entries };
  };
}

export function scopeGooglePrepare(prepare: ConnectorPrepare): ConnectorPrepare {
  return async (toolName, args, signal) => {
    const { account, rest } = takeAccount(args);
    if (!listGoogleAccounts().length) return prepare(toolName, rest, signal);
    if (toolName === RECURRING_TOOL) { const prepared = await prepare(toolName, rest, signal); return prepared.ok ? { ...prepared, arguments: { ...prepared.arguments, ...(account !== undefined ? { account } : {}) } } : prepared; }
    // A merged calendar read is not a change to one account: the executor reads every account (no account named, or "all").
    if (CALENDAR_MERGED_TOOLS.has(toolName)) {
      const asked = resolveGoogleAccount(account);
      if (asked.kind === 'all' || calendarDefault(toolName, account, asked).kind === 'all') {
        const prepared = await prepare(toolName, rest, signal);
        return prepared.ok ? { ...prepared, arguments: { ...prepared.arguments, ...(account !== undefined ? { account } : {}) } } : prepared;
      }
    }
    const choice = serviceDefault(toolName, account, resolveGoogleAccount(account));
    if (choice.kind === 'unknown') return { ok: false, reason: choice.reason };
    if (choice.kind === 'all') return { ok: false, reason: `${toolName} changes one Google account at a time. Name one: ${choice.accountEmails.map(accountLine).join(', ')}.` };
    const prepared = await runWithGoogleAccount(choice.accountEmail, () => prepare(toolName, rest, signal));
    if (!prepared.ok) return prepared;
    // Keep the resolved account in what the user approves, so execution runs on the same account.
    const withAccount = listGoogleAccounts().length > 1 || account !== undefined ? { ...prepared.arguments, account: choice.accountEmail } : prepared.arguments;
    const presentation = prepared.presentation && listGoogleAccounts().length > 1 ? { ...prepared.presentation, googleAccount: accountLine(choice.accountEmail) } : prepared.presentation;
    return { ok: true, arguments: withAccount, ...(presentation ? { presentation } : {}) };
  };
}

/** The account key a call works on (for per-account handles), or null for "all". */
export function accountKeyForCall(args: Record<string, unknown>): string | null {
  if (!listGoogleAccounts().length) return null;
  const choice = resolveGoogleAccount(args?.account);
  return choice.kind === 'one' ? choice.accountEmail : null;
}

/** A short turn fact when more than one Google account is connected; null otherwise. */
export function googleAccountsTurnFact(): string | null {
  const list = listGoogleAccounts();
  if (list.length < 2) return null;
  const lines = list.map((a) => `- ${a.label ? `${a.label}: ` : ''}${a.accountEmail}${a.primary ? ' (main account, used when none is named)' : ''}`);
  return [
    'GOOGLE ACCOUNTS connected (pass `account` to Gmail, Calendar, Drive and Google Tasks tools):',
    ...lines,
    'Use the same account for follow-up calls on a result (read a thread or attachment, change an event). When the user names an account ("my work calendar"), use it. When they do not and the answer could be in any account (a search, "what\'s on my calendar"), use account "all" and say which account each result came from. Changes (drafts, events) need one account: use the one the user meant, or ask.',
  ].join('\n');
}
