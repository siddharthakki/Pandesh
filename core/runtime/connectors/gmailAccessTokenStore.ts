/**
 * In-memory-only holder for the short-lived Google OAuth access tokens, one per connected Google account.
 *
 * Desktop owns every refresh token (encrypted, `safeStorage`) and mints access tokens outside Core entirely; this
 * module exists so Desktop can push a freshly minted access token into an already-running Core process WITHOUT
 * restarting it (Core's env is fixed at spawn time — see `core/api/routes.ts`
 * `PATCH /v1/connectors/gmail/access-token`). Tokens are never written to disk, never logged, and never included in
 * any snapshot.
 *
 * Build 258: several Google accounts. One of them is the main ("primary") account. Every existing reader
 * (`getGmailAccessToken`, `getGmailAccountEmail`, `googleScopeGranted`) answers for the account that is in scope:
 * the one a tool call named (`runWithGoogleAccount`), otherwise the main account. So the Gmail and Calendar adapters
 * work per account without knowing that there is more than one.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface StoredToken {
  accessToken: string;
  expiresAtMs: number;
  /** The Google account's email, exactly as Desktop learned it from the OAuth identity scope. Not a secret. */
  accountEmail: string;
  /** OAuth scopes Google actually granted for this token (empty = unknown, treated as none). */
  scopes: string[];
  /** The owner's own name for the account ("Work", "Personal"); optional. */
  label: string | null;
}

export interface GoogleAccountView {
  accountEmail: string;
  label: string | null;
  primary: boolean;
  scopes: string[];
  /** Whether a usable (unexpired) access token is held right now. */
  tokenFresh: boolean;
}

const accounts = new Map<string, StoredToken>();
let primaryKey: string | null = null;
const scope = new AsyncLocalStorage<string>();

/** Small skew so a token is treated as unusable a little before its real expiry. */
const EXPIRY_SKEW_MS = 5_000;

const keyOf = (email: string) => email.trim().toLowerCase();

function inScope(): StoredToken | null {
  const k = scope.getStore() ?? primaryKey;
  return k ? accounts.get(k) ?? null : null;
}

export function setGmailAccessToken(
  accessToken: string,
  expiresAtIso: string,
  accountEmail: string,
  scopes: readonly string[] = [],
  opts: { primary?: boolean; label?: string | null } = {},
): void {
  const trimmed = accessToken.trim();
  const trimmedEmail = accountEmail.trim();
  const expiresAtMs = Date.parse(expiresAtIso);
  if (!trimmed || !Number.isFinite(expiresAtMs) || !trimmedEmail) {
    throw new Error('gmail access token, account email, and a valid expiry are all required');
  }
  const k = keyOf(trimmedEmail);
  const before = accounts.get(k);
  const label = opts.label === undefined ? before?.label ?? null : (opts.label?.trim() || null);
  accounts.set(k, { accessToken: trimmed, expiresAtMs, accountEmail: trimmedEmail, scopes: scopes.map((s) => s.trim()).filter(Boolean), label });
  // An older Desktop pushes one account without `primary`: that account is the main one, as before.
  if (opts.primary === true || primaryKey === null || (opts.primary === undefined && accounts.size === 1)) primaryKey = k;
}

/** Clears one account, or every account when no email is given. */
export function clearGmailAccessToken(accountEmail?: string): void {
  if (accountEmail === undefined) {
    accounts.clear();
    primaryKey = null;
    return;
  }
  const k = keyOf(accountEmail);
  accounts.delete(k);
  if (primaryKey === k) primaryKey = accounts.keys().next().value ?? null;
}

/** The live token of the account in scope, or `null` if none is set or it has expired (fails closed). */
export function getGmailAccessToken(nowMs: number = Date.now()): string | null {
  const t = inScope();
  if (!t) return null;
  if (nowMs >= t.expiresAtMs - EXPIRY_SKEW_MS) return null;
  return t.accessToken;
}

/** For status/diagnostics only — never exposes the token itself. */
export function gmailAccessTokenPresent(nowMs: number = Date.now()): boolean {
  return getGmailAccessToken(nowMs) !== null;
}

/** The email of the account in scope, independent of token expiry. `null` when nothing is connected. */
export function getGmailAccountEmail(): string | null {
  return inScope()?.accountEmail ?? null;
}

/** Whether Google granted this exact scope for the account in scope. Fails closed when no token is held. */
export function googleScopeGranted(scopeName: string): boolean {
  return inScope()?.scopes.includes(scopeName) ?? false;
}

/** Every connected account, the main one first. No tokens. */
export function listGoogleAccounts(nowMs: number = Date.now()): GoogleAccountView[] {
  return [...accounts.entries()]
    .map(([k, t]) => ({ accountEmail: t.accountEmail, label: t.label, primary: k === primaryKey, scopes: [...t.scopes], tokenFresh: nowMs < t.expiresAtMs - EXPIRY_SKEW_MS }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || a.accountEmail.localeCompare(b.accountEmail));
}

export type GoogleAccountChoice =
  | { kind: 'one'; accountEmail: string }
  | { kind: 'all'; accountEmails: string[] }
  | { kind: 'unknown'; reason: string };

/**
 * Which account(s) a tool call means. Empty = the main account. "all" / "every" = every connected account.
 * Otherwise an email, a label ("work"), or an unambiguous part of either.
 */
export function resolveGoogleAccount(ref: unknown): GoogleAccountChoice {
  const list = listGoogleAccounts();
  if (!list.length) return { kind: 'unknown', reason: 'No Google account is connected.' };
  const text = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
  if (!text || text === 'primary' || text === 'main' || text === 'default') return { kind: 'one', accountEmail: list[0].accountEmail };
  if (/^(all|every|any|all accounts|every account|both)$/.test(text)) return { kind: 'all', accountEmails: list.map((a) => a.accountEmail) };
  const exact = list.find((a) => a.accountEmail.toLowerCase() === text || (a.label ?? '').toLowerCase() === text);
  if (exact) return { kind: 'one', accountEmail: exact.accountEmail };
  const partial = list.filter((a) => a.accountEmail.toLowerCase().includes(text) || (a.label ?? '').toLowerCase().includes(text));
  if (partial.length === 1) return { kind: 'one', accountEmail: partial[0].accountEmail };
  const names = list.map((a) => (a.label ? `${a.label} (${a.accountEmail})` : a.accountEmail)).join(', ');
  return { kind: 'unknown', reason: partial.length ? `"${String(ref)}" matches more than one Google account: ${names}. Name one.` : `No connected Google account matches "${String(ref)}". Connected: ${names}.` };
}

/** Runs `fn` with `accountEmail` as the account in scope for every reader above. */
export function runWithGoogleAccount<T>(accountEmail: string, fn: () => T): T {
  return scope.run(keyOf(accountEmail), fn);
}
