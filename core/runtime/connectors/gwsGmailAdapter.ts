/**
 * Gmail `probe`/`executor` for the Jarvis Connector Foundation
 * (`connectorDefinitions.ts`), backed by the pinned `gws` transport
 * (`gwsTransport.ts`) instead of a custom Gmail HTTP client.
 *
 * This file *is* the static allowlist required by the feasibility checkpoint:
 * exactly four typed Gmail tools map to a fixed, bounded set of
 * `gws <service> <resource> [sub-resource] <method>` invocations each, with a
 * narrow, typed argument builder. There is no passthrough of a model- or
 * caller-supplied service/resource/method/params — `gws`'s general-purpose
 * shape is never exposed past this module. `gmail_send_draft` never accepts
 * raw message content; it only ever sends a previously created, digest-bound
 * draft by ID (see `gmailDraftDigest.ts` and AI_OS_ARCHITECTURE.md "Gmail
 * draft-bound send safety"). Calendar and every other gws service remain
 * unreachable; adding one means adding another explicit entry here, not
 * widening what this module already accepts.
 *
 * Credential ownership: Jarvis/Desktop keeps the Gmail OAuth *refresh* token
 * in Electron `safeStorage` and mints a short-lived *access* token, pushed
 * into this Core process's `gmailAccessTokenStore.ts` over an authenticated
 * loopback HTTP call (never Core's env — env is fixed at spawn time and a
 * refresh must not require restarting Core). This module reads the current
 * token and account email fresh on every call and forwards only the token,
 * only via `GOOGLE_WORKSPACE_CLI_TOKEN` in a from-scratch child environment
 * (`gwsTransport.ts`). It never persists a token, never accepts one as a tool
 * argument, and never calls `gws auth login`/`export`.
 */
import * as path from 'node:path';
import type { ConnectorExecutor, ConnectorPrepare, ConnectorProbe } from './connectorCapability';
import { analyzeInbox, applyPlan, planChanges, prepareOrganizeAction, undoPlan, type GmailOrganizeStore, type OrganizeEnv } from './gmailOrganize';
import { readPaymentNotes } from './gmailPayments';
import { zoneNow } from '../whereabouts';
import { createTask, nextBatch, settleTaskBatch, taskStatus, type GmailTaskStore } from './gmailTask';
import { joinPages } from '../repeatedPages';
import { deliverAttachment } from '../mailAttachmentSave';
import type { ToolExecutionResult } from '../toolRunner';
import {
  GWS_PINNED_SHA256_WINDOWS_X64,
  ATTACHMENT_MAX_OUTPUT_CHARS,
  parseGwsJson,
  resolveGwsBinaryPath,
  runGws,
  verifyPinnedBinary,
} from './gwsTransport';
import { documentFacts, documentsTable, keyLines, sumTotals, type DocumentFacts } from './gmailDocumentFacts';
import { summarizeGmailMessage, summarizeGmailThread, type GmailApiMessage, type GmailApiThread } from './gmailMime';
import { extractPdfFromBytes } from '../../attachments/documentExtraction';
import { GMAIL_ATTACHMENT_HANDLE_PREFIX, OpaqueHandleRegistry } from '../opaqueHandles';
import {
  buildGmailSendPresentation,
  canonicalizeGmailDraft,
  computeGmailDraftDigest,
  type GmailDraftContent,
} from './gmailDraftDigest';

const MAX_LIST_RESULTS = 50;
const DEFAULT_LIST_RESULTS = 15;
/** Most messages one model-initiated `gmail_search` returns; more come through `nextPageToken`. */
const MODEL_SEARCH_PAGE = 15;
/** `gmail_search` bounds not just the list page but how many per-message
 * metadata lookups it will perform to build useful (subject/from/snippet)
 * results — Gmail's `messages.list` response carries only IDs, so a search
 * that "shows results" costs one `list` plus up to this many `get` calls. */
const MAX_METADATA_LOOKUPS = MAX_LIST_RESULTS;
/** Bounded fan-out for Gmail search's per-message metadata lookups: a search
 *  costs one `list` plus up to MAX_METADATA_LOOKUPS independent `get` calls, so
 *  fetch at most this many in parallel instead of strictly one at a time. Kept
 *  small so a single search never floods the account's API quota. */
export const MAX_METADATA_CONCURRENCY = 5;
/** The same for all searches together: several accounts, or several searches of one step, run at the same time. */
export const MAX_METADATA_TOTAL = 15;
let lookupsRunning = 0;
const lookupsWaiting: Array<() => void> = [];
async function inLookupSlot<T>(run: () => Promise<T>): Promise<T> {
  // A finished lookup hands its place on, so the count never passes the limit.
  if (lookupsRunning >= MAX_METADATA_TOTAL) await new Promise<void>((resolve) => { lookupsWaiting.push(resolve); });
  else lookupsRunning += 1;
  try { return await run(); } finally {
    const next = lookupsWaiting.shift();
    if (next) next(); else lookupsRunning -= 1;
  }
}

export type { GmailDraftContent };

/** A previously recorded draft binding, as `gmailDraftBindings.ts` returns it
 * — declared locally so this runtime module never imports from `core/domain`
 * (adapters are called by domain, never the reverse). */
export interface StoredGmailDraftBinding extends GmailDraftContent {
  digest: string;
}

export interface GwsGmailDraftBindingStore {
  record(content: GmailDraftContent): StoredGmailDraftBinding;
  get(draftId: string): StoredGmailDraftBinding | undefined;
}

export interface GwsGmailAdapterConfig {
  /** Reads the current short-lived access token, or `null` if none/expired. */
  getAccessToken: () => string | null;
  /** The connected Google account's email, or `null` if none connected. */
  getAccountEmail: () => string | null;
  /** Core-owned directory for gws's non-secret Discovery-schema cache. */
  configDir: string;
  bindings: GwsGmailDraftBindingStore;
  /** Inbox organization (analysis, bulk preview, approved label changes, undo). Absent = those tools report not available. */
  organize?: {
    /** What the user may be told about notifications right now (from the delivery outbox); absent = nothing verified. */
    notifyCapability?: () => { canNotify: boolean; statement: string };
    store: GmailOrganizeStore;
    /** Durable multi-batch tasks. Absent = the task tools report not available. */
    tasks?: GmailTaskStore;
    /** True only when Google granted gmail.modify for the current token. */
    hasModifyScope: () => boolean;
    onProgress?: OrganizeEnv['onProgress'];
    /** Clock for the analysis time budget. Tests only. */
    now?: () => number;
  };
  /** Overridable for tests; production always uses `resolveGwsBinaryPath()`. */
  binaryPath?: string;
  expectedSha256?: string;
  timeoutMs?: number;
  /** Injectable for tests, exactly like `probe`/`executor` elsewhere in the
   * connector foundation — production always uses the real `runGws`, which
   * actually spawns the pinned binary. Tests substitute a fake to prove the
   * allowlist/error-mapping logic without a real `gws` process. */
  runGwsFn?: typeof runGws;
  /** User's IANA zone for rendering message times. Defaults to the host's. */
  timeZone?: () => string;
  /** Rate-limit wait. Tests only. */
  sleepMs?: CallDeps['sleepMs'];
}

export function resolveBinary(config: GwsGmailAdapterConfig): { ok: true; path: string } | { ok: false; reason: string } {
  const binaryPath = config.binaryPath ?? resolveGwsBinaryPath();
  if (!binaryPath) return { ok: false, reason: 'gws binary is not staged (KARKEDIKHA_GWS_BIN is not set)' };
  const check = verifyPinnedBinary(binaryPath, config.expectedSha256 ?? GWS_PINNED_SHA256_WINDOWS_X64);
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true, path: check.path };
}

export function errorReasonFromParsed(parsed: ReturnType<typeof parseGwsJson>, stderr: string, exitCode: number | null): string {
  if (parsed.ok) {
    const data = parsed.data as { error?: { code?: number; message?: string; reason?: string } } | null;
    if (data && typeof data === 'object' && data.error) {
      return `gws ${data.error.reason ?? 'error'} (${data.error.code ?? exitCode}): ${data.error.message ?? 'no message'}`;
    }
    return `gws exited ${exitCode} with an unexpected JSON shape`;
  }
  return stderr.trim() ? `${parsed.reason}: ${stderr.trim()}` : parsed.reason;
}

export interface CallDeps {
  binaryPath: string;
  accessToken: string;
  configDir: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  runGwsFn: typeof runGws;
  timeZone?: string;
  /** Waits between rate-limit retries. Tests only; production sleeps for real. */
  sleepMs?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export type GwsCallOutcome = { ok: true; data: unknown } | { ok: false; result: ToolExecutionResult };

const RATE_LIMIT_SIGNAL = /\b429\b|rateLimitExceeded|userRateLimitExceeded|too many requests/i;
const RATE_LIMIT_ATTEMPTS = 4;
/** Longest wait done inside one call. A longer Retry-After is returned to the caller to schedule instead of blocking the turn. */
const RATE_LIMIT_MAX_INLINE_WAIT_MS = 30_000;

/** Google reports the wait either as "Retry-After: 12" or as "Retry after 2026-11-03T10:00:00.000Z". Null when absent. */
export function parseRetryAfterMs(text: string, nowMs: number): number | null {
  const stamp = /retry[- ]after[:\s]+(\d{4}-\d\d-\d\dT[\d:.]+Z)/i.exec(text);
  if (stamp) {
    const at = Date.parse(stamp[1]);
    if (Number.isFinite(at)) return Math.max(0, at - nowMs);
  }
  const seconds = /retry[- ]after[:\s]+(\d+(?:\.\d+)?)\b(?!-)/i.exec(text);
  return seconds ? Math.round(Number(seconds[1]) * 1000) : null;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/** Retries a call that Google rate-limited, honouring Retry-After, with backoff when none is given. */
export async function callGws(deps: CallDeps, args: string[], resultCategoryOnFailure: string, options: { allowEmptyOutput?: boolean; maxOutputChars?: number; timeoutMs?: number } = {}): Promise<GwsCallOutcome> {
  let outcome = await callGwsOnce(deps, args, resultCategoryOnFailure, options);
  for (let attempt = 1; attempt < RATE_LIMIT_ATTEMPTS && !outcome.ok && RATE_LIMIT_SIGNAL.test(outcome.result.output); attempt += 1) {
    const requested = parseRetryAfterMs(outcome.result.output, Date.now());
    const waitMs = requested ?? Math.min(RATE_LIMIT_MAX_INLINE_WAIT_MS, 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
    if (waitMs > RATE_LIMIT_MAX_INLINE_WAIT_MS) break;
    await (deps.sleepMs ?? defaultSleep)(waitMs, deps.signal);
    if (deps.signal?.aborted) return { ok: false, result: { status: 'failed', exitCode: null, output: 'cancelled', resultCategory: 'gws_cancelled' } };
    outcome = await callGwsOnce(deps, args, resultCategoryOnFailure, options);
  }
  if (!outcome.ok && RATE_LIMIT_SIGNAL.test(outcome.result.output)) {
    const retryAfterMs = parseRetryAfterMs(outcome.result.output, Date.now());
    return { ok: false, result: { ...outcome.result, resultCategory: 'gws_rate_limited', output: `${outcome.result.output}${retryAfterMs !== null ? ` [retryAfterMs=${retryAfterMs}]` : ''}` } };
  }
  return outcome;
}

async function callGwsOnce(deps: CallDeps, args: string[], resultCategoryOnFailure: string, options: { allowEmptyOutput?: boolean; maxOutputChars?: number; timeoutMs?: number }): Promise<GwsCallOutcome> {
  const result = await deps.runGwsFn({
    binaryPath: deps.binaryPath,
    args,
    accessToken: deps.accessToken,
    configDir: deps.configDir,
    signal: deps.signal,
    timeoutMs: options.timeoutMs ?? deps.timeoutMs,
    ...(options.maxOutputChars ? { maxOutputChars: options.maxOutputChars } : {}),
  });
  if (result.aborted) {
    return { ok: false, result: { status: 'failed', exitCode: null, output: 'cancelled', resultCategory: 'gws_cancelled' } };
  }
  if (result.timedOut) {
    return { ok: false, result: { status: 'failed', exitCode: null, output: `gws timed out after ${deps.timeoutMs ?? 20_000}ms`, resultCategory: 'gws_timeout' } };
  }
  // Some Google methods (e.g. Calendar events.delete) legitimately answer 204 with no body.
  if (options.allowEmptyOutput && result.exitCode === 0 && !result.stdout.trim()) return { ok: true, data: null };
  const parsed = parseGwsJson(result.stdout);
  if (result.exitCode === 0 && parsed.ok) return { ok: true, data: parsed.data };
  return {
    ok: false,
    result: { status: 'failed', exitCode: result.exitCode, output: errorReasonFromParsed(parsed, result.stderr, result.exitCode), resultCategory: resultCategoryOnFailure },
  };
}

export function succeeded(resultCategory: string, output: unknown): ToolExecutionResult {
  return { status: 'succeeded', exitCode: 0, output: JSON.stringify(output), resultCategory };
}

/** A write's own read-back, shaped for judgeTurn (carried as ToolExecutionResult.verification). */
export type ReadBack = NonNullable<ToolExecutionResult['verification']>;

/** The stored thing was read back and matches what was requested. */
export function readBackMatched(...names: string[]): ReadBack {
  return { ok: true, coversObjective: true, checks: names.map((name) => ({ name, ok: true })) };
}

/** The read-back did not confirm the write: `passed` checks held, `failed` ones did not. */
export function readBackFailed(detail: string, passed: string[], failed: string[]): ReadBack {
  return { ok: false, checks: [...passed.map((name) => ({ name, ok: true })), ...failed.map((name) => ({ name, ok: false, detail }))], detail };
}

export function invalidArgs(message: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output: message, resultCategory: 'gws_invalid_arguments' };
}

export function trimmedNonEmptyString(value: unknown): string | null {
  const s = typeof value === 'string' ? value.trim() : '';
  return s || null;
}

export function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

/**
 * Maps `items` through `fn` with at most `limit` lookups in flight at once,
 * resolving to results in the *original* order (each worker stores under its
 * own index, so the order never depends on which lookup finishes first). No
 * external concurrency library — the work is bounded and small, so a
 * self-managed pool is the minimal, honest shape.
 */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker()));
  return out;
}

let boundaryCounter = 0;
function freshBoundary(): string {
  boundaryCounter += 1;
  return `gmail-boundary-${Date.now()}-${boundaryCounter}`;
}

/** RFC 2822 message, base64url-encoded exactly as the Gmail API's
 * `drafts.create`/`drafts.send` `raw` field requires. Supports a plain-text
 * body, or a `multipart/alternative` plain+HTML body when `bodyHtml` is
 * given. No third-party MIME library — the shape needed here is small and
 * fully deterministic. */
function buildRawMessage(input: { to: string[]; cc: string[]; bcc: string[]; subject: string; bodyText: string; bodyHtml: string | null }): string {
  const headerLines = [
    `To: ${input.to.join(', ')}`,
    ...(input.cc.length ? [`Cc: ${input.cc.join(', ')}`] : []),
    ...(input.bcc.length ? [`Bcc: ${input.bcc.join(', ')}`] : []),
    `Subject: ${input.subject}`,
    'MIME-Version: 1.0',
  ];
  let body: string;
  if (input.bodyHtml) {
    const boundary = freshBoundary();
    headerLines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    body = [
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      input.bodyText,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      '',
      input.bodyHtml,
      `--${boundary}--`,
    ].join('\r\n');
  } else {
    headerLines.push('Content-Type: text/plain; charset="UTF-8"');
    body = input.bodyText;
  }
  const mime = [...headerLines, '', body].join('\r\n');
  return Buffer.from(mime, 'utf8').toString('base64url');
}

/** Splits a header value like `"Bob <bob@example.com>, carol@example.com"`
 * into individual address strings. A best-effort comma split — sufficient
 * for the simple address lists this connector's own drafts produce; it does
 * not attempt full RFC 5322 address-list parsing of arbitrary inbound mail. */
function splitAddressList(headerValue: string): string[] {
  return headerValue
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Gmail matches whole words, so "Acme" never finds "Acmes" and the reverse. When a search finds nothing, these are the queries that
 * differ from it by the singular or plural form of ONE plain word (a word with no operator, quote, digit or other punctuation).
 * Nothing about a particular name is known here; the original query always runs first and its result is reported as given.
 */
/** The other singular/plural form of a plain word: with or without a final -s, and German -en (Rechnungen -> Rechnung). Null when unsure. */
function otherForm(word: string): string | null {
  if (/ss$/i.test(word)) return null;
  if (/s$/i.test(word)) return word.slice(0, -1);
  if (/[a-zäöüß]{5,}en$/i.test(word)) return word.slice(0, -2);
  return `${word}s`;
}

export function wordFormVariants(query: string): string[] {
  const parts = query.split(/(\s+)/);
  const variants: string[] = [];
  parts.forEach((part, i) => {
    if (!/^[\p{L}]{4,}$/u.test(part) || /^(?:and|or|not|from|to|cc|bcc|subject|after|before|label|is|has|in)$/i.test(part)) return;
    const alt = otherForm(part);
    if (alt) variants.push(parts.map((p, j) => (j === i ? alt : p)).join(''));
  });
  const singles = variants.slice(0, 3);
  // Both words in the other form at once ("Conficar Rechnungen" -> "Conficars Rechnung"): one change at a time can never match that.
  const everyWord = parts.map((p) => (!/^[\p{L}]{4,}$/u.test(p) || /^(?:and|or|not|from|to|cc|bcc|subject|after|before|label|is|has|in)$/i.test(p) ? p : otherForm(p) ?? p)).join('');
  if (variants.length > 1 && everyWord !== query && !singles.includes(everyWord)) singles.push(everyWord);
  return singles;
}

async function runGmailSearch(args: Record<string, unknown>, deps: CallDeps): Promise<ToolExecutionResult> {
  const requested = Number(args.maxResults);
  const maxResults = Number.isFinite(requested) && requested > 0
    ? Math.min(Math.floor(requested), MAX_LIST_RESULTS)
    : DEFAULT_LIST_RESULTS;
  const params: Record<string, unknown> = { userId: 'me', maxResults };
  const query = trimmedNonEmptyString(args.query);
  if (query) params.q = query;
  const pageToken = trimmedNonEmptyString(args.pageToken);
  const includeAttachments = args.includeAttachments === true;
  if (pageToken) params.pageToken = pageToken;

  type ListData = { messages?: Array<{ id?: string; threadId?: string }>; resultSizeEstimate?: number; nextPageToken?: string } | null;
  const listOutcome = await callGws(deps, ['gmail', 'users', 'messages', 'list', '--params', JSON.stringify(params)], 'gmail_search_failed');
  if (!listOutcome.ok) return listOutcome.result;
  let listData = listOutcome.data as ListData;
  let stubs = (listData?.messages ?? []).filter((m) => typeof m.id === 'string');
  // Nothing found for the words as written: try the other singular/plural form of one word at a time, and say so.
  let retriedWith: string | null = null;
  if (!stubs.length && query && !pageToken) {
    for (const variant of wordFormVariants(query)) {
      const retry = await callGws(deps, ['gmail', 'users', 'messages', 'list', '--params', JSON.stringify({ ...params, q: variant })], 'gmail_search_failed');
      if (!retry.ok) continue;
      const retryData = retry.data as ListData;
      const retryStubs = (retryData?.messages ?? []).filter((m) => typeof m.id === 'string');
      if (retryStubs.length) { listData = retryData; stubs = retryStubs; retriedWith = variant; break; }
    }
  }

  const lookups = stubs.slice(0, MAX_METADATA_LOOKUPS);
  const resolved = await mapWithConcurrency(lookups, MAX_METADATA_CONCURRENCY, (stub) => inLookupSlot(async () => {
    const getParams = {
      userId: 'me',
      id: stub.id,
      ...(includeAttachments ? { format: 'full' } : { format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] }),
    };
    // A full-format message (its attachment list) can be a few hundred KB: the 8 s default timed out 3 of ~200 lookups on the installed app.
    const lookupOptions = includeAttachments ? { timeoutMs: 30_000 } : {};
    let outcome = await callGws(deps, ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify(getParams)], 'gmail_search_metadata_failed', lookupOptions);
    // One failed lookup (a timeout, a dropped connection) must not silently remove a message from a list the user will total: try once more.
    if (!outcome.ok && !deps.signal?.aborted) outcome = await callGws(deps, ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify(getParams)], 'gmail_search_metadata_failed', lookupOptions);
    if (!outcome.ok) return null; // still failed: no slot; it is counted and reported below (and by the collector's coverage)
    const summary = summarizeGmailMessage(outcome.data as GmailApiMessage, deps.timeZone);
    return {
      id: summary.id || String(stub.id),
      threadId: summary.threadId || String(stub.threadId ?? ''),
      subject: summary.subject,
      from: summary.from,
      date: summary.date,
      receivedAt: summary.receivedAt,
      receivedLocal: summary.receivedLocal,
      snippet: summary.snippet,
      // Gmail's own labels (INBOX, UNREAD, STARRED, CATEGORY_PROMOTIONS…) let a briefing triage without guessing.
      labels: Array.isArray((outcome.data as GmailApiMessage).labelIds) ? (outcome.data as GmailApiMessage).labelIds! : [],
      // Only when asked for: each attachment's id, name, type and size, ready for gmail_read_attachment with this message's id.
      ...(includeAttachments ? { attachments: summary.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, size: a.size })) } : {}),
    };
  }));
  // Keep the user-facing list in the same order as the `list` returned; drop the
  // slots that failed so `failedLookups` stays an honest count of what was lost.
  const results = resolved.filter((r): r is NonNullable<typeof r> => r !== null);
  const failedLookups = lookups.length - results.length;
  const listed = stubs.length;
  const moreAvailable = Boolean(listData?.nextPageToken);
  // Gmail's resultSizeEstimate is only an estimate; when the list fit on one page (no nextPageToken) the listed count is exact.
  let matched = moreAvailable ? Math.max(Number(listData?.resultSizeEstimate) || 0, listed) : listed;
  let matchedIsExact = !moreAvailable;
  if (moreAvailable) {
    // The two common "how many unread" questions have an exact answer from Gmail's own label counters.
    const normalized = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ');
    const labelId = normalized === 'in:inbox is:unread' ? 'INBOX' : normalized === 'is:unread' ? 'UNREAD' : null;
    if (labelId) {
      const label = await callGws(deps, ['gmail', 'users', 'labels', 'get', '--params', JSON.stringify({ userId: 'me', id: labelId })], 'gmail_label_count_failed');
      if (label.ok) {
        const data = label.data as { messagesUnread?: number; messagesTotal?: number } | null;
        const exact = labelId === 'INBOX' ? data?.messagesUnread : data?.messagesTotal;
        if (typeof exact === 'number' && exact >= listed) { matched = exact; matchedIsExact = true; }
      }
    }
  }
  const counts = { matched, matchedIsExact, listed, shown: results.length, failedLookups, timeZone: deps.timeZone };
  const nextPageToken = typeof listData?.nextPageToken === 'string' ? listData.nextPageToken : undefined;
  const retryNote = retriedWith ? `No message matched "${query}"; these match "${retriedWith}" (the other singular/plural form). Tell the user which spelling matched. ` : '';
  const note = retryNote + (results.length === matched && !pageToken
    ? `All ${matched} matching message(s) are shown.`
    : `Showing ${results.length} of ${matchedIsExact ? matched : `about ${matched}`} matching message(s)${failedLookups ? `; ${failedLookups} could not be loaded` : ''}${moreAvailable ? '; more exist: call gmail_search again with the same query and pageToken set to nextPageToken until nextPageToken is absent' : ''}. State both numbers; do not present the shown count as the total.`);
  return succeeded('gmail_search_succeeded', { results, truncated: moreAvailable || listed > lookups.length, counts, ...(nextPageToken ? { nextPageToken } : {}), ...(retriedWith ? { retriedWith } : {}), note });
}

async function runGmailReadThread(args: Record<string, unknown>, deps: CallDeps, account: string): Promise<ToolExecutionResult> {
  let threadId = trimmedNonEmptyString(args.threadId);
  if (!threadId) return invalidArgs('gmail_read_thread: "threadId" is required');
  const read = (id: string) => callGws(deps, ['gmail', 'users', 'threads', 'get', '--params', JSON.stringify({ userId: 'me', id, format: 'full' })], 'gmail_read_thread_failed');
  let outcome = await read(threadId);
  // The id of a later message looks like a thread id and is none: the message knows its thread.
  if (!outcome.ok && /\b404\b|notFound/i.test(outcome.result.output)) {
    const message = await callGws(deps, ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify({ userId: 'me', id: threadId, format: 'minimal' })], 'gmail_read_thread_failed');
    const its = message.ok ? (message.data as { threadId?: unknown } | null)?.threadId : undefined;
    if (typeof its === 'string' && its && its !== threadId) { threadId = its; outcome = await read(its); }
  }
  if (!outcome.ok) return outcome.result;
  const messages = summarizeGmailThread(outcome.data as GmailApiThread, deps.timeZone);
  return succeeded('gmail_read_thread_succeeded', { threadId, link: `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${encodeURIComponent(threadId)}`, messages });
}

/**
 * Read one message's attachment list (the same messages.get call gmail_search makes) and resolve a reference to it with
 * the shared handle rules: handle, exact id, then a file name naming exactly one attachment. A failure carries the
 * message's attachments as fresh handles, so the model's next call can pick one.
 */
async function resolveAttachmentFromMessage(deps: CallDeps, messageId: string, ref: string, filenameHint: string): Promise<{ ok: true; id: string; filename?: string; mimeType?: string } | { ok: false; result: ToolExecutionResult }> {
  const got = await callGws(deps, ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify({ userId: 'me', id: messageId, format: 'full' })], 'gmail_read_attachment_failed', { timeoutMs: 30_000 });
  if (!got.ok) return { ok: false, result: got.result };
  const attachments = summarizeGmailMessage(got.data as GmailApiMessage, deps.timeZone).attachments.filter((a) => a.id);
  const registry = new OpaqueHandleRegistry(GMAIL_ATTACHMENT_HANDLE_PREFIX);
  registry.register('message', attachments.map((a) => ({ id: a.id, label: a.filename, mimeType: a.mimeType, size: a.size })));
  const resolved = registry.resolve('message', ref, filenameHint);
  if (resolved.ok) return { ok: true, id: resolved.id, ...(resolved.item.label ? { filename: resolved.item.label } : {}), ...(resolved.item.mimeType ? { mimeType: resolved.item.mimeType } : {}) };
  // File names only: handles are issued per conversation by the engine, so the adapter never numbers attachments itself.
  const list = resolved.candidates.map((c) => c.label ?? '(no name)').join('; ') || 'none';
  const why = resolved.reason === 'ambiguous_label'
    ? `message ${messageId} has more than one attachment with that name, so none was picked`
    : `that attachment is not in message ${messageId}`;
  return { ok: false, result: { status: 'failed', exitCode: null, resultCategory: 'gmail_attachment_not_found', output: `${why}. Its attachments: ${list}. Call gmail_read_thread for this message to get their handles, or pass a file name that appears exactly once.` } };
}

/** The bytes of one attachment, given to the approved save and to nothing else: they are in no result and no record. */
async function runGmailFetchAttachment(args: Record<string, unknown>, deps: CallDeps): Promise<ToolExecutionResult> {
  const messageId = trimmedNonEmptyString(args.messageId); const id = trimmedNonEmptyString(args.attachmentId); const key = trimmedNonEmptyString(args.saveKey);
  if (!messageId || !id || !key) return invalidArgs('gmail_fetch_attachment: messageId, attachmentId and saveKey are required');
  const got = await callGws(deps, ['gmail', 'users', 'messages', 'attachments', 'get', '--params', JSON.stringify({ userId: 'me', messageId, id })], 'gmail_save_attachment_failed', { maxOutputChars: ATTACHMENT_MAX_OUTPUT_CHARS, timeoutMs: 120_000 });
  if (!got.ok) return got.result;
  const data = got.data as { size?: number; data?: string } | null;
  if (!data?.data) return { status: 'failed', exitCode: null, output: 'Gmail delivered no content for this attachment; nothing was saved', resultCategory: 'gmail_save_attachment_failed' };
  return deliverAttachment(key, Buffer.from(data.data, 'base64url'), typeof data.size === 'number' ? data.size : null);
}

/** A file up to this length is read whole, also when less was asked for: of several tickets in one file, those in the middle were cut away and too few were counted. */
const WHOLE_FILE_CHARS = 12_000;

async function runGmailReadAttachment(args: Record<string, unknown>, deps: CallDeps): Promise<ToolExecutionResult> {
  const messageId = trimmedNonEmptyString(args.messageId);
  const attachmentId = trimmedNonEmptyString(args.attachmentId);
  if (!messageId || !attachmentId) {
    return invalidArgs('gmail_read_attachment: "messageId" (the id of the message, from gmail_read_thread messages[].id, not the threadId) and "attachmentId" (messages[].attachments[].id) are both required');
  }
  let filename = trimmedNonEmptyString(args.filename) || 'attachment';
  let mimeType = trimmedNonEmptyString(args.mimeType) || '';
  if (!mimeType && filename.toLowerCase().endsWith('.pdf')) {
    mimeType = 'application/pdf';
  }

  // P1 2026-12-01: a file name, or the message id given as the attachment id, is resolved from one fresh read of this
  // message (a unique name only). Handles are resolved by the engine's per-conversation registry, bound to their account
  // and message; the adapter never maps a handle to an attachment by position (opaqueHandles.ts).
  let resolvedId = attachmentId;
  const needsLookup = attachmentId === messageId || (attachmentId.length < 200 && /\.[a-z0-9]{2,5}$/i.test(attachmentId));
  if (needsLookup) {
    const found = await resolveAttachmentFromMessage(deps, messageId, attachmentId, trimmedNonEmptyString(args.filename) ?? '');
    if (!found.ok) return found.result;
    resolvedId = found.id;
    if (!trimmedNonEmptyString(args.filename) && found.filename) filename = found.filename;
    if (!mimeType && found.mimeType) mimeType = found.mimeType;
  }
  const params = { userId: 'me', messageId, id: resolvedId };
  const outcome = await callGws(deps, ['gmail', 'users', 'messages', 'attachments', 'get', '--params', JSON.stringify(params)], 'gmail_read_attachment_failed', { maxOutputChars: ATTACHMENT_MAX_OUTPUT_CHARS, timeoutMs: 60_000 });
  if (!outcome.ok) {
    // A mis-copied or invented id: never guess. Read the message once and give the model its attachment handles.
    if (!needsLookup && /invalid attachment token|invalid.{0,20}attachment/i.test(String(outcome.result.output ?? ''))) {
      const listed = await resolveAttachmentFromMessage(deps, messageId, '\u0000no-match', '');
      if (!listed.ok) return listed.result;
    }
    return outcome.result;
  }

  const data = outcome.data as { size?: number; data?: string } | null;
  const rawData = data?.data;
  if (!rawData) {
    return succeeded('gmail_read_attachment_succeeded', {
      messageId,
      attachmentId,
      filename,
      mimeType,
      size: data?.size ?? 0,
      extractedText: null,
      status: 'empty_attachment',
    });
  }

  let buffer: Buffer;
  try {
    const normalized = rawData.replace(/-/g, '+').replace(/_/g, '/');
    buffer = Buffer.from(normalized, 'base64');
  } catch (err: any) {
    return succeeded('gmail_read_attachment_succeeded', {
      messageId,
      attachmentId,
      filename,
      mimeType,
      size: data?.size ?? 0,
      extractedText: null,
      status: 'decode_error',
      error: err?.message,
    });
  }

  if (!mimeType || mimeType === 'application/octet-stream') {
    if (filename.toLowerCase().endsWith('.pdf')) mimeType = 'application/pdf';
    else if (filename.toLowerCase().endsWith('.txt') || filename.toLowerCase().endsWith('.csv') || filename.toLowerCase().endsWith('.json') || filename.toLowerCase().endsWith('.md')) mimeType = 'text/plain';
  }

  let extractedText: string | null = null;
  let pageCount: number | null = null;
  let truncated = false;

  try {
    if (mimeType === 'application/pdf') {
      const extraction = await extractPdfFromBytes(new Uint8Array(buffer));
      if (extraction) {
        pageCount = extraction.pageCount;
        extractedText = joinPages(extraction.sections.map((s) => s.text));
        truncated = extraction.sections.some((s) => s.text.length > 0 && s.charEnd >= 2_000_000);
      }
    } else if (mimeType.startsWith('text/') || mimeType === 'application/json') {
      extractedText = buffer.toString('utf8');
      if (extractedText.length > 50_000) {
        extractedText = extractedText.slice(0, 50_000);
        truncated = true;
      }
    } else {
      return succeeded('gmail_read_attachment_succeeded', {
        messageId,
        attachmentId,
        filename,
        mimeType,
        size: buffer.length,
        extractedText: null,
        status: 'unsupported_format',
        note: `Attachment format '${mimeType}' is not supported for text extraction.`,
      });
    }
  } catch (err: any) {
    return succeeded('gmail_read_attachment_succeeded', {
      messageId,
      attachmentId,
      filename,
      mimeType,
      size: buffer.length,
      extractedText: null,
      status: 'extraction_failed',
      error: err?.message,
    });
  }

  const printedLines = extractedText ? keyLines(extractedText) : []; // from the whole text, before the middle is cut for the model
  const requestedChars = Number(args.maxChars);
  const limit = Number.isFinite(requestedChars) && requestedChars >= 1_000 ? Math.min(Math.max(Math.floor(requestedChars), WHOLE_FILE_CHARS), 50_000) : WHOLE_FILE_CHARS;
  const textChars = extractedText?.length ?? 0;
  if (extractedText && textChars > limit) {
    const head = Math.floor(limit * 0.65);
    extractedText = `${extractedText.slice(0, head)}
…[${textChars - limit} characters omitted from the middle; call again with a larger maxChars to read more]…
${extractedText.slice(textChars - (limit - head))}`;
    truncated = true;
  }
  return succeeded('gmail_read_attachment_succeeded', {
    messageId,
    attachmentId,
    filename,
    mimeType,
    size: buffer.length,
    pageCount,
    textChars,
    // The printed lines that carry labels, dates and amounts: what to quote for an invoice, without the whole document.
    keyLines: printedLines,
    extractedText,
    truncated,
    status: 'extracted',
  });
}

/** Most messages one collect call pages through, and most documents it reads: bounded, and the coverage line says when either bound was hit. */
const COLLECT_MAX_MESSAGES = 200;
const COLLECT_MAX_DOCUMENTS = 100;
const COLLECT_READ_CONCURRENCY = 3;

/**
 * Every document attached to the mail a query finds, read locally: pages through the search until it ends, reads each PDF or text
 * attachment, and returns for each one the printed number, date and total with the lines they came from, plus a coverage line.
 * It is the same two read-only calls the model could make one by one (gmail_search, gmail_read_attachment), run to completion
 * so that "all my invoices" does not depend on the model remembering to turn every page and open every file.
 */
async function runGmailCollectDocuments(args: Record<string, unknown>, deps: CallDeps): Promise<ToolExecutionResult> {
  const query = trimmedNonEmptyString(args.query);
  if (!query) return invalidArgs('gmail_collect_documents: "query" is required, e.g. "Rechnung after:2026/01/01 has:attachment"');
  const requestedMax = Number(args.maxDocuments);
  const maxDocuments = Number.isFinite(requestedMax) && requestedMax > 0 ? Math.min(Math.floor(requestedMax), COLLECT_MAX_DOCUMENTS) : COLLECT_MAX_DOCUMENTS;

  type Hit = { id: string; threadId: string; subject: string; from: string; receivedAt: string | null; receivedLocal: string | null; attachments?: Array<{ id: string; filename: string; mimeType: string; size: number }> };
  const hits: Hit[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  let retriedWith: string | null = null;
  let effectiveQuery = query;
  let moreExists = false;
  let messagesNotLoaded = 0;
  do {
    const page = await runGmailSearch({ query: effectiveQuery, maxResults: 50, includeAttachments: true, ...(pageToken ? { pageToken } : {}) }, deps);
    if (page.status !== 'succeeded') return page;
    const data = JSON.parse(page.output) as { results: Hit[]; nextPageToken?: string; retriedWith?: string; counts?: { failedLookups?: number } };
    pages += 1;
    messagesNotLoaded += Number(data.counts?.failedLookups) || 0;
    hits.push(...data.results);
    // The search found nothing as written but matched in its other spelling: every later page is asked with that one.
    if (data.retriedWith && !retriedWith) { retriedWith = data.retriedWith; effectiveQuery = data.retriedWith; }
    pageToken = data.nextPageToken;
    moreExists = Boolean(pageToken) && hits.length >= COLLECT_MAX_MESSAGES;
  } while (pageToken && hits.length < COLLECT_MAX_MESSAGES);

  const readable = (a: { mimeType: string; filename: string }) => /pdf|text\//i.test(a.mimeType) || /\.(?:pdf|txt|csv)$/i.test(a.filename);
  const jobs = hits.flatMap((h) => (h.attachments ?? []).filter(readable).map((a) => ({ hit: h, attachment: a })));
  const withAttachments = new Set(jobs.map((j) => j.hit.id)).size;
  const selected = jobs.slice(0, maxDocuments);
  const documents = await mapWithConcurrency(selected, COLLECT_READ_CONCURRENCY, async ({ hit, attachment }) => {
    const read = await runGmailReadAttachment({ messageId: hit.id, attachmentId: attachment.id, filename: attachment.filename, mimeType: attachment.mimeType, maxChars: 50_000 }, deps);
    const base = { messageId: hit.id, attachmentId: attachment.id, subject: hit.subject, from: hit.from, receivedAt: hit.receivedAt, receivedLocal: hit.receivedLocal, filename: attachment.filename };
    if (read.status !== 'succeeded') return { ...base, status: 'read_failed', error: read.output.slice(0, 200), facts: null as DocumentFacts | null, keyLines: [] as string[] };
    const body = JSON.parse(read.output) as { extractedText: string | null; status: string };
    if (!body.extractedText) return { ...base, status: body.status, facts: null as DocumentFacts | null, keyLines: [] as string[] };
    return { ...base, status: 'read', facts: documentFacts(body.extractedText), keyLines: keyLines(body.extractedText, 12) };
  });
  documents.sort((a, b) => String(a.receivedAt ?? '').localeCompare(String(b.receivedAt ?? '')));
  const readCount = documents.filter((d) => d.status === 'read').length;
  const coverage = {
    pagesFetched: pages,
    messagesFound: hits.length,
    messagesNotLoaded,
    messagesWithReadableAttachments: withAttachments,
    documentsRead: readCount,
    documentsNotRead: documents.length - readCount,
    documentsSkippedByLimit: jobs.length - selected.length,
    complete: !moreExists && messagesNotLoaded === 0 && jobs.length === selected.length && documents.length === readCount,
  };
  const note = coverage.complete
    ? `All ${hits.length} message(s) matching the query were listed and all ${readCount} attachment(s) were read.`
    : `Not complete: ${[moreExists ? `the query has more than ${COLLECT_MAX_MESSAGES} messages (narrow it, for example with a date range)` : '', coverage.documentsSkippedByLimit ? `${coverage.documentsSkippedByLimit} attachment(s) were not opened because of the ${maxDocuments}-document limit` : '', coverage.documentsNotRead ? `${coverage.documentsNotRead} attachment(s) could not be read (see status)` : '', messagesNotLoaded ? `${messagesNotLoaded} matching message(s) could not be loaded, so their documents are missing from the list and from the total` : ''].filter(Boolean).join('; ')}. Say so.`;
  return succeeded('gmail_collect_documents_succeeded', {
    query, ...(retriedWith ? { retriedWith } : {}), coverage, note,
    totals: { ...sumTotals(documents.map((d) => d.facts?.total)), note: 'Computed by Pandesh from the totals that were found; report this figure, do not add the amounts up yourself. Documents whose total was not found are not in it.' },
    table: documentsTable(documents.map((d) => ({ receivedLocal: d.receivedLocal, subject: d.subject, filename: d.filename, facts: d.facts, status: d.status, messageId: d.messageId }))),
    documents,
  });
}

/**
 * Re-reads a draft from Gmail as digest-comparable content. Gmail never echoes Bcc, so the caller's own Bcc is used.
 * Shared by the create read-back and the send pre-check, so both compare the same thing.
 */
async function getDraft(
  deps: CallDeps,
  accountEmail: string,
  draftId: string,
  bcc: string[],
  failureCategory: string,
): Promise<{ ok: true; content: GmailDraftContent } | { ok: false; result: ToolExecutionResult }> {
  const getOutcome = await callGws(
    deps,
    ['gmail', 'users', 'drafts', 'get', '--params', JSON.stringify({ userId: 'me', id: draftId, format: 'full' })],
    failureCategory,
  );
  if (!getOutcome.ok) return { ok: false, result: getOutcome.result };
  const draftData = getOutcome.data as { id?: string; message?: GmailApiMessage } | null;
  const message = draftData?.message;
  if (!message) {
    return { ok: false, result: { status: 'failed', exitCode: null, output: 'gws returned a draft with no message content to verify', resultCategory: 'gmail_send_draft_malformed' } };
  }
  const summary = summarizeGmailMessage(message);
  return {
    ok: true,
    content: {
      accountEmail,
      draftId,
      threadId: summary.threadId || null,
      to: splitAddressList(summary.to),
      cc: splitAddressList(summary.cc),
      bcc,
      subject: summary.subject,
      bodyText: summary.bodyText,
      bodyHtml: summary.bodyHtml || null,
    },
  };
}

async function runGmailCreateDraft(
  args: Record<string, unknown>,
  deps: CallDeps,
  accountEmail: string,
  bindings: GwsGmailDraftBindingStore,
): Promise<ToolExecutionResult> {
  const to = stringArray(args.to);
  const subject = typeof args.subject === 'string' ? args.subject : '';
  const bodyText = typeof args.bodyText === 'string' ? args.bodyText : '';
  if (!to.length) return invalidArgs('gmail_create_draft: "to" must be a non-empty array of addresses');
  if (!bodyText.trim()) return invalidArgs('gmail_create_draft: "bodyText" is required');
  const cc = stringArray(args.cc);
  const bcc = stringArray(args.bcc);
  const bodyHtml = trimmedNonEmptyString(args.bodyHtml);
  const threadId = trimmedNonEmptyString(args.threadId);

  const raw = buildRawMessage({ to, cc, bcc, subject, bodyText, bodyHtml });
  const message: Record<string, unknown> = { raw };
  if (threadId) message.threadId = threadId;
  const outcome = await callGws(
    deps,
    ['gmail', 'users', 'drafts', 'create', '--params', JSON.stringify({ userId: 'me' }), '--json', JSON.stringify({ message })],
    'gmail_create_draft_failed',
  );
  if (!outcome.ok) return outcome.result;
  const data = outcome.data as { id?: string; message?: { id?: string; threadId?: string } } | null;
  const draftId = data?.id;
  if (!draftId) {
    return { status: 'failed', exitCode: null, output: 'gws created a draft but returned no draft ID', resultCategory: 'gmail_create_draft_no_id' };
  }
  const resultThreadId = data?.message?.threadId ?? threadId ?? null;
  const content: GmailDraftContent = {
    accountEmail,
    draftId,
    threadId: resultThreadId,
    to,
    cc,
    bcc,
    subject,
    bodyText,
    bodyHtml,
  };
  // Read the draft back and compare it with what was requested, by the same digest the send pre-check uses.
  // An unverified draft is never recorded, so it can never be sent.
  const unverified = (why: string, passed: string[], failed: string[]): ToolExecutionResult => {
    const output = `the draft was created (id ${draftId}) but it is NOT verified: ${why}. It was not approved for sending; create it again if it is still wanted.`;
    return { status: 'failed', exitCode: null, output, resultCategory: 'gmail_create_draft_unverified', verification: readBackFailed(output, passed, failed) };
  };
  const live = await getDraft(deps, accountEmail, draftId, bcc, 'gmail_create_draft_reread_failed');
  if (!live.ok) return unverified(`reading it back failed: ${live.result.output}`, [], ['draft_exists']);
  if (computeGmailDraftDigest(live.content) !== computeGmailDraftDigest(content)) {
    return unverified('Gmail shows different content than was requested', ['draft_exists'], ['matches_request']);
  }
  bindings.record(content);
  return { ...succeeded('gmail_create_draft_succeeded', { verified: true, draftId, threadId: resultThreadId }), verification: readBackMatched('draft_exists', 'matches_request') };
}

async function runGmailSendDraft(
  args: Record<string, unknown>,
  deps: CallDeps,
  accountEmail: string,
  bindings: GwsGmailDraftBindingStore,
  expectedDigest: string | undefined,
): Promise<ToolExecutionResult> {
  const draftId = trimmedNonEmptyString(args.draftId);
  if (!draftId) return invalidArgs('gmail_send_draft: "draftId" is required');
  if (!expectedDigest) {
    return {
      status: 'failed', exitCode: null,
      output: 'no approved digest is bound to this send request; the draft must be re-created and re-approved',
      resultCategory: 'gmail_send_draft_unapproved',
    };
  }

  // Gmail's API never echoes Bcc back on a read (by design, for every
  // client, not just this one) — a live re-read alone cannot verify it.
  // Bcc integrity is instead protected by Core's own binding row (the value
  // recorded on the same trip that computed the originally-approved digest,
  // covering the narrower "did Core's own durable record change" question
  // rather than the unanswerable "did Gmail's copy change"). A missing
  // binding at this point is refused rather than silently treated as an
  // empty Bcc — that would let a real mismatch go undetected.
  const binding = bindings.get(draftId);
  if (!binding) {
    return {
      status: 'failed', exitCode: null,
      output: 'no approved draft record is on file for this draft id; the draft must be re-created and re-approved',
      resultCategory: 'gmail_send_draft_unapproved',
    };
  }

  const live = await getDraft(deps, accountEmail, draftId, binding.bcc, 'gmail_send_draft_reread_failed');
  if (!live.ok) return live.result;
  const liveDigest = computeGmailDraftDigest(live.content);
  if (liveDigest !== expectedDigest) {
    return {
      status: 'failed', exitCode: null,
      output: 'the draft no longer matches what was approved (content or connected account changed since review); refusing to send. Re-create and re-approve the draft.',
      resultCategory: 'gmail_send_draft_stale_digest',
    };
  }

  const sendOutcome = await callGws(
    deps,
    ['gmail', 'users', 'drafts', 'send', '--params', JSON.stringify({ userId: 'me' }), '--json', JSON.stringify({ id: draftId })],
    'gmail_send_draft_failed',
  );
  if (!sendOutcome.ok) return sendOutcome.result;
  const sent = sendOutcome.data as { id?: string; threadId?: string } | null;
  // The binding is deliberately NOT cleared here: `connectorDispatch.ts`'s
  // `dispatchGmailSendDraft` looks it up on every `gmail_send_draft`
  // dispatch, including a retried/idempotent re-dispatch of an
  // already-executed send (the existing terminal-invocation match in
  // `capabilityDispatch.ts` then correctly returns the prior result without
  // re-sending) — clearing it here would make that retry look like "no
  // approved draft on record" instead. Sent draft IDs are not reused by
  // Gmail, so the row is inert afterward, not a correctness risk.
  // A send cannot be undone or repeated blindly: confirm that the sent message exists and carries the SENT label.
  // Only ids and labels are read (format minimal), never content.
  const unconfirmed = (why: string, messageId: string | null, passed: string[], failed: string[]): ToolExecutionResult => {
    const output = `SEND NOT CONFIRMED: the send request was accepted but could not be confirmed (${why}${messageId ? `; message id ${messageId}` : ''}). It may have been sent. Do NOT send again: check the Sent folder first.`;
    return { status: 'failed', exitCode: null, output, resultCategory: 'gmail_send_draft_unconfirmed', verification: readBackFailed(output, passed, failed) };
  };
  if (!sent?.id) return unconfirmed('Google returned no message id', null, [], ['message_exists']);
  const check = await callGws(
    deps,
    ['gmail', 'users', 'messages', 'get', '--params', JSON.stringify({ userId: 'me', id: sent.id, format: 'minimal' })],
    'gmail_send_draft_confirm_failed',
  );
  if (!check.ok) return unconfirmed('reading the sent message back failed', sent.id, [], ['message_exists']);
  const labels = (check.data as { labelIds?: unknown } | null)?.labelIds;
  if (!Array.isArray(labels) || !labels.includes('SENT')) return unconfirmed('the message does not carry the SENT label', sent.id, ['message_exists'], ['in_sent']);
  return { ...succeeded('gmail_send_draft_succeeded', { verified: true, messageId: sent.id, threadId: sent.threadId ?? null }), verification: { ...readBackMatched('message_exists', 'in_sent'), left: ['email'] } };
}

export function createGwsGmailProbe(config: GwsGmailAdapterConfig): ConnectorProbe {
  return async (signal) => {
    const token = config.getAccessToken();
    if (!token) return { ok: false, reason: 'no Gmail access token available' };
    const binary = resolveBinary(config);
    if (!binary.ok) return { ok: false, reason: binary.reason };
    const result = await (config.runGwsFn ?? runGws)({
      binaryPath: binary.path,
      args: ['gmail', 'users', 'getProfile', '--params', JSON.stringify({ userId: 'me' })],
      accessToken: token,
      configDir: config.configDir,
      signal,
      timeoutMs: config.timeoutMs ?? 20_000, // Build 282: probes are not cut off while the tokens of several accounts are pushed
    });
    if (result.aborted) return { ok: false, reason: 'probe cancelled' };
    if (result.timedOut) return { ok: false, reason: 'probe timed out' };
    const parsed = parseGwsJson(result.stdout);
    if (result.exitCode === 0 && parsed.ok) return { ok: true };
    return { ok: false, reason: errorReasonFromParsed(parsed, result.stderr, result.exitCode) };
  };
}

const GMAIL_TOOL_NAMES = new Set(['gmail_search', 'gmail_read_thread', 'gmail_read_attachment', 'gmail_fetch_attachment', 'gmail_collect_documents', 'gmail_recurring_payments', 'gmail_create_draft', 'gmail_send_draft', 'gmail_analyze_inbox', 'gmail_plan_changes', 'gmail_apply_plan', 'gmail_undo_plan', 'gmail_create_task', 'gmail_task_next_batch', 'gmail_task_status']);

function organizeEnv(config: GwsGmailAdapterConfig, deps: CallDeps, accountEmail: string): OrganizeEnv {
  return {
    deps,
    accountEmail,
    store: config.organize!.store,
    hasModifyScope: config.organize!.hasModifyScope,
    ...(config.organize!.onProgress ? { onProgress: config.organize!.onProgress } : {}),
    ...(config.organize!.now ? { nowMs: config.organize!.now } : {}),
    ...(config.organize!.tasks ? { afterPlanSettled: (plan, event, detail) => settleTaskBatch(config.organize!.tasks!, config.organize!.now ?? Date.now, plan, event, detail) } : {}),
  };
}

/** Builds the exact approval card for inbox changes before any approval exists. Other Gmail tools pass through. */
export function createGwsGmailPrepare(config: GwsGmailAdapterConfig): ConnectorPrepare {
  return async (toolName, args, signal) => {
    if (toolName !== 'gmail_apply_plan' && toolName !== 'gmail_undo_plan') return { ok: true, arguments: args };
    if (!config.organize) return { ok: false, reason: 'Inbox organization is not available in this build' };
    const accountEmail = config.getAccountEmail();
    if (!config.getAccessToken() || !accountEmail) return { ok: false, reason: 'Gmail is not connected' };
    const deps: CallDeps = { binaryPath: '', accessToken: '', configDir: config.configDir, signal, runGwsFn: config.runGwsFn ?? runGws };
    return prepareOrganizeAction(toolName, args, organizeEnv(config, deps, accountEmail));
  };
}

export function createGwsGmailExecutor(config: GwsGmailAdapterConfig): ConnectorExecutor {
  return async (toolName, args, ctx) => {
    if (!GMAIL_TOOL_NAMES.has(toolName)) {
      return {
        status: 'failed',
        exitCode: null,
        output: `gws transport has no allowlisted mapping for '${toolName}'; no action was taken`,
        resultCategory: 'gws_not_allowlisted',
      };
    }
    const token = config.getAccessToken();
    const accountEmail = config.getAccountEmail();
    if (!token || !accountEmail) {
      return { status: 'failed', exitCode: null, output: 'Gmail is not configured; no action was taken', resultCategory: 'connector_not_configured' };
    }
    const binary = resolveBinary(config);
    if (!binary.ok) {
      return { status: 'failed', exitCode: null, output: binary.reason, resultCategory: 'gws_binary_unavailable' };
    }
    const deps: CallDeps = {
      binaryPath: binary.path,
      accessToken: token,
      configDir: config.configDir,
      signal: ctx.signal,
      timeoutMs: config.timeoutMs,
      runGwsFn: config.runGwsFn ?? runGws,
      timeZone: config.timeZone?.() ?? zoneNow(),
      ...(config.sleepMs ? { sleepMs: config.sleepMs } : {}),
    };
    try {
      switch (toolName) {
        case 'gmail_search': {
          // The model reads a page at a time (a 50-message page was ~25K characters, most of a 32K-token window);
          // the result carries nextPageToken and says the count shown is not the total, so exhaustive asks still page.
          const asked = Number(args.maxResults);
          const pageSize = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), MODEL_SEARCH_PAGE) : DEFAULT_LIST_RESULTS;
          return await runGmailSearch({ ...args, maxResults: Math.min(pageSize, MODEL_SEARCH_PAGE) }, deps);
        }
        case 'gmail_read_thread':
          return await runGmailReadThread(args, deps, accountEmail);
        case 'gmail_read_attachment':
          return await runGmailReadAttachment(args, deps);
        case 'gmail_fetch_attachment':
          return await runGmailFetchAttachment(args, deps);
        case 'gmail_collect_documents':
          return await runGmailCollectDocuments(args, deps);
        case 'gmail_recurring_payments':
          return await readPaymentNotes(args, deps, accountEmail, async (messageId, a) => {
            const read = await runGmailReadAttachment({ messageId, attachmentId: a.id, filename: a.filename, mimeType: a.mimeType, maxChars: 12_000 }, deps);
            try { return read.status === 'succeeded' ? (JSON.parse(read.output) as { extractedText?: string | null }).extractedText ?? null : null; } catch { return null; }
          });
        case 'gmail_create_draft':
          return await runGmailCreateDraft(args, deps, accountEmail, config.bindings);
        case 'gmail_send_draft':
          return await runGmailSendDraft(args, deps, accountEmail, config.bindings, ctx.gmailDraftExpectedDigest);
        case 'gmail_analyze_inbox':
        case 'gmail_plan_changes':
        case 'gmail_apply_plan':
        case 'gmail_undo_plan':
        case 'gmail_create_task':
        case 'gmail_task_next_batch':
        case 'gmail_task_status': {
          if (!config.organize) return { status: 'failed', exitCode: null, output: 'Inbox organization is not available in this build; no action was taken', resultCategory: 'connector_not_implemented' };
          const env = organizeEnv(config, deps, accountEmail);
          if (toolName === 'gmail_analyze_inbox') return await analyzeInbox(args, env);
          if (toolName === 'gmail_plan_changes') return await planChanges(args, env);
          if (toolName === 'gmail_apply_plan') return await applyPlan(args, env);
          if (toolName === 'gmail_undo_plan') return await undoPlan(args, env);
          if (!config.organize.tasks) return { status: 'failed', exitCode: null, output: 'Gmail tasks are not available in this build; no action was taken', resultCategory: 'connector_not_implemented' };
          const taskEnv = { ...env, tasks: config.organize.tasks, ...(config.organize.notifyCapability ? { notifyCapability: config.organize.notifyCapability } : {}) };
          if (toolName === 'gmail_create_task') return await createTask(args, taskEnv);
          if (toolName === 'gmail_task_next_batch') return await nextBatch(args, taskEnv);
          return await taskStatus(args, taskEnv);
        }
        default:
          return { status: 'failed', exitCode: null, output: `unreachable: '${toolName}'`, resultCategory: 'gws_not_allowlisted' };
      }
    } catch (err) {
      return { status: 'failed', exitCode: null, output: err instanceof Error ? err.message : String(err), resultCategory: 'gws_invalid_arguments' };
    }
  };
}

export function defaultGwsGmailConfigDir(dataDir: string): string {
  return path.join(dataDir, 'gws-cache', 'gmail');
}

export { buildGmailSendPresentation, canonicalizeGmailDraft, computeGmailDraftDigest };
